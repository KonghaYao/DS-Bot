// npm run pack:mothership -- [output directory]
// MOTHERSHIP_DIR points to the server checkout whose upload rules we target.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { renameSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { bundleClient } from './build-client.mjs'
import { boardPackage, buildManifest, hostFiles, releaseVersion, specialize, vendor } from './lib/mothership-offline.mjs'

const modified = '// Modified for WeBots offline distribution.\n'

const root = resolve(import.meta.dirname, '..')
const checkout = resolve(process.env.MOTHERSHIP_DIR || join(root, '../../mothership'))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = releaseVersion(pkg.version)
if (pkg.name !== 'webots') throw new Error('Expected the webots plugin package')
const output = resolve(process.argv[2] ?? join(root, 'dist'))
const filename = pkg.name + '-' + version + '.tgz'
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
const npm = (cwd, ...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args, '--ignore-scripts'], {
  cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'],
})

// Use the same Bun workspace imports as the server's archive compatibility test.
// Never substitute a permissive profile if the actual checker is unavailable.
function inspect(archive) {
  const cwd = join(checkout, 'app/server')
  if (!existsSync(cwd)) throw new Error('Set MOTHERSHIP_DIR to a Mothership checkout with bun install completed')
  return JSON.parse(execFileSync('bun', ['-e', `
    import { pluginCompatibility as compatibility } from '@mothership/dsh-integration/plugin-compatibility'
    import { inspectPluginArchive } from '@mothership/plugins'
    import { validateInspectionMetadata } from '../../packages/plugins/src/services/submission-types.ts'
    const { dshVersion, hostPeers } = compatibility
    const file = process.env.DS_BOT_ARCHIVE
    if (!file) console.log(JSON.stringify({ dshVersion, hostPeers }))
    else {
      try {
        const inspection = await inspectPluginArchive(Bun.file(file).stream(), {
          dshVersion, compatibility, deadline: Date.now() + 120_000, signal: AbortSignal.timeout(120_000),
        })
        validateInspectionMetadata(inspection)
        const d = inspection.definition
        console.log(JSON.stringify({ name: d.packageName, version: d.packageVersion, sha256: d.sha256,
          files: d.files.length, modules: d.bundledDependencies.length }))
      } catch (error) {
        console.error(error.location, error.diagnostic, error.stack)
        process.exit(1)
      }
    }
  `], { cwd, encoding: 'utf8', env: { ...process.env, DS_BOT_ARCHIVE: archive ?? '' }, stdio: ['ignore', 'pipe', 'inherit'] }))
}

async function stage(dir, target) {
  const [plan] = JSON.parse(npm(root, 'pack', '--dry-run', '--json'))
  for (const { path } of plan.files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    copyFileSync(join(root, path), join(dir, path))
  }
  const lock = join(dir, 'package-lock.json')
  copyFileSync(join(root, 'package-lock.json'), lock)
  npm(dir, 'ci', '--prefer-offline', '--omit=dev', '--legacy-peer-deps', '--no-audit', '--no-fund')
  const packages = Object.entries(json(lock).packages).filter(([path, pkg]) => path && !pkg.dev)
  rmSync(lock)
  for (const [path, expected] of packages) {
    const file = join(dir, path, 'package.json')
    const pkg = json(file)
    if (pkg.version !== expected.version) throw new Error('Lockfile mismatch: ' + path)
    // The index accepts JSON imports but requires a JavaScript package entry.
    if (pkg.name === 'tlds' && pkg.main === 'index.json') {
      pkg.main = 'index.cjs'
      writeFileSync(join(dirname(file), pkg.main), modified + "module.exports = require('./index.json')\n", { flag: 'wx' })
    }
    save(file, buildManifest(pkg, target))
  }
  // Pino's test fixtures include fake node_modules trees, not npm packages.
  rmSync(join(dir, 'node_modules/pino/test'), { recursive: true, force: true })
  const manifest = join(dir, 'package.json')
  const main = json(manifest)
  const board = join(dir, 'node_modules/dsh-rs-board')
  const boardManifest = boardPackage(json(join(dir, 'src/board/package.json')), target,
    json(join(dir, 'node_modules/zod/package.json')).version)
  for (const file of ['cordis.patch.yml', 'src/board/native.js']) {
    const path = join(dir, file)
    const notice = file.endsWith('.js') ? modified : ''
    writeFileSync(path, notice + specialize(file, readFileSync(path, 'utf8')))
  }
  renameSync(join(dir, 'src/board'), board)
  copyFileSync(join(dir, 'src/shared/board-tasks.js'), join(board, 'board-tasks.js'))
  save(join(board, 'package.json'), boardManifest)
  main.dependencies[boardManifest.name] = boardManifest.version
  main.peerDependencies['@deepseek-ai/dsh-storage-domain'] = '*'
  main.files = main.files.filter(file => file !== 'src/board/')
  save(manifest, buildManifest(main, target, version))
  for (const file of [...hostFiles, ...Object.keys(vendor)]) {
    const thirdParty = Object.hasOwn(vendor, file)
    const path = join(dir, thirdParty ? 'node_modules' : '', file)
    const source = specialize(file, readFileSync(path, 'utf8'))
    writeFileSync(path, source.startsWith('// Modified for WeBots') ? source : modified + source)
  }
  const locale = 'src/client/i18n.js'
  const client = await bundleClient({ plugins: [{
    name: 'mothership-embedded-locales',
    setup(build) {
      build.onLoad({ filter: /[/\\]client[/\\]i18n\.js$/ }, ({ path }) => ({
        contents: specialize(locale, readFileSync(path, 'utf8')), loader: 'js',
      }))
    },
  }] })
  writeFileSync(join(dir, 'client.js'), client)
  copyFileSync(join(root, '../NOTICE'), join(dir, 'NOTICE'))
  return packages.length + 1
}

async function pack() {
  if (existsSync(join(output, filename))) throw new Error('Output already exists: ' + join(output, filename))
  const target = inspect()
  if (target.dshVersion !== '0.2.2-rc.5') throw new Error('Review DSH compatibility for ' + target.dshVersion)
  const temp = mkdtempSync(join(tmpdir(), 'webots-pack-'))
  try {
    const dir = join(temp, 'package')
    mkdirSync(dir)
    const count = await stage(dir, target)
    npm(dir, 'pack', '--pack-destination', temp, '--silent')
    const archive = join(temp, filename)
    const result = inspect(archive)
    const sha = createHash('sha256').update(readFileSync(archive)).digest('hex')
    if (result.name !== pkg.name || result.version !== version || result.modules !== count || result.sha256 !== sha) {
      throw new Error('Unexpected archive identity or dependency count: ' + JSON.stringify(result))
    }
    mkdirSync(output, { recursive: true })
    copyFileSync(archive, join(output, filename), constants.COPYFILE_EXCL)
    console.log('Mothership check passed, DSH', target.dshVersion, result)
    console.log(join(output, filename))
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

await pack()
