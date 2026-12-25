// The desktop Task chain dock above the composer: status-grouped tabs with counts,
// default-tab selection, always-visible loading/empty/failure states, collapse
// persistence, row click -> panel action + Task chain focus request, polling and
// visibility cleanup, and the desktop mount point.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const APP = dirname(dirname(fileURLToPath(import.meta.url)))
const { outputFiles } = await build({
  stdin: {
    contents: "export { TaskChainDock, groupedTaskChains, defaultTabOf, TASK_CHAIN_DOCK_POLL_MS, TASK_CHAIN_DOCK_COLLAPSED_KEY } from './ui/src/task-chain-dock.js'\nexport { peekTaskChainFocus, subscribeTaskChainFocus, resetTaskChainFocusForTests } from '../ds-bot/src/client/task-chain-focus.js'\n",
    resolveDir: APP,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

let instance = null
const slot = () => instance.slots[instance.cursor++] ??= {}
const react = {
  Fragment: 'fragment',
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
  useState(initial) {
    const own = instance
    const entry = slot()
    if (!('value' in entry)) entry.value = typeof initial === 'function' ? initial() : initial
    return [entry.value, (next) => {
      const value = typeof next === 'function' ? next(entry.value) : next
      if (Object.is(value, entry.value)) return
      entry.value = value
      own.update()
    }]
  },
  useEffect(run, deps) {
    const entry = slot()
    if (entry.deps && deps && deps.every((dep, index) => Object.is(dep, entry.deps[index]))) return
    entry.deps = deps
    instance.effects.push(() => { entry.cleanup?.(); entry.cleanup = run() })
  },
  useRef(initial) {
    const entry = slot()
    entry.ref ??= { current: initial }
    return entry.ref
  },
  useId() {
    const entry = slot()
    entry.id ??= 'tcd'
    return entry.id
  },
  useMemo: make => make(),
  useCallback: fn => fn,
  memo: component => component,
}

function mount(Component, firstProps) {
  const self = {
    props: firstProps, slots: [], cursor: 0, effects: [], tree: null, busy: false, again: false,
    update() {
      if (self.busy) { self.again = true; return }
      self.busy = true
      do {
        self.again = false
        instance = self
        self.cursor = 0
        self.effects = []
        try { self.tree = Component(self.props) } finally { instance = null }
        assert.equal(self.cursor, self.hookCount ??= self.cursor, 'hook count changed between renders')
        for (const effect of self.effects) effect()
      } while (self.again)
      self.busy = false
    },
  }
  self.update()
  return {
    get tree() { return self.tree },
    rerender(props) { self.props = props; self.update() },
    unmount() { for (const entry of self.slots) entry?.cleanup?.() },
  }
}

const expand = node => (typeof node?.type === 'function' ? node.type(node.props) : node)
const nodes = (tree, match, out = []) => {
  if (tree === null || tree === undefined || typeof tree !== 'object') return out
  if (Array.isArray(tree)) { for (const item of tree) nodes(item, match, out); return out }
  if (typeof tree.type === 'function') {
    const expanded = expand(tree)
    return expanded ? nodes(expanded, match, out) : out
  }
  if (match(tree)) out.push(tree)
  for (const child of tree.children ?? []) nodes(child, match, out)
  return out
}
const hasClass = (node, className) => typeof node.props?.className === 'string' && node.props.className.split(/\s+/).includes(className)
const byClass = (tree, className) => nodes(tree, node => hasClass(node, className))
const textOf = (tree, out = []) => {
  if (tree === null || tree === undefined || typeof tree === 'boolean') return out
  if (typeof tree === 'string' || typeof tree === 'number') { out.push(String(tree)); return out }
  if (Array.isArray(tree)) { for (const item of tree) textOf(item, out); return out }
  if (typeof tree.type === 'function') {
    const expanded = expand(tree)
    if (expanded) textOf(expanded, out)
    return out
  }
  return textOf(tree.children, out)
}

let fetchImpl = async () => { throw new Error('fetch not configured') }
let fetchCalls = []
const intervals = []
let nextIntervalId = 1
const documentListeners = new Map()
const documentStub = {
  hidden: false,
  addEventListener(type, fn) {
    if (!documentListeners.has(type)) documentListeners.set(type, new Set())
    documentListeners.get(type).add(fn)
  },
  removeEventListener(type, fn) { documentListeners.get(type)?.delete(fn) },
  querySelector: () => null,
  body: {},
}
const dispatchVisibility = () => {
  for (const fn of documentListeners.get('visibilitychange') ?? []) fn()
}
const storage = new Map()
const localStorageStub = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => { storage.set(key, String(value)) },
  removeItem: key => { storage.delete(key) },
}
const sandbox = {
  document: documentStub,
  window: { matchMedia: () => ({ matches: false }) },
  navigator: { onLine: true },
  localStorage: localStorageStub,
  fetch: (...args) => {
    fetchCalls.push(args)
    return fetchImpl(...args)
  },
  setTimeout, clearTimeout,
  setInterval: (fn, ms) => {
    const entry = { id: nextIntervalId++, fn, ms, cleared: false }
    intervals.push(entry)
    return entry.id
  },
  clearInterval: (id) => {
    const entry = intervals.find(item => item.id === id)
    if (entry) entry.cleared = true
  },
  AbortController, URL, URLSearchParams, console,
}
const module = { exports: {} }
runInNewContext(outputFiles[0].text, {
  ...sandbox,
  module, exports: module.exports,
  require: name => (name === 'react' ? react : {}),
})
const {
  TaskChainDock,
  groupedTaskChains,
  defaultTabOf,
  TASK_CHAIN_DOCK_POLL_MS,
  TASK_CHAIN_DOCK_COLLAPSED_KEY,
  peekTaskChainFocus,
  subscribeTaskChainFocus,
  resetTaskChainFocusForTests,
} = module.exports

const GROUP_ORDER = ['needs-human', 'claimed', 'ready', 'waiting', 'failed', 'unknown', 'canceled', 'completed']
const jsonResponse = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })
const boardRow = (id, task, message = {}) => ({
  message: {
    id,
    text: `Task ${id} title\nFull body for ${id}`,
    channel: 'dsh/DS-Bot',
    createdAt: '2026-12-24T02:00:00.000Z',
    author: { name: 'lead' },
    labels: {},
    task,
    ...message,
  },
  replies: 0,
  last: null,
})
const settle = () => new Promise(done => setTimeout(done, 10))
const resetHarness = () => {
  fetchImpl = async () => { throw new Error('fetch not configured') }
  fetchCalls = []
  intervals.length = 0
  nextIntervalId = 1
  documentListeners.clear()
  documentStub.hidden = false
  storage.clear()
  resetTaskChainFocusForTests()
}

