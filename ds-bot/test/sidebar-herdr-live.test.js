import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  HERDR_LIVE_POLL_MS,
  fetchHerdrLive,
  herdrStatusKind,
  normalizeHerdrLive,
  watchHerdrLive,
} from '../src/client/sidebar-herdr-live.js'

const tick = () => new Promise(resolve => setImmediate(resolve))

function fakeEnv() {
  const docListeners = new Map()
  const doc = {
    hidden: false,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set())
      docListeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn)
    },
    fire(type) {
      for (const fn of docListeners.get(type) ?? []) fn()
    },
    listenerCount(type) { return docListeners.get(type)?.size ?? 0 },
  }
  let nextId = 1
  const timers = new Map()
  const intervals = []
  const interval = (fn, ms) => {
    const id = nextId++
    timers.set(id, fn)
    intervals.push(ms)
    return id
  }
  const clearInterval = id => { timers.delete(id) }
  const tickTimer = (id) => { timers.get(id)?.() }
  return { doc, timers, intervals, interval, clearInterval, tickTimer }
}

const terminal = (address, status, overrides = {}) => ({
  route: `local-herdr-${address.split('/').pop()}`,
  address,
  agent: 'peri',
  where: '',
  cwd: '/w',
  status,
  turn: 1,
  name: `Herdr · ${address} · peri`,
  ...overrides,
})

test('herdrStatusKind maps working to working, failure statuses to alert, and everything else to idle', () => {
  assert.equal(herdrStatusKind('working'), 'working')
  assert.equal(herdrStatusKind(' WORKING '), 'working')
  for (const status of ['blocked', 'error', 'failed', 'cancelled', 'canceled']) {
    assert.equal(herdrStatusKind(status), 'alert', status)
  }
  for (const status of ['', 'idle', 'done', 'unknown', null, undefined, 42]) {
    assert.equal(herdrStatusKind(status), 'idle', String(status))
  }
})

test('normalizeHerdrLive keys route and address by numeric kind and handles empty payloads', () => {
  assert.deepEqual(normalizeHerdrLive(null), {})
  assert.deepEqual(normalizeHerdrLive({ available: false, machines: [], terminals: [] }), {})
  assert.deepEqual(normalizeHerdrLive({ terminals: [terminal('t4', 'working'), terminal('kk/t1d', 'blocked'), terminal('pclab2/t1n', 'idle')] }), {
    'local-herdr-t4': 1,
    t4: 1,
    'local-herdr-t1d': 0,
    'kk/t1d': 0,
    'local-herdr-t1n': 2,
    'pclab2/t1n': 2,
  })
  assert.deepEqual(normalizeHerdrLive({ terminals: [{ address: 't4', status: 'error' }, { route: 'local-herdr-x', status: 'don' }] }), {
    'local-herdr-x': 2,
    t4: 0,
  })
})

test('fetchHerdrLive calls the host herdr-live endpoint and normalizes its answer', async () => {
  const calls = []
  const signal = new AbortController().signal
  const result = await fetchHerdrLive(signal, async (...args) => {
    calls.push(args)
    return { available: true, machines: [{ name: '', state: 'ready' }], terminals: [terminal('t4', 'working')] }
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'herdr-live')
  assert.equal(calls[0][1], undefined)
  assert.equal(calls[0][2], signal)
  assert.deepEqual(result, { 'local-herdr-t4': 1, t4: 1 })
})

test('watchHerdrLive polls every 5s, keeps the last snapshot on failure, and handles visibility and cleanup', async () => {
  assert.equal(HERDR_LIVE_POLL_MS, 5000)
  const env = fakeEnv()
  const snapshots = []
  let fail = false
  let current = normalizeHerdrLive({ terminals: [terminal('t4', 'working')] })
  const live = async () => {
    if (fail) throw new Error('endpoint not ready')
    return current
  }
  const stop = watchHerdrLive(snapshot => snapshots.push(snapshot), {
    document: env.doc,
    setInterval: env.interval,
    clearInterval: env.clearInterval,
    fetchLive: live,
  })
  await tick()
  assert.equal(env.intervals[0], 5000)
  assert.equal(env.timers.size, 1)
  assert.equal(snapshots.length, 1)
  assert.deepEqual(snapshots[0], { 'local-herdr-t4': 1, t4: 1 })
  assert.equal(env.doc.listenerCount('visibilitychange'), 1)

  // A failed poll is silent and keeps the previous snapshot.
  fail = true
  env.tickTimer(1)
  await tick()
  assert.equal(snapshots.length, 1)
  fail = false
  env.tickTimer(1)
  await tick()
  assert.equal(snapshots.length, 1, 'identical status does not notify')

  current = normalizeHerdrLive({ terminals: [terminal('t4', 'blocked')] })
  env.tickTimer(1)
  await tick()
  assert.equal(snapshots.length, 2)
  assert.deepEqual(snapshots[1], { 'local-herdr-t4': 0, t4: 0 })

  // Hidden aborts an in-flight request and pauses the timer.
  let aborted = false
  const pending = watchHerdrLive(() => {}, {
    document: env.doc,
    setInterval: env.interval,
    clearInterval: env.clearInterval,
    fetchLive: signal => new Promise(() => {
      signal?.addEventListener?.('abort', () => { aborted = true })
    }),
  })
  await tick()
  assert.equal(aborted, false)
  env.doc.hidden = true
  env.doc.fire('visibilitychange')
  assert.equal(aborted, true)
  pending()
  env.doc.hidden = false
  stop()
  assert.equal(env.doc.listenerCount('visibilitychange'), 0)
  assert.equal(env.timers.size, 0)

  // Stop clears the timer, removes the listener, and aborts an in-flight refresh.
  const env2 = fakeEnv()
  let inFlightSignal = null
  const stopPending = watchHerdrLive(() => {}, {
    document: env2.doc,
    setInterval: env2.interval,
    clearInterval: env2.clearInterval,
    fetchLive: signal => new Promise(() => { inFlightSignal = signal }),
  })
  await tick()
  stopPending()
  assert.equal(inFlightSignal.aborted, true)
  assert.equal(env2.doc.listenerCount('visibilitychange'), 0)
  assert.equal(env2.timers.size, 0)
})

test('watchHerdrLive ignores hidden refreshes, resumes immediately, and degrades silently when absent', async () => {
  const env = fakeEnv()
  env.doc.hidden = true
  let calls = 0
  const snapshots = []
  const stop = watchHerdrLive(snapshot => snapshots.push(snapshot), {
    document: env.doc,
    setInterval: env.interval,
    clearInterval: env.clearInterval,
    fetchLive: async () => {
      calls += 1
      return normalizeHerdrLive({ terminals: [terminal('t4', 'working')] })
    },
  })
  await tick()
  assert.equal(calls, 0)
  env.timers.get(1)?.()
  await tick()
  assert.equal(calls, 0)
  env.doc.hidden = false
  env.doc.fire('visibilitychange')
  await tick()
  assert.equal(calls, 1)
  assert.deepEqual(snapshots[0], { 'local-herdr-t4': 1, t4: 1 })
  stop()

  const env2 = fakeEnv()
  const silent = []
  const stopAbsent = watchHerdrLive(snapshot => silent.push(snapshot), {
    document: env2.doc,
    setInterval: env2.interval,
    clearInterval: env2.clearInterval,
    fetchLive: async () => { throw new Error('HTTP 404') },
  })
  await tick()
  assert.equal(silent.length, 0, 'an absent endpoint leaves every row idle without an error')
  stopAbsent()
})
