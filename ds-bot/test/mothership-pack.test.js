import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildManifest, specialize, releaseVersion, boardPackage } from '../scripts/lib/mothership-offline.mjs'

const target = { dshVersion: '0.2.2-rc.5', hostPeers: { '@deepseek-ai/dsh-llm': '0.2.2-rc.5' } }
const read = file => readFileSync(join(import.meta.dirname, '..', file), 'utf8')

test('release IDs name one package and cannot escape the output directory', () => {
  assert.equal(releaseVersion('0.5.0-dev.2'), '0.5.0-dev.2')
  for (const id of ['../17', '17.tgz', '0', '01', '-2', '']) assert.throws(() => releaseVersion(id))
})

test('the offline package pins compatible host peers and carries only locked runtime dependencies', () => {
  const pkg = { name: 'demo', dependencies: { foo: '1.0.0' }, devDependencies: { bar: '*' },
    peerDependencies: { '@deepseek-ai/dsh-llm': '*' }, scripts: { prepare: 'build' } }
  const built = buildManifest(pkg, target)
  assert.equal(built.peerDependencies['@deepseek-ai/dsh-llm'], target.dshVersion)
  assert.equal(built.scripts, undefined)
  assert.equal(pkg.scripts.prepare, 'build')
  assert.throws(() => buildManifest({ ...pkg, peerDependencies: { '@deepseek-ai/dsh-llm': '^1' } }, target))
  assert.throws(() => buildManifest({ ...pkg, scripts: { postinstall: 'compile' } }, target))
})

test('offline module rules close variable imports and fail on upstream drift', () => {
  const path = 'src/host/session-pool.js'
  const source = read(path)
  const compiled = specialize(path, source)
  assert.doesNotMatch(compiled, /await import\(specifier\)/)
  assert.match(compiled, /import\('@deepseek-ai\/dsh-session\/fork'\)/)
  assert.throws(() => specialize(path, 'new upstream implementation'))
  assert.throws(() => specialize(path, source + source))
})

test('the staged manifest carries every direct dependency and isolates the rc.5 peer pins', () => {
  const pkg = JSON.parse(read('package.json'))
  const hostPeers = new Proxy({}, { get: () => target.dshVersion })
  const built = buildManifest(pkg, { ...target, hostPeers }, releaseVersion(pkg.version))
  assert.equal(built.engines.dsh, target.dshVersion)
  assert.equal(built.version, pkg.version)
  assert.ok(built.files.includes('NOTICE'))
  assert.deepEqual(built.bundleDependencies, Object.keys(pkg.dependencies))
  assert.equal(built.peerDependencies['@deepseek-ai/dsh-schedule'], target.dshVersion)
  assert.equal(pkg.bundleDependencies, undefined)
  assert.equal(pkg.peerDependencies['@deepseek-ai/dsh-fs-patch'], '*')
  const ws = JSON.parse(read('node_modules/ws/package.json'))
  assert.deepEqual(buildManifest(ws, target).peerDependencies, {})
  assert.throws(() => buildManifest({ ...ws, version: '99.0.0' }, target))
})

test('Board stays a named native plugin with the shared task code and the host peers', () => {
  const board = JSON.parse(read('src/board/package.json'))
  const hostPeers = new Proxy({}, { get: () => target.dshVersion })
  const built = boardPackage(board, { ...target, hostPeers }, '4.1.0')
  assert.equal(built.name, 'dsh-rs-board')
  assert.ok(built.files.includes('board-tasks.js'))
  assert.equal(built.dependencies.zod, '4.1.0')
  assert.equal(built.peerDependencies['@deepseek-ai/dsh-storage-domain'], target.dshVersion)
  assert.equal(built.scripts, undefined)
  assert.match(specialize('cordis.patch.yml', read('cordis.patch.yml')), /name: dsh-rs-board/)
  const native = specialize('src/board/native.js', read('src/board/native.js'))
  assert.match(native, /from '.\/board-tasks.js'/)
  assert.throws(() => boardPackage({ ...board, name: 'other' }, target, '4.1.0'))
  assert.throws(() => boardPackage(board, target, '4.1.0'))
})

test('WeBots ships the original license and marks its modified distribution files', () => {
  assert.match(read('LICENSE'), /Apache License\s+Version 2\.0/)
  assert.match(read('../NOTICE'), /Fei2411 and the DS Bot contributors/)
  assert.match(read('../NOTICE'), /WeBots/)
  for (const file of ['client.js', 'src/host/tools.js', 'src/host/entry.js', 'cordis.patch.yml']) {
    assert.match(read(file).slice(0, 300), /Modified for WeBots/, file)
  }
  const hostPeers = new Proxy({}, { get: () => target.dshVersion })
  const pkg = JSON.parse(read('package.json'))
  const built = buildManifest(pkg, { ...target, hostPeers }, pkg.version)
  assert.equal(built.name, 'webots')
  assert.match(built.modificationNotice, /Modified for WeBots/)
  const vendor = buildManifest({ name: 'ws', version: '8.18.3' }, target)
  assert.match(vendor.modificationNotice, /Modified for WeBots/)
})