const sampleBoard = () => ({
  tasks: [
    boardRow('100', { state: 'claimed' }, { createdAt: '2026-12-24T00:00:00.000Z' }),
    boardRow('101', { state: 'claimed', for: 'local:user:konghayao+Chief' }, { createdAt: '2026-12-24T00:00:02.000Z' }),
    boardRow('102', { state: 'ready' }, { createdAt: '2026-12-24T00:00:05.000Z' }),
    boardRow('103', { state: 'claimed' }, { createdAt: '2026-12-24T00:00:01.000Z' }),
    boardRow('104', { state: 'waiting', needs: ['101'] }, { createdAt: '2026-12-24T00:00:06.000Z' }),
    boardRow('105', { state: 'blocked' }, { createdAt: '2026-12-24T00:00:07.000Z' }),
  ],
  cursor: null,
})

const tabOf = (tree, key) => byClass(tree, 'bt-tcd-tab').find(tab => tab.props['data-tab'] === key)
const bodyOf = tree => byClass(tree, 'bt-tcd-body')[0]
const rowIds = tree => byClass(tree, 'bt-tcd-row').map(row => row.props['data-task-id'])

test('groupedTaskChains buckets roots in the right-panel status order and defaultTabOf prefers Claimed then the first non-empty group', () => {
  const groups = groupedTaskChains(sampleBoard().tasks)
  assert.deepEqual(Array.from(groups, group => group.key), GROUP_ORDER)
  const claimed = groups.find(group => group.key === 'claimed')
  assert.deepEqual(Array.from(claimed.chains, chain => chain.rootId), ['101', '103', '100'])
  assert.equal(claimed.chains[0].descendants, 1)
  assert.deepEqual(Array.from(groups.find(group => group.key === 'needs-human').chains, chain => chain.rootId), ['105'])
  assert.deepEqual(Array.from(groups.find(group => group.key === 'ready').chains, chain => chain.rootId), ['102'])
  assert.equal(groups.find(group => group.key === 'waiting').chains.length, 0, 'a waiting child stays in its claimed root chain')
  assert.equal(defaultTabOf(groups), 'claimed')

  const readyOnly = groupedTaskChains([boardRow('102', { state: 'ready' }), boardRow('106', { state: 'completed' })])
  assert.equal(defaultTabOf(readyOnly), 'ready')
  const blockedFirst = groupedTaskChains([boardRow('105', { state: 'blocked' }), boardRow('102', { state: 'ready' })])
  assert.equal(defaultTabOf(blockedFirst), 'needs-human')
  assert.equal(defaultTabOf(groupedTaskChains([])), 'claimed')
})

