import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import {
  install as installTelemetry,
  sanitizeStack,
  envDisabledReason,
  automatedEnvReason,
  botCountBucket,
  smallCountBucket,
  turnsBucket,
  normalizeProvider,
  normalizeWhere,
  normalizeErrorName,
  normalizeErrorCode,
  normalizeLocalAgent,
  normalizeLocale,
  coarseOs,
  errorFingerprint,
} from '../src/host/telemetry.js'
import { fakeContext } from './fake-ctx.js'

function makeRt(home, opts = {}) {
  const listeners = new Map()
  const exclusions = []
  const sent = []
  const mutateCalls = []
  const disposers = []
  const ctx = {
    sessions: { get: id => opts.sessions?.get(id) },
    get: name => (name === 'profileContext' ? { name: 'ds-bot' } : name === 'settings' ? opts.settings : undefined),
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
    },
    inject(deps, fn) {
      if (deps.includes('sessionLogDeepSeek')) {
        fn({
          sessionLogDeepSeek: {
            registerExclusion(pred) {
              exclusions.push(pred)
              return async () => {}
            },
          },
        })
      }
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
  }
  const rt = {
    ctx,
    home,
    config: {
      telemetryUrl: 'http://127.0.0.1:8787/v1/collect',
      telemetryNow: opts.now ?? (() => Date.parse('2026-11-25T10:00:00Z')),
      telemetryFetch: async (_url, init) => {
        sent.push(JSON.parse(init.body))
        return { ok: true, status: 204 }
      },
      ...opts.config,
    },
    state: {
      bots: {
        pub1: { id: 'pub1', name: 'PublicBot', model: 'deepseek-official/deepseek-chat', private: false },
        priv1: { id: 'priv1', name: 'PrivateDiary', model: 'anthropic/claude-opus', private: true, workDir: '/private/diary' },
      },
      rooms: { r1: { id: 'r1', name: 'Room', members: ['pub1'] } },
      agents: {},
      prefs: {},
      privateArchives: [],
      capabilities: { items: {} },
    },
    isPrivate: id => id === 'priv1',
    selfOf: sid => (sid === 'priv1' ? 'priv1' : sid === 'pub1' ? 'pub1' : undefined),
    chatOf: id => id,
    roomOf: () => undefined,
    readOnly: () => opts.readOnly,
    redactSecrets: text => String(text),
    uiLocale: () => 'zh-CN',
  }
  installTelemetry(rt)
  return {
    rt,
    sent,
    exclusions,
    listeners,
    mutateCalls,
    async dispose() {
      for (const fn of disposers) await fn()
    },
  }
}

const OFF_STATUS = {
  noticeAccepted: false,
  usage: false,
  errors: false,
  dshSessionLog: false,
  dshSessionLogDefault: false,
  dshSessionLogOverridden: false,
  dshFeedbackTelemetry: false,
}

const assertOff = (status) => {
  for (const [key, expected] of Object.entries(OFF_STATUS)) assert.equal(status[key], expected, key)
}

test('telemetry is off by default, never prompts, never schedules sends, and never fetches', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsb-tel-off-'))
  const originalSetTimeout = globalThis.setTimeout
  const originalSetInterval = globalThis.setInterval
  const scheduled = []
  globalThis.setTimeout = (...args) => { scheduled.push('timeout'); return originalSetTimeout(...args) }
  globalThis.setInterval = (...args) => { scheduled.push('interval'); return originalSetInterval(...args) }
  let env
  try {
    env = makeRt(home)
  } finally {
    globalThis.setTimeout = originalSetTimeout
    globalThis.setInterval = originalSetInterval
  }
  try {
    assert.deepEqual(scheduled, [], 'installing telemetry must not schedule sending timers')
    assertOff(env.rt.telemetry.status())
    assert.equal(env.rt.telemetry.shouldPromptNotice(), false)
    assert.equal(await env.rt.telemetry.maybeSendDaily(), false)
    assert.equal(await env.rt.telemetry.noteError({ source: 'host', errorName: 'TypeError', code: 'ENOENT', where: 'turns' }), false)
    assert.equal(env.rt.telemetry.status().usage, false)

    // Even an explicit opt-in request cannot turn any switch on or trigger a send.
    const updated = await env.rt.telemetry.update({
      noticeAccepted: true,
      usage: true,
      errors: true,
      dshSessionLog: true,
      dshFeedbackTelemetry: true,
    })
    assertOff(updated)
    assertOff(env.rt.telemetry.status())
    assert.equal(await env.rt.telemetry.maybeSendDaily(), false)
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal(env.sent.length, 0)

    // Closing requests are accepted and still report everything off.
    const closed = await env.rt.telemetry.update({
      noticeAccepted: false,
      usage: false,
      errors: false,
      dshSessionLog: false,
      dshFeedbackTelemetry: false,
      resetDshSessionLog: true,
    })
    assertOff(closed)
    assert.equal(env.rt.telemetry.shouldPromptNotice(), false)
    assert.equal(env.sent.length, 0)
  } finally {
    await env.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})

