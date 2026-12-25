import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAIN_BOT_LOGO,
  TASK_POLL_MS,
  fetchOpenBoardTasks,
  mapOpenTasksByBot,
  normalizeOpenTasks,
  selectTaskForBot,
  taskActorName,
  taskLine,
  taskPriority,
  watchSidebarTasks,
} from '../src/client/sidebar-tasks.js'

const row = (id, state, { for: assignee, claim, labelBot, title, text, createdAt, blocked, blockedReason } = {}) => ({
  message: {
    id: String(id),
    ...(text === undefined ? {} : { text }),
    ...(title === undefined ? {} : { title }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(labelBot === undefined ? {} : { labels: { bot: labelBot } }),
    task: {
      state,
      ...(assignee === undefined ? {} : { for: assignee }),
      ...(claim === undefined ? {} : { claim: { actor: claim } }),
      ...(title === undefined ? {} : { title }),
      ...(blocked === undefined ? {} : { blocked }),
      ...(blockedReason === undefined ? {} : { blockedReason }),
    },
  },
})

const tick = () => new Promise(resolve => setImmediate(resolve))

test('open tasks map by assignee, claimant, and delegate_work label, case-insensitively', () => {
  assert.equal(taskActorName('local:user:me+Explorer'), 'Explorer')
  assert.equal(taskActorName('principal+coder UI'), 'coder UI')
  assert.equal(taskActorName('Deploy'), 'Deploy')
  assert.equal(taskActorName(''), '')

  const tasks = normalizeOpenTasks([
    row(1, 'claimed', { for: 'local:user:me+Explorer', title: 'Explore the board' }),
    row(2, 'waiting', { claim: 'principal+deploy', title: 'Deploy build' }),
    row(3, 'ready', { labelBot: 'coder', title: 'Write code' }),
    row(4, 'claimed', { for: 'principal+Coder UI', title: 'Polish panel' }),
    row(5, 'ready', { for: 'principal+SomeoneElse', title: 'Someone else' }),
  ])
  assert.equal(selectTaskForBot(tasks, { name: 'Explorer' })?.id, '1')
  assert.equal(selectTaskForBot(tasks, 'explorer')?.id, '1')
  assert.equal(selectTaskForBot(tasks, { name: 'Deploy' })?.id, '2')
  assert.equal(selectTaskForBot(tasks, { name: 'Coder' })?.id, '3')
  assert.equal(selectTaskForBot(tasks, { name: 'Coder UI' })?.id, '4')
  assert.equal(selectTaskForBot(tasks, { name: 'Coder UI'.replace(' ', '-') })?.id, '4')
  assert.equal(selectTaskForBot(tasks, { name: 'Nobody' }), null)

  const byBot = mapOpenTasksByBot(tasks)
  assert.equal(byBot.explorer.id, '1')
  assert.equal(byBot.deploy.id, '2')
  assert.equal(byBot.coder.id, '3')
  assert.equal(byBot['coder ui'].id, '4')
  assert.equal(byBot['coder-ui'].id, '4')
})

test('open tasks exclude terminal states and pick blocked > claimed > ready > waiting, newest first', () => {
  const rows = [
    row(10, 'waiting', { for: 'principal+Coder', title: 'Waiting senior', createdAt: '2026-12-25T00:00:10Z' }),
    row(11, 'ready', { for: 'principal+Coder', title: 'Ready newer', createdAt: '2026-12-25T00:00:09Z' }),
    row(12, 'claimed', { for: 'principal+Coder', title: 'Claimed', createdAt: '2026-12-25T00:00:01Z' }),
    row(13, 'blocked', { for: 'principal+Coder', title: 'Blocked', createdAt: '2026-12-25T00:00:00Z' }),
    row(14, 'completed', { for: 'principal+Coder', title: 'Done' }),
    row(15, 'failed', { for: 'principal+Coder', title: 'Failed' }),
    row(16, 'canceled', { for: 'principal+Coder', title: 'Canceled' }),
    row(17, 'mystery', { for: 'principal+Coder', title: 'Unknown' }),
    row(18, 'ready', { for: 'principal+Coder', title: 'Older ready', createdAt: '2026-12-25T00:00:02Z' }),
    row(18, 'claimed', { for: 'principal+Coder', title: 'Duplicate id' }),
  ]
  const tasks = normalizeOpenTasks(rows)
  assert.deepEqual(tasks.map(task => task.id).sort(), ['10', '11', '12', '13', '18'])
  assert.equal(tasks.find(task => task.id === '18').state, 'ready', 'first row wins a duplicate id')
  assert.equal(taskPriority(tasks.find(task => task.id === '13')), 0)
  assert.equal(selectTaskForBot(tasks, 'Coder').id, '13', 'blocked wins')
  assert.equal(selectTaskForBot(tasks.filter(task => task.state !== 'blocked'), 'Coder').id, '12', 'claimed next')
  const ready = tasks.filter(task => task.id !== '13' && task.id !== '12')
  assert.equal(selectTaskForBot(ready, 'Coder').id, '11', 'newer ready task wins the tie-break')
  assert.equal(selectTaskForBot([row(20, 'waiting', { for: 'principal+Coder', createdAt: '2026-12-25T00:00:05Z' }), row(21, 'ready', { for: 'principal+Coder', createdAt: '2026-12-25T00:00:04Z' })], 'Coder').id, '21')
  assert.equal(selectTaskForBot([row(22, 'claimed', { for: 'principal+Coder', blocked: { reason: 'Need approval' }, createdAt: '2026-12-25T00:00:01Z' })], 'Coder').blocked, true)
  assert.equal(selectTaskForBot([row(23, 'waiting', { for: 'principal+Coder', createdAt: 50 }), row(24, 'waiting', { for: 'principal+Coder', createdAt: 60 })], 'Coder').id, '24')
})

test('task titles keep a short inline title and the full text in the tooltip', () => {
  const long = 'Deploy the task chain layout carefully across every sidebar row and narrow viewport'
  const tasks = normalizeOpenTasks([
    row(40, 'claimed', { for: 'principal+Coder', title: long, createdAt: 1 }),
    row(41, 'ready', { for: 'principal+Coder', text: '\nFirst line only\nSecond detail line', createdAt: 2 }),
    row(42, 'blocked', { for: 'principal+Coder', title: 'Blocked task', blocked: { reason: 'Approve first' }, createdAt: 3 }),
  ])
  const titled = tasks.find(task => task.id === '40')
  assert.equal(titled.title.length, 60)
  assert.ok(titled.title.endsWith('…'))
  assert.equal(titled.full, long)
  assert.equal(titled.tooltip, long)
  assert.equal(taskLine(titled), `Task #40 · ${titled.title}`)
  assert.equal(taskLine(titled, '任务'), `任务 #40 · ${titled.title}`)
  const first = tasks.find(task => task.id === '41')
  assert.equal(first.title, 'First line only')
  assert.equal(first.full, 'First line only\nSecond detail line')
  assert.equal(first.tooltip, 'First line only\nSecond detail line')
  const blocked = tasks.find(task => task.id === '42')
  assert.equal(blocked.blocked, true)
  assert.match(blocked.tooltip, /Blocked task/)
  assert.match(blocked.tooltip, /Approve first/)
  assert.equal(selectTaskForBot(tasks, 'Coder').id, '42', 'a claimed task with a blocker still ranks highest')
})

test('fetchOpenBoardTasks reads the open Board route and normalizes the rows', async () => {
  const calls = []
  const signal = new AbortController().signal
  const fetchImpl = async (url, init) => {
    calls.push([url, init])
    return {
      ok: true,
      json: async () => ({ tasks: [row(50, 'claimed', { for: 'principal+Explorer', title: 'Explore' }), row(51, 'completed', { for: 'principal+Explorer' })] }),
    }
  }
  const tasks = await fetchOpenBoardTasks(signal, fetchImpl)
  assert.equal(calls[0][0], 'api/rs-board.read?view=tasks&state=open&limit=200')
  assert.equal(calls[0][1].credentials, 'same-origin')
  assert.equal(calls[0][1].cache, 'no-store')
  assert.equal(calls[0][1].headers.accept, 'application/json')
  assert.equal(calls[0][1].signal, signal)
  assert.deepEqual(tasks.map(task => task.id), ['50'])
  await assert.rejects(() => fetchOpenBoardTasks(undefined, async () => ({ ok: false, status: 404 })), /HTTP 404/)
})

function fakeWatchEnv() {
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
  const tick = (id) => { timers.get(id)?.() }
  return { doc, timers, intervals, interval, clearInterval, tick }
}

test('watchSidebarTasks polls every 5s, keeps the last result on failure, pauses/aborts hidden, and cleans up', async () => {
  assert.equal(TASK_POLL_MS, 5000)
  const env = fakeWatchEnv()
  const signals = []
  const snapshots = []
  let fail = false
  const fetchTasks = async (signal) => {
    signals.push(signal)
    if (fail) throw new Error('Board offline')
    return [row(60, 'claimed', { for: 'principal+Explorer', title: 'Polled task', createdAt: 100 })]
  }
  const stop = watchSidebarTasks(snapshot => snapshots.push(snapshot), {
    document: env.doc,
    setInterval: env.interval,
    clearInterval: env.clearInterval,
    fetchTasks,
  })
  assert.equal(snapshots.length, 1, 'the initial snapshot carries the Main Bot logo before the first fetch')
  assert.equal(snapshots[0].explorer, undefined)
  assert.equal(snapshots[0].__logo, MAIN_BOT_LOGO)
  await tick()
  assert.equal(env.intervals[0], 5000)
  assert.equal(env.timers.size, 1)
  assert.equal(snapshots.length, 2)
  assert.equal(snapshots[1].explorer.id, '60')
  assert.equal(snapshots[1].__logo, MAIN_BOT_LOGO)
  assert.equal(env.doc.listenerCount('visibilitychange'), 1)

  // A failed poll is silent and keeps the previous snapshot.
  fail = true
  env.tick(1)
  await tick()
  assert.equal(snapshots.length, 2)
  fail = false
  env.tick(1)
  await tick()
  assert.equal(snapshots.length, 2, 'identical results do not notify')

  // Hidden aborts an in-flight request and pauses the timer.
  let aborted = false
  const pending = watchSidebarTasks(() => {}, {
    document: env.doc,
    setInterval: env.interval,
    clearInterval: env.clearInterval,
    fetchTasks: signal => new Promise(() => {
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
  assert.equal(env.timers.size, 0, 'all pollers cleared their interval')

  // Stop clears the timer, removes the visibility listener, and aborts an in-flight refresh.
  const env2 = fakeWatchEnv()
  let inFlightSignal = null
  const stopPending = watchSidebarTasks(() => {}, {
    document: env2.doc,
    setInterval: env2.interval,
    clearInterval: env2.clearInterval,
    fetchTasks: signal => new Promise(() => { inFlightSignal = signal }),
  })
  await tick()
  stopPending()
  assert.equal(inFlightSignal.aborted, true)
  assert.equal(env2.doc.listenerCount('visibilitychange'), 0)
  assert.equal(env2.timers.size, 0)
})

test('watchSidebarTasks ignores hidden refreshes and resumes when visible', async () => {
  const env = fakeWatchEnv()
  env.doc.hidden = true
  let calls = 0
  const snapshots = []
  const stop = watchSidebarTasks(snapshot => snapshots.push(snapshot), {
    document: env.doc,
    setInterval: env.interval,
    clearInterval: env.clearInterval,
    fetchTasks: async () => {
      calls += 1
      return [row(70, 'ready', { for: 'principal+Deploy', title: 'Release' })]
    },
  })
  assert.equal(snapshots.length, 1, 'the logo snapshot arrives even while hidden')
  assert.equal(snapshots[0].__logo, MAIN_BOT_LOGO)
  await tick()
  assert.equal(calls, 0)
  env.timers.get(1)?.()
  await tick()
  assert.equal(calls, 0)
  env.doc.hidden = false
  env.doc.fire('visibilitychange')
  await tick()
  assert.equal(calls, 1)
  assert.equal(snapshots.length, 2)
  assert.equal(snapshots[1].deploy.id, '70')
  stop()
  assert.equal(env.timers.size, 0)
})
