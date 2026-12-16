import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { bindLightflow, installRelease, lightflowRoutes, setupSummary, startSetup } from '../src/lightflow/lib/installer.js'
import { lightflowAsset } from '../src/shared/lightflow-release.js'

const missing = () => ({
  binary: 'lightflow',
  run() { throw Object.assign(new Error('missing'), { code: 'ENOENT' }) },
})

const install = lightflowRoutes()['lightflow-install'].handler
const origin = 'https://workspace.test'
const requestMeta = (headers = {}) => ({
  requestOrigin: origin,
  lightflowHeaders: new Headers({ 'content-type': 'application/json; charset=utf-8', ...headers }),
})

test('the panel can resume a job through the Mothership header allowlist and directly', t => {
  const client = { run() { throw new Error('daemon is not running (no runtime file)') } }
  t.after(bindLightflow(client))
  const body = { setupId: setupSummary(client).setupId }
  const job = startSetup(client, { start: async () => {} })
  assert.equal(install({ meta: requestMeta(), body }), job)
  assert.equal(install({ meta: requestMeta({ origin, 'sec-fetch-site': 'same-origin' }), body }), job)
  // DSH can expose its internal URL while retaining the browser-facing Host.
  const direct = requestMeta({ origin, host: 'workspace.test', 'sec-fetch-site': 'same-origin' })
  assert.equal(install({ meta: { ...direct, requestOrigin: 'http://127.0.0.1:3081' }, body }), job)
})

test('reloading Lightflow invalidates the previous panel even if the client is reused', t => {
  const client = missing()
  const unbind = bindLightflow(client)
  const setupId = setupSummary(client).setupId
  unbind()
  t.after(bindLightflow(client))
  assert.ok(setupId)
  assert.notEqual(setupSummary(client).setupId, setupId)
  assert.throws(() => install({ meta: requestMeta(), body: { setupId } }), { code: 'bot/stale' })
})

test('an install requires the current panel, local JSON and no conflicting origin or extra inputs', t => {
  const client = missing()
  t.after(bindLightflow(client))
  const body = { setupId: setupSummary(client).setupId }
  const meta = requestMeta()
  for (const input of [
    { remote: true }, { meta: undefined }, { meta: requestMeta({ 'content-type': 'text/plain' }) },
    { meta: requestMeta({ origin: 'https://other.test' }) },
    { meta: requestMeta({ origin: 'https://other.test', host: 'workspace.test', 'sec-fetch-site': 'same-origin' }) },
    { meta: requestMeta({ 'sec-fetch-site': 'cross-site' }) },
    { meta: requestMeta({ 'sec-fetch-site': 'same-site' }) },
    { body: { ...body, command: 'anything' } },
  ]) {
    assert.throws(() => install({ meta, body, ...input }), { code: 'bot/forbidden' })
  }
  for (const invalid of [{}, { setupId: 'wrong' }]) {
    assert.throws(() => install({ meta, body: invalid }), { code: 'bot/stale' })
  }
  t.after(bindLightflow(missing()))
  assert.throws(() => install({ meta, body }), { code: 'bot/stale' })
})

test('a broken or untrusted download cannot write the executable', async t => {
  const home = await mkdtemp(join(tmpdir(), 'lightflow-install-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  for (const status of [200, 404]) {
    const steps = []
    await assert.rejects(installRelease(lightflowAsset('linux-arm64'), step => steps.push(step), {
      home, fetchArchive: async () => new Response('wrong bytes', { status }),
    }), status === 200 ? /SHA-256 mismatch/ : /HTTP 404/)
    assert.equal(steps.includes('install'), false)
    assert.deepEqual(await readdir(home), [])
  }
})

test('a stopped service starts without another download', async () => {
  const client = { run() { throw new Error('daemon is not running (no runtime file)') } }
  let starts = 0
  const job = startSetup(client, { install: () => assert.fail(), start: () => { starts++ } })
  await tick()
  assert.equal(starts, 1)
  assert.equal(job.busy, false)
  assert.equal(job.error, undefined)
})

test('jobs are shared across clicks, preserve failed stages and retry without logging signed URLs', async t => {
  if (!lightflowAsset(process.platform + '-' + process.arch)) return t.skip('no release for this host')
  const client = missing()
  const first = startSetup(client, { install: async (_, report) => {
    report('download', 50)
    await tick()
    report('verify')
    throw new Error('bad response from https://example.test/file?token=hidden')
  } })
  assert.equal(startSetup(client), first)
  assert.equal(setupSummary(client).setup.percent, 50)
  await tick()
  assert.equal(first.busy, false)
  assert.deepEqual(first.log, ['download', 'verify'])
  assert.equal(setupSummary(client).setup.error, 'bad response from [URL]')
  let starts = 0
  const second = startSetup(client, { install: async () => {}, start: () => { starts++ } })
  await tick()
  assert.equal(starts, 1)
  assert.equal(second.busy, false)
  assert.equal(setupSummary(client).setup, undefined)
})

test('native Windows reports an unsupported panel without probing or starting Lightflow', t => {
  let probes = 0
  const client = { platform: 'win32', run() { probes++; throw new Error('daemon is not running') } }
  t.after(bindLightflow(client))
  assert.deepEqual(setupSummary(client), { running: false, reason: 'unsupported-windows', canInstall: false })
  assert.throws(() => startSetup(client, { start: () => assert.fail() }), { code: 'bot/refused' })
  assert.equal(probes, 0)
})