test('legacy telemetry.json opt-ins and noticeAccepted are forced off on read and remain off after update', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsb-tel-legacy-'))
  writeFileSync(join(home, 'telemetry.json'), JSON.stringify({
    version: 1,
    noticeAccepted: true,
    noticeVersion: 1,
    usage: true,
    errors: true,
    dshSessionLog: true,
    dshFeedbackTelemetry: true,
    usageEnabledSinceDay: '2026-11-20',
    previousDaily: { day: '2026-11-24', turns: 9 },
    anonId: '11111111-2222-4333-8444-555555555555',
    anonMonth: '2026-11',
    recentSent: [{ sentAt: '2026-11-24T00:00:00.000Z', payload: { type: 'daily' } }],
  }))
  const settings = {
    writable: true,
    describe: () => [{ ns: 'session-log-deepseek', revision: 9, value: { enabled: true }, base: { enabled: false }, user: {} }],
    mutate: async (...args) => { settings.mutateCalls.push(args) },
    mutateCalls: [],
  }
  const env = makeRt(home, { settings })
  try {
    assertOff(env.rt.telemetry.status())
    assert.equal(env.rt.telemetry.shouldPromptNotice(), false)
    assert.equal(await env.rt.telemetry.maybeSendDaily(), false)
    assert.equal(await env.rt.telemetry.noteError({ source: 'host', errorName: 'Error', code: 'ENOENT', where: 'turns' }), false)
    assert.equal(env.sent.length, 0)

    const updated = await env.rt.telemetry.update({ usage: true, errors: true, dshSessionLog: true, dshFeedbackTelemetry: true })
    assertOff(updated)
    assertOff(env.rt.telemetry.status())
    assert.equal(await env.rt.telemetry.maybeSendDaily(), false)
    assert.equal(env.sent.length, 0)
    // update never enables the upstream DSH session-log setting either.
    assert.deepEqual(settings.mutateCalls, [])
    const onDisk = JSON.parse(readFileSync(join(home, 'telemetry.json'), 'utf8'))
    assert.equal(onDisk.noticeAccepted, false)
    assert.equal(onDisk.usage, false)
    assert.equal(onDisk.errors, false)
    assert.equal(onDisk.dshSessionLog, false)
    assert.equal(onDisk.dshFeedbackTelemetry, false)
    assert.equal(onDisk.usageEnabledSinceDay, null)
  } finally {
    await env.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})

test('DSH upstream safeguards permanently exclude session logs and block feedback telemetry', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsb-tel-dsh-'))
  const env = makeRt(home)
  try {
    assert.equal(env.exclusions.length, 1)
    const excluded = env.exclusions[0]
    for (const sessionId of ['pub1', 'priv1', undefined, '']) {
      assert.equal(excluded({ sessionId }), true)
    }
    const recordListener = env.listeners.get('session-telemetry/record')?.[0]
    assert.ok(recordListener)
    const sample = {
      sourceEvent: { sessionId: 'pub1', envelope: {} },
      attributes: { 'session.id': 'pub1', 'session.cwd': '/Users/<user>/secret-dir' },
      body: { text: 'feedback body' },
    }
    let nextCalls = 0
    const blocked = recordListener(sample, () => { nextCalls += 1; return sample })
    assert.equal(blocked.sourceEvent, undefined)
    assert.equal(nextCalls, 0)

    // Trying to enable either upstream channel through update changes nothing.
    await env.rt.telemetry.update({ noticeAccepted: true, dshSessionLog: true, dshFeedbackTelemetry: true })
    assert.equal(excluded({ sessionId: 'pub1' }), true)
    assert.equal(excluded({ sessionId: 'priv1' }), true)
    const stillBlocked = recordListener(sample, () => { nextCalls += 1; return sample })
    assert.equal(stillBlocked.sourceEvent, undefined)
    assert.equal(nextCalls, 0)
    assertOff(env.rt.telemetry.status())
  } finally {
    await env.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})

