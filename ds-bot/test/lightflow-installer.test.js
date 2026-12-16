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

test('Lightflow refuses remote, non-JSON, unbound and parameterized install requests', t => {
  const { handler } = lightflowRoutes()['lightflow-install']
  const meta = { sameOriginJson: true }
  assert.throws(() => handler({ meta, body: {} }), { code: 'bot/forbidden' })
  t.after(bindLightflow(missing()))
  for (const request of [{ meta, remote: true, body: {} }, { body: {} }, { meta, body: { command: 'anything' } }]) {
    assert.throws(() => handler(request), { code: 'bot/forbidden' })
  }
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