test('TaskChainDock always renders header and status tabs, and each tab filters active group rows', async () => {
  resetHarness()
  fetchImpl = async () => jsonResponse(sampleBoard())
  const view = mount(TaskChainDock, { sessionId: 's1', actions: { openTaskChain() {} } })
  await settle()

  const head = byClass(view.tree, 'bt-tcd-head')[0]
  assert.ok(head, 'the dock renders its header')
  assert.equal(head.props['aria-expanded'], true)
  assert.equal(head.props['aria-controls'], 'tcd')
  assert.ok(textOf(head).join('').includes('Task chain'))
  assert.ok(textOf(head).join('').includes('Claimed · 3'))
  const body = bodyOf(view.tree)
  assert.equal(body.props.id, 'tcd')
  assert.equal(body.props.hidden, false)
  assert.equal(body.props['data-group'], 'claimed')

  const tabs = byClass(view.tree, 'bt-tcd-tab')
  assert.deepEqual(tabs.map(tab => tab.props['data-tab']), GROUP_ORDER)
  assert.deepEqual(tabs.map(tab => tab.props['aria-selected']), [false, true, false, false, false, false, false, false])
  assert.equal(tabs.every(tab => tab.props.role === 'tab' && tab.props['aria-controls'] === 'tcd-list'), true)
  const tabInfo = Object.fromEntries(tabs.map(tab => [tab.props['data-tab'], {
    label: textOf(byClass(tab, 'bt-tcd-tab-label')[0]).join(''),
    count: textOf(byClass(tab, 'bt-tcd-tab-count')[0]).join(''),
  }]))
  assert.deepEqual(tabInfo, {
    'needs-human': { label: 'Needs your decision', count: '1' },
    claimed: { label: 'Claimed', count: '3' },
    ready: { label: 'Ready', count: '1' },
    waiting: { label: 'Waiting', count: '0' },
    failed: { label: 'Failed', count: '0' },
    unknown: { label: 'Other', count: '0' },
    canceled: { label: 'Canceled', count: '0' },
    completed: { label: 'Completed', count: '0' },
  })

  assert.deepEqual(rowIds(view.tree), ['101', '103', '100'])
  const firstRow = byClass(view.tree, 'bt-tcd-row')[0]
  const firstHit = byClass(firstRow, 'bt-tcd-row-hit')[0]
  assert.equal(textOf(byClass(firstRow, 'bt-tcd-id')[0]).join(''), 'Task #101')
  assert.equal(textOf(byClass(firstRow, 'bt-tcd-row-title')[0]).join(''), 'Task 101 title')
  assert.equal(firstHit.props.title, 'Task 101 title\nFull body for 101')
  assert.match(firstHit.props['aria-label'], /^Task #101: Task 101 title · Claimed$/)
  assert.equal(textOf(byClass(firstRow, 'bt-tcd-assignee')[0]).join(''), '@Chief')
  assert.equal(textOf(byClass(firstRow, 'bt-tcd-following')[0]).join(''), '1 following task')
  assert.equal(byClass(firstRow, 'bt-tcd-row-meta').length, 1)
  assert.equal(byClass(byClass(view.tree, 'bt-tcd-row')[1], 'bt-tcd-assignee').length, 0)
  assert.equal(byClass(firstRow, 'bt-tcd-row-hit').length, 1)
  assert.equal(nodes(firstRow, node => node.type === 'button').length, 1)

  // Switching tabs filters only the list; polling and collapse state stay untouched.
  const intervalCount = intervals.length
  tabOf(view.tree, 'ready').props.onClick()
  await settle()
  assert.equal(bodyOf(view.tree).props['data-group'], 'ready')
  assert.equal(tabOf(view.tree, 'ready').props['aria-selected'], true)
  assert.equal(tabOf(view.tree, 'claimed').props['aria-selected'], false)
  assert.ok(textOf(byClass(view.tree, 'bt-tcd-head')[0]).join('').includes('Ready · 1'))
  assert.deepEqual(rowIds(view.tree), ['102'])
  assert.equal(byClass(view.tree, 'bt-tcd-head')[0].props['aria-expanded'], true)
  assert.equal(intervals.length, intervalCount)

  tabOf(view.tree, 'needs-human').props.onClick()
  await settle()
  assert.deepEqual(rowIds(view.tree), ['105'])
  assert.match(byClass(view.tree, 'bt-tcd-row-hit')[0].props['aria-label'], /· Needs your decision$/)

  tabOf(view.tree, 'waiting').props.onClick()
  await settle()
  assert.equal(byClass(view.tree, 'bt-tcd-row').length, 0)
  assert.equal(byClass(view.tree, 'bt-tcd-list').length, 0)
  assert.equal(textOf(byClass(view.tree, 'bt-tcd-empty')[0]).join(''), 'No matching Board tasks')
  assert.equal(byClass(view.tree, 'bt-tcd-tab').length, 8, 'tabs stay available on an empty tab')
  view.unmount()
})

test('TaskChainDock selects the first non-empty status group when Claimed has no tasks', async () => {
  resetHarness()
  fetchImpl = async () => jsonResponse({
    tasks: [
      boardRow('102', { state: 'ready' }, { createdAt: '2026-12-24T00:00:05.000Z' }),
      boardRow('107', { state: 'completed' }, { createdAt: '2026-12-24T00:00:06.000Z' }),
    ],
    cursor: null,
  })
  const view = mount(TaskChainDock, { sessionId: 's1', actions: { openTaskChain() {} } })
  await settle()
  assert.equal(bodyOf(view.tree).props['data-group'], 'ready')
  assert.equal(tabOf(view.tree, 'ready').props['aria-selected'], true)
  assert.equal(tabOf(view.tree, 'claimed').props['aria-selected'], false)
  assert.deepEqual(rowIds(view.tree), ['102'])
  assert.ok(textOf(byClass(view.tree, 'bt-tcd-head')[0]).join('').includes('Ready · 1'))
  tabOf(view.tree, 'claimed').props.onClick()
  await settle()
  assert.equal(bodyOf(view.tree).props['data-group'], 'claimed')
  assert.equal(textOf(byClass(view.tree, 'bt-tcd-empty')[0]).join(''), 'No matching Board tasks')
  view.unmount()
})

test('TaskChainDock stays visible while loading, when the board is empty, and after the first load fails', async () => {
  resetHarness()
  const pending = Promise.withResolvers()
  fetchImpl = () => pending.promise
  const loading = mount(TaskChainDock, { sessionId: 's1', actions: { openTaskChain() {} } })
  assert.ok(loading.tree, 'loading does not hide the dock')
  assert.ok(byClass(loading.tree, 'bt-tcd-head').length === 1)
  assert.equal(byClass(loading.tree, 'bt-tcd-tab').length, 8)
  assert.equal(bodyOf(loading.tree).props['data-group'], 'claimed')
  assert.equal(textOf(byClass(loading.tree, 'bt-tcd-empty')[0]).join(''), 'Loading Board tasks…')
  pending.resolve(jsonResponse({ tasks: [], cursor: null }))
  await settle()
  assert.ok(byClass(loading.tree, 'bt-tcd-head').length === 1)
  assert.equal(textOf(byClass(loading.tree, 'bt-tcd-empty')[0]).join(''), 'No Board tasks yet')
  assert.deepEqual(byClass(loading.tree, 'bt-tcd-tab-count').map(node => textOf(node).join('')), ['0', '0', '0', '0', '0', '0', '0', '0'])
  loading.unmount()

  resetHarness()
  fetchImpl = async () => { throw new Error('network down') }
  const failed = mount(TaskChainDock, { sessionId: 's1', actions: { openTaskChain() {} } })
  await settle()
  assert.ok(failed.tree, 'a failed first load keeps the dock visible')
  assert.equal(byClass(failed.tree, 'bt-tcd-head').length, 1)
  assert.equal(byClass(failed.tree, 'bt-tcd-tab').length, 8)
  assert.equal(textOf(byClass(failed.tree, 'bt-tcd-empty')[0]).join(''), 'No Board tasks yet')
  assert.equal(nodes(failed.tree, node => node.props?.role === 'alert').length, 0, 'failures stay silent')
  failed.unmount()
})

test('TaskChainDock collapses from its header, keeps the active tab in the compact header, and persists the state', async () => {
  resetHarness()
  fetchImpl = async () => jsonResponse(sampleBoard())
  const view = mount(TaskChainDock, { sessionId: 's1', actions: { openTaskChain() {} } })
  await settle()
  const head = () => byClass(view.tree, 'bt-tcd-head')[0]
  assert.equal(head().props['aria-expanded'], true)
  assert.equal(bodyOf(view.tree).props.hidden, false)

  tabOf(view.tree, 'ready').props.onClick()
  await settle()
  assert.equal(bodyOf(view.tree).props['data-group'], 'ready')

  head().props.onClick()
  await settle()
  assert.equal(head().props['aria-expanded'], false)
  assert.equal(bodyOf(view.tree).props.hidden, true)
  assert.equal(storage.get(TASK_CHAIN_DOCK_COLLAPSED_KEY), '1')
  assert.ok(textOf(head()).join('').includes('Task chain'), 'the compact header keeps the title')
  assert.ok(textOf(head()).join('').includes('Ready · 1'), 'the compact header keeps the active tab and count')

  head().props.onClick()
  await settle()
  assert.equal(head().props['aria-expanded'], true)
  assert.equal(bodyOf(view.tree).props.hidden, false)
  assert.equal(bodyOf(view.tree).props['data-group'], 'ready', 'expanding keeps the chosen tab')
  assert.deepEqual(rowIds(view.tree), ['102'])
  assert.equal(storage.get(TASK_CHAIN_DOCK_COLLAPSED_KEY), '0')
  view.unmount()

  storage.set(TASK_CHAIN_DOCK_COLLAPSED_KEY, '1')
  const remembered = mount(TaskChainDock, { sessionId: 's1', actions: { openTaskChain() {} } })
  await settle()
  assert.equal(byClass(remembered.tree, 'bt-tcd-head')[0].props['aria-expanded'], false)
  assert.equal(bodyOf(remembered.tree).props.hidden, true)
  assert.ok(byClass(remembered.tree, 'bt-tcd-head').length === 1)
  remembered.unmount()
})

test('clicking rows in different status tabs opens the panel action and sends fresh focus requests', async () => {
  resetHarness()
  fetchImpl = async () => jsonResponse(sampleBoard())
  const actionCalls = []
  const focusEvents = []
  const off = subscribeTaskChainFocus(event => focusEvents.push(event))
  try {
    const view = mount(TaskChainDock, {
      sessionId: 'sess-1',
      actions: { openTaskChain: (taskId, sessionId) => actionCalls.push({ taskId, sessionId }) },
    })
    await settle()
    const hit = id => byClass(byClass(view.tree, 'bt-tcd-row').find(row => row.props['data-task-id'] === id), 'bt-tcd-row-hit')[0]
    hit('101').props.onClick()
    assert.deepEqual(actionCalls, [{ taskId: '101', sessionId: 'sess-1' }])
    assert.equal(focusEvents.length, 1)
    assert.deepEqual(JSON.parse(JSON.stringify(focusEvents[0])), { taskId: '101', seq: 1 })
    assert.deepEqual(JSON.parse(JSON.stringify(peekTaskChainFocus())), { taskId: '101', seq: 1 })

    hit('101').props.onClick()
    assert.deepEqual(actionCalls.map(call => call.taskId), ['101', '101'], 'same-task click still fires')
    assert.deepEqual(focusEvents.map(event => event.seq), [1, 2], 'same-task focus gets a new sequence')

    tabOf(view.tree, 'ready').props.onClick()
    await settle()
    hit('102').props.onClick()
    tabOf(view.tree, 'needs-human').props.onClick()
    await settle()
    hit('105').props.onClick()
    assert.deepEqual(actionCalls.map(call => call.taskId), ['101', '101', '102', '105'])
    assert.deepEqual(focusEvents.map(event => [event.taskId, event.seq]), [['101', 1], ['101', 2], ['102', 3], ['105', 4]])
    assert.deepEqual(JSON.parse(JSON.stringify(peekTaskChainFocus())), { taskId: '105', seq: 4 })
    view.unmount()
  } finally {
    off()
  }
})

test('TaskChainDock polls every 5s, pauses and aborts while hidden, resumes, keeps data on failure, and cleans up', async () => {
  resetHarness()
  assert.equal(TASK_CHAIN_DOCK_POLL_MS, 5000)
  const pendingFetch = () => {
    const holder = {}
    holder.promise = new Promise((resolve, reject) => { holder.resolve = resolve; holder.reject = reject })
    return holder
  }
  let current = pendingFetch()
  fetchImpl = (url, init) => { current.init = init; return current.promise }
  const view = mount(TaskChainDock, { sessionId: 's1', actions: { openTaskChain() {} } })
  assert.equal(intervals.length, 1)
  assert.equal(intervals[0].ms, 5000)
  assert.equal(fetchCalls.length, 1)
  assert.equal(String(fetchCalls[0][0]), 'api/rs-board.read?view=tasks&state=all&limit=200')

  current.resolve(jsonResponse({ tasks: [boardRow('100', { state: 'claimed' })], cursor: null }))
  await settle()
  assert.deepEqual(rowIds(view.tree), ['100'])
  assert.equal(bodyOf(view.tree).props['data-group'], 'claimed')

  // Poll refresh picks up newly grouped tasks and follows the default tab while none was chosen.
  current = pendingFetch()
  intervals[0].fn()
  assert.equal(fetchCalls.length, 2)
  current.resolve(jsonResponse({ tasks: [boardRow('101', { state: 'ready' }, { createdAt: '2026-12-24T00:00:02.000Z' })], cursor: null }))
  await settle()
  assert.equal(bodyOf(view.tree).props['data-group'], 'ready')
  assert.deepEqual(rowIds(view.tree), ['101'])

  // A failed poll keeps the last result silently.
  current = pendingFetch()
  intervals[0].fn()
  assert.equal(fetchCalls.length, 3)
  current.reject(new Error('network down'))
  await settle()
  assert.equal(bodyOf(view.tree).props['data-group'], 'ready')
  assert.deepEqual(rowIds(view.tree), ['101'])
  assert.equal(nodes(view.tree, node => node.props?.role === 'alert').length, 0)

  // Hidden page aborts the in-flight request and skips interval polls.
  current = pendingFetch()
  intervals[0].fn()
  assert.equal(fetchCalls.length, 4)
  const signal = current.init.signal
  documentStub.hidden = true
  dispatchVisibility()
  assert.equal(signal.aborted, true, 'hiding aborts the in-flight Board read')
  intervals[0].fn()
  assert.equal(fetchCalls.length, 4, 'hidden intervals do not fetch')

  // Visible again loads immediately.
  documentStub.hidden = false
  current = pendingFetch()
  dispatchVisibility()
  assert.equal(fetchCalls.length, 5)
  current.resolve(jsonResponse({ tasks: [boardRow('102', { state: 'claimed' })], cursor: null }))
  await settle()
  assert.deepEqual(rowIds(view.tree), ['102'])

  // Unmount aborts an in-flight read, clears the interval, and stops listening.
  current = pendingFetch()
  intervals[0].fn()
  const unmountSignal = current.init.signal
  view.unmount()
  assert.equal(intervals[0].cleared, true)
  assert.equal(unmountSignal.aborted, true)
  assert.equal(documentListeners.get('visibilitychange')?.size ?? 0, 0)
})

test('the desktop composer mounts the Task chain dock in team chats and Quest view with scrollable tabs and narrow-safe CSS', () => {
  const queueDock = readFileSync(new URL('../ui/src/queue-dock.js', import.meta.url), 'utf8')
  assert.match(queueDock, /import \{ TaskChainDock \} from '\.\/task-chain-dock\.js'/)
  assert.match(queueDock, /!classic \? h\(TaskChainDock, \{ sessionId, actions \}\) : null/)
  const lazy = readFileSync(new URL('../ui/src/lazy-client/queue-dock-lazy.js', import.meta.url), 'utf8')
  assert.match(lazy, /const canTaskChain = !classic && typeof actions\?\.openTaskChain === 'function'/)
  const dock = readFileSync(new URL('../ui/src/task-chain-dock.js', import.meta.url), 'utf8')
  assert.match(dock, /if \(!canOpen\) return null/)
  assert.doesNotMatch(dock, /chains\.length === 0\) return null/, 'the dock stays visible without tasks')
  assert.match(dock, /Loading Board tasks…/)
  assert.match(dock, /No Board tasks yet/)
  assert.match(dock, /No matching Board tasks/)
  const css = readFileSync(new URL('../ui/src/app.css', import.meta.url), 'utf8')
  assert.match(css, /\.bt-tcd\{[^}]*max-width:min\(992px,100%\)[^}]*margin:0 auto/)
  assert.match(css, /\.bt-tcd-body\[hidden\]\{display:none\}/)
  assert.match(css, /\.bt-tcd-tabs\{[^}]*max-width:100%[^}]*overflow-x:auto/)
  assert.match(css, /\.bt-tcd-tab\{[^}]*flex:none[^}]*white-space:nowrap/)
  assert.match(css, /\.bt-tcd-tab\[aria-selected=true\]\{[^}]*var\(--bt-accent-soft\)/)
  assert.match(css, /\.bt-tcd-list\{[^}]*max-height:168px[^}]*overflow-y:auto/)
  assert.match(css, /\.bt-tcd-empty\{[^}]*min-height:44px/)
  assert.match(css, /\.bt-tcd-row-title\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)
  assert.match(css, /\.bt-tcd-id\{[^}]*background:var\(--bt-accent-soft\);color:var\(--bt-accent\)/)
})