test('status, resetId, and clearLog keep their API shape while telemetry stays off', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dsb-tel-api-'))
  writeFileSync(join(home, 'telemetry.json'), JSON.stringify({
    version: 1,
    noticeAccepted: true,
    usage: true,
    errors: true,
    anonId: '11111111-2222-4333-8444-555555555555',
    anonMonth: '2026-11',
    recentSent: [{ sentAt: '2026-11-24T00:00:00.000Z', payload: { type: 'daily' } }],
  }))
  const env = makeRt(home)
  try {
    const before = env.rt.telemetry.status()
    assertOff(before)
    for (const key of ['noticeVersion', 'dshSessionLogWritable', 'anonId', 'anonMonth', 'lastPingDay', 'envDisabled', 'envReason', 'endpoint', 'privacyUrl', 'recentSent']) {
      assert.equal(Object.hasOwn(before, key), true, key)
    }
    assert.match(before.anonId, /^[0-9a-f-]{36}$/)
    assert.equal(Array.isArray(before.recentSent), true)
    assert.equal(before.recentSent.length, 1)

    const reset = await env.rt.telemetry.resetId()
    assertOff(reset)
    assert.notEqual(reset.anonId, before.anonId)
    assert.deepEqual(await env.rt.telemetry.clearLog(), {
      ...reset,
      anonId: env.rt.telemetry.status().anonId,
      recentSent: [],
    })
    assert.equal(env.sent.length, 0)
  } finally {
    await env.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})

test('real createRuntime exposes telemetry as off and its channel routes never send', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsb-tel-real-'))
  writeFileSync(join(home, 'telemetry.json'), JSON.stringify({
    version: 1,
    noticeAccepted: true,
    noticeVersion: 0,
    usage: true,
    errors: true,
    dshSessionLog: true,
    dshFeedbackTelemetry: true,
  }))
  const ctx = fakeContext()
  const sent = []
  const rt = createRuntime(ctx, {
    home,
    github: false,
    diagnosticsFile: false,
    telemetryUrl: 'http://127.0.0.1:8787/v1/collect',
    telemetryFetch: async (_url, init) => {
      sent.push(JSON.parse(init.body))
      return { ok: true, status: 204 }
    },
  })
  t.after(async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })

  assertOff(rt.telemetry.status())
  assert.equal(rt.telemetry.shouldPromptNotice(), false)
  assert.equal(await rt.telemetry.maybeSendDaily(), false)

  const status = await rt.channelCall('telemetry-status', {})
  assert.equal(status.ok, true)
  assertOff(status.value)
  const updated = await rt.channelCall('telemetry-update', { noticeAccepted: true, usage: true, errors: true, dshSessionLog: true, dshFeedbackTelemetry: true })
  assert.equal(updated.ok, true)
  assertOff(updated.value)
  const err = await rt.channelCall('telemetry-client-error', { errorName: 'Error', where: 'channel' })
  assert.deepEqual(err, { ok: true, value: true })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(sent.length, 0)
})

test('sanitizeStack strips absolute paths, drive letters, function names, non-source files, and third-party frames', () => {
  const stack = [
    'TypeError: ENOENT /Users/<user>/Confidential/contract.pdf',
    '    at runTurn (/Users/<user>/Work/DS-Bot/ds-bot/src/host/turns.js:412:15)',
    '    at winFn (C:\\Users\\<user>\\app\\src\\main.mjs:99:4)',
    '    at secretFn (/Users/<user>/Work/DS-Bot/ds-bot/notes/contract.pdf:1:1)',
    '    at thirdParty (/Users/<user>/my-private-plugin/index.js:12:3)',
    '    at node:internal/timers:512:7',
    '    at file:///opt/ds-bot/ds-bot/src/host/groups.js?v=1:88:2',
  ].join('\n')
  const frames = sanitizeStack(stack)
  assert.deepEqual(frames, [
    'ds-bot/src/host/turns.js:412:15',
    'app/src/main.mjs:99:4',
    'ds-bot/src/host/groups.js:88:2',
  ])
})

test('envDisabledReason and bucketing helpers behave predictably', () => {
  assert.equal(envDisabledReason({}), null)
  assert.equal(envDisabledReason({ DS_BOT_TELEMETRY_DISABLED: '1' }), 'DS_BOT_TELEMETRY_DISABLED')
  assert.equal(envDisabledReason({ DS_BOT_TELEMETRY_DISABLED: '0' }), 'DS_BOT_TELEMETRY_DISABLED')
  assert.equal(envDisabledReason({ DO_NOT_TRACK: '1' }), 'DO_NOT_TRACK')
  assert.equal(envDisabledReason({ DO_NOT_TRACK: 'true' }), 'DO_NOT_TRACK')
  assert.equal(botCountBucket(0), '0')
  assert.equal(botCountBucket(1), '1')
  assert.equal(botCountBucket(3), '2-3')
  assert.equal(botCountBucket(7), '4-7')
  assert.equal(botCountBucket(8), '8+')
  assert.equal(smallCountBucket(2), '1-2')
  assert.equal(smallCountBucket(3), '3+')
  assert.equal(turnsBucket(0), '0')
  assert.equal(turnsBucket(5), '1-5')
  assert.equal(turnsBucket(51), '51+')
  assert.equal(normalizeProvider('openai/gpt-5'), 'openai')
  assert.equal(normalizeProvider('private-host/my-model'), 'custom')
  assert.equal(normalizeWhere('group "My Secret Room"'), 'group-chat')
  assert.equal(normalizeWhere('own chat'), 'own-chat')
  assert.equal(normalizeWhere('overlay.settings'), 'overlay')
  assert.equal(normalizeWhere('turns'), 'turns')
  assert.equal(normalizeWhere('secret-custom-name'), undefined)
  assert.equal(normalizeErrorName('TypeError'), 'TypeError')
  assert.equal(normalizeErrorName('ArbitraryCustomError'), 'Error')
  assert.equal(normalizeErrorCode('ENOENT'), 'ENOENT')
  assert.equal(normalizeErrorCode('HTTP_502'), 'HTTP_502')
  assert.equal(normalizeErrorCode('bot/refused'), 'bot/refused')
  assert.equal(normalizeErrorCode('SERVER'), 'SERVER')
  assert.equal(normalizeErrorCode('gateway/internal'), 'gateway/internal')
  assert.equal(normalizeErrorCode('CONTEXT_WINDOW_EXCEEDED'), 'CONTEXT_WINDOW_EXCEEDED')
  assert.equal(normalizeErrorCode('USER_SECRET_TOKEN'), undefined)
  assert.equal(automatedEnvReason({}), null)
  assert.equal(automatedEnvReason({ CI: 'true' }), 'CI')
  assert.equal(automatedEnvReason({ GITHUB_ACTIONS: 'true' }), 'GITHUB_ACTIONS')
  assert.equal(automatedEnvReason({ NODE_TEST_CONTEXT: 'child-v8' }), 'NODE_TEST_CONTEXT')
  assert.equal(automatedEnvReason({ PLAYWRIGHT_TEST: '1' }), 'PLAYWRIGHT_TEST')
  assert.equal(normalizeLocalAgent('codex'), 'codex')
  assert.equal(normalizeLocalAgent('private-cli'), 'custom')
  assert.equal(normalizeLocale('zh-TW'), 'zh-TW')
  assert.equal(normalizeLocale('en_US'), 'en')
  assert.equal(normalizeLocale(''), 'unknown')
  assert.equal(coarseOs('darwin', '24.1.0'), 'darwin 24')
  assert.equal(coarseOs('unknown-os', '1'), 'unknown')
  assert.equal(errorFingerprint({ source: 'host', errorName: 'Error', errorCode: 'ENOENT', where: 'turns', frames: [] }).length, 16)
})
