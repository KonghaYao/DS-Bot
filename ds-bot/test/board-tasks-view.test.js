// The Task chain Side App: bundled like the client and driven with a minimal React
// stand-in, a fake same-origin fetch, and a manually controlled visibility/timer stub.
import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const { outputFiles } = await build({
  stdin: {
    contents: "export { BoardTasksView, fetchBoardTasks, BOARD_TASKS_POLL_MS, BOARD_TASKS_LIMIT } from './src/client/board-tasks-app.js'\n",
    resolveDir: PLUGIN,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

let instance = null
const slot = () => instance.slots[instance.cursor++] ??= {}
const react = {
  Fragment: 'fragment',
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
  createContext: (value) => { const ctx = { value }; ctx.Provider = ({ children }) => children; return ctx },
  useContext: ctx => ctx.value,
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
  useRef(initial) {
    const entry = slot()
    entry.ref ??= { current: initial }
    return entry.ref
  },
  useEffect(run, deps) {
    const entry = slot()
    if (entry.deps && deps && deps.every((dep, index) => Object.is(dep, entry.deps[index]))) return
    entry.deps = deps
    instance.effects.push(() => { entry.cleanup?.(); entry.cleanup = run() })
  },
  useLayoutEffect(run, deps) {
    const entry = slot()
    if (entry.deps && deps && deps.every((dep, index) => Object.is(dep, entry.deps[index]))) return
    entry.deps = deps
    instance.effects.push(() => { entry.cleanup?.(); entry.cleanup = run() })
  },
  useMemo: make => make(),
  useCallback(fn, deps) {
    const entry = slot()
    if (!entry.fn || !deps || !entry.deps || deps.some((dep, index) => !Object.is(dep, entry.deps[index]))) {
      entry.fn = fn
      entry.deps = deps
    }
    return entry.fn
  },
  useId: () => 'tc-id',
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  memo: component => component,
  forwardRef: component => component,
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
const sandbox = {
  document: documentStub,
  window: { matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {} },
  navigator: { onLine: true },
  localStorage: { getItem: () => null, setItem() {} },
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
  AbortController, URL, URLSearchParams, btoa, unescape, encodeURIComponent, console,
}
const module = { exports: {} }
runInNewContext(outputFiles[0].text, {
  ...sandbox,
  module, exports: module.exports,
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : {}),
})
const { BoardTasksView, fetchBoardTasks, BOARD_TASKS_POLL_MS, BOARD_TASKS_LIMIT } = module.exports

const flatten = (node, out = []) => {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { node.forEach(child => flatten(child, out)); return out }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (typeof node.type === 'function') return flatten(node.type(node.props), out)
  flatten(node.children, out)
  return out
}
const nodes = (tree, match) => {
  if (tree === null || tree === undefined || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap(child => nodes(child, match))
  if (typeof tree.type === 'function') return nodes(tree.type(tree.props), match)
  return [...(match(tree) ? [tree] : []), ...(tree.children ?? []).flatMap(child => nodes(child, match))]
}
const hasClass = (node, className) => typeof node.props?.className === 'string' && node.props.className.split(/\s+/).includes(className)
const byClass = (tree, className) => nodes(tree, node => hasClass(node, className))
const textOf = tree => flatten(tree).join('')
const buttonByText = (tree, text) => nodes(tree, node => node.type === 'button' && textOf(node) === text)[0]
const settle = () => new Promise(done => setTimeout(done, 10))
const jsonResponse = (data) => ({ ok: true, status: 200, json: async () => data })

const boardRow = (id, task, extra = {}, message = {}) => ({
  message: {
    id,
    text: `Task ${id} title\nFull body for ${id}`,
    channel: 'dsh/DS-Bot',
    createdAt: '2026-12-24T02:00:00.000Z',
    author: { name: 'lead' },
    labels: { area: 'ui' },
    task,
    ...message,
  },
  replies: 0,
  last: null,
  ...extra,
})

const resetHarness = () => {
  fetchImpl = async () => { throw new Error('fetch not configured') }
  fetchCalls = []
  intervals.length = 0
  nextIntervalId = 1
  documentListeners.clear()
  documentStub.hidden = false
}

test('fetchBoardTasks sends the Board read query, follows cursor pages, and dedupes by message id', async () => {
  resetHarness()
  const firstPage = Array.from({ length: BOARD_TASKS_LIMIT }, (_, index) => boardRow(String(index), { state: 'ready' }))
  const secondPage = [boardRow('0', { state: 'ready' }), boardRow('200', { state: 'completed' })]
  const responses = [
    jsonResponse({ tasks: firstPage, cursor: 'page-2' }),
    jsonResponse({ tasks: secondPage, cursor: 'page-3' }),
  ]
  fetchImpl = async () => responses.shift()
  const rows = await fetchBoardTasks()
  assert.equal(fetchCalls.length, 2)
  assert.equal(String(fetchCalls[0][0]), 'api/rs-board.read?view=tasks&state=all&limit=200')
  assert.equal(String(fetchCalls[1][0]), 'api/rs-board.read?view=tasks&state=all&limit=200&cursor=page-2')
  assert.equal(fetchCalls[0][1].credentials, 'same-origin')
  assert.equal(fetchCalls[0][1].cache, 'no-store')
  assert.equal(fetchCalls[0][1].headers.accept, 'application/json')
  assert.ok('signal' in fetchCalls[0][1])
  assert.equal(rows.length, BOARD_TASKS_LIMIT + 1)
  assert.equal(rows.at(-1).message.id, '200')
})

test('fetchBoardTasks stops on a repeated cursor and reports 404, non-JSON, and network errors', async () => {
  resetHarness()
  const fullPage = Array.from({ length: BOARD_TASKS_LIMIT }, (_, index) => boardRow(String(index), { state: 'ready' }))
  const responses = [
    jsonResponse({ tasks: fullPage, cursor: 'same' }),
    jsonResponse({ tasks: fullPage, cursor: 'same' }),
  ]
  fetchImpl = async () => responses.shift()
  await fetchBoardTasks()
  assert.equal(fetchCalls.length, 2)

  resetHarness()
  fetchImpl = async () => ({ ok: false, status: 404, json: async () => ({}) })
  await assert.rejects(() => fetchBoardTasks(), /HTTP 404/)
  resetHarness()
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token') } })
  await assert.rejects(() => fetchBoardTasks(), /Invalid JSON/)
  resetHarness()
  fetchImpl = async () => { throw new Error('network down') }
  await assert.rejects(() => fetchBoardTasks(), /network down/)
})

test('BoardTasksView loads tasks into a dependency chain and expands details on click', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('159', { state: 'completed', needs: ['157'], for: 'local:user:konghayao+deploy', result: 'All checks passed' }, { replies: 2 }, { labels: { area: 'ui', 'board.task': 'completed' } }),
      boardRow('157', { state: 'ready', for: 'local:user:konghayao+lead' }),
      boardRow('160', { state: 'blocked', needs: ['157'], for: 'writer', blocked: { reason: 'Waiting on review' } }),
      boardRow('161', { state: 'waiting', needs: ['159', '160'] }),
      boardRow('170', { state: 'waiting' }),
    ],
    cursor: null,
  }
  const pending = Promise.withResolvers()
  fetchImpl = () => pending.promise
  const view = mount(BoardTasksView, { visible: true })
  assert.equal(fetchCalls.length, 1)
  assert.equal(String(fetchCalls[0][0]), 'api/rs-board.read?view=tasks&state=all&limit=200')
  assert.equal(byClass(view.tree, 'bt-cmap-skel').length, 1, 'loading skeleton before the response')

  pending.resolve(jsonResponse(payload))
  await settle()
  assert.equal(byClass(view.tree, 'bt-cmap-skel').length, 0)
  assert.equal(textOf(byClass(view.tree, 'bt-tchain-heading')[0]), 'Task chain')
  assert.match(textOf(byClass(view.tree, 'bt-tchain-count')[0]), /5 tasks/)

  const rows = byClass(view.tree, 'bt-tchain-row')
  assert.deepEqual(rows.map(row => row.props['data-task-id']), ['157', '159', '160', '161', '170'])
  const row159 = rows.find(row => row.props['data-task-id'] === '159')
  assert.equal(row159.props['data-state'], 'completed')
  const row159Text = textOf(row159)
  assert.match(row159Text, /#159/)
  assert.match(row159Text, /Completed/)
  assert.match(row159Text, /@deploy/)
  assert.match(row159Text, /2 replies/)
  assert.equal(byClass(row159, 'bt-cmap-row-title')[0].children.join(''), 'Task 159 title')
  const row159Hit = byClass(row159, 'bt-tchain-row-hit')[0]
  assert.match(row159Hit.props['aria-label'], /^Task 159: Task 159 title/)
  assert.equal(row159Hit.props['aria-expanded'], false)

  const rail = byClass(view.tree, 'bt-cmap-rail')[0]
  assert.equal(rail.props['aria-hidden'], true)
  const edges = byClass(rail, 'bt-tchain-edge')
  assert.equal(edges.length, 4, 'one edge per loaded needs link')
  assert.ok(edges.some(edge => String(edge.props.d).startsWith('M ') && String(edge.props.d).includes(' L ')))
  assert.equal(byClass(view.tree, 'bt-tchain-pt').length, 5)

  row159Hit.props.onClick()
  await settle()
  const details = byClass(view.tree, 'bt-tchain-detail')
  assert.equal(details.length, 1)
  const detailText = textOf(details[0])
  assert.match(detailText, /Task 159 title/)
  assert.match(detailText, /Full body for 159/)
  assert.match(detailText, /Completed/)
  assert.match(detailText, /@deploy/)
  assert.match(detailText, /lead/)
  assert.match(detailText, /dsh\/DS-Bot/)
  assert.match(detailText, /All checks passed/)
  assert.match(detailText, /2 replies/)
  assert.match(detailText, /Labels/)
  assert.match(detailText, /area: ui/)
  assert.doesNotMatch(detailText, /board\.task/)
  assert.equal(byClass(view.tree, 'bt-tchain-row-hit').find(node => node.props['aria-expanded'] === true).props['aria-label'].includes('Task 159'), true)

  const detailLinks = byClass(details[0], 'bt-tchain-link')
  assert.deepEqual(detailLinks.map(link => textOf(link)), ['#157', '#161'])
  detailLinks[0].props.onClick({ stopPropagation() {} })
  await settle()
  const selectedDetail = byClass(view.tree, 'bt-tchain-detail')[0]
  assert.match(textOf(selectedDetail), /Full body for 157/)
  const row157 = byClass(view.tree, 'bt-tchain-row').find(row => row.props['data-task-id'] === '157')
  byClass(row157, 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.equal(byClass(view.tree, 'bt-tchain-detail').length, 0)

  const row160 = byClass(view.tree, 'bt-tchain-row').find(row => row.props['data-task-id'] === '160')
  row160.props.onMouseEnter()
  await settle()
  const dimmed = byClass(view.tree, 'bt-tchain-row').filter(row => hasClass(row, 'is-dim')).map(row => row.props['data-task-id'])
  assert.deepEqual(dimmed.sort(), ['159', '170'])
  byClass(view.tree, 'bt-tchain-row').find(row => row.props['data-task-id'] === '160').props.onMouseLeave()
  await settle()
  assert.equal(byClass(view.tree, 'bt-tchain-row').filter(row => hasClass(row, 'is-dim')).length, 0)
  view.unmount()
})

test('BoardTasksView shows the empty state and recovers from errors with Retry', async () => {
  resetHarness()
  fetchImpl = async () => jsonResponse({ tasks: [], cursor: null })
  const empty = mount(BoardTasksView, { visible: true })
  await settle()
  assert.equal(byClass(empty.tree, 'bt-tchain-empty').length, 1)
  assert.match(textOf(empty.tree), /No Board tasks yet/)
  empty.unmount()

  for (const failure of [
    async () => ({ ok: false, status: 404, json: async () => ({}) }),
    async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json') } }),
    async () => { throw new Error('network down') },
  ]) {
    resetHarness()
    fetchImpl = failure
    const view = mount(BoardTasksView, { visible: true })
    await settle()
    const alerts = nodes(view.tree, node => node.props?.role === 'alert')
    assert.equal(alerts.length, 1)
    assert.match(textOf(alerts[0]), /Could not load Board tasks/)
    assert.ok(buttonByText(view.tree, 'Retry'))
    view.unmount()
  }

  resetHarness()
  let attempt = 0
  fetchImpl = async () => {
    attempt += 1
    if (attempt === 1) throw new Error('temporary failure')
    return jsonResponse({ tasks: [boardRow('157', { state: 'ready' })], cursor: null })
  }
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  assert.match(textOf(nodes(view.tree, node => node.props?.role === 'alert')[0]), /temporary failure/)
  buttonByText(view.tree, 'Retry').props.onClick()
  await settle()
  assert.equal(nodes(view.tree, node => node.props?.role === 'alert').length, 0)
  assert.deepEqual(byClass(view.tree, 'bt-tchain-row').map(row => row.props['data-task-id']), ['157'])
  view.unmount()
})

test('BoardTasksView polls every 5 seconds only while visible and not hidden, aborts on hide/unmount, and ignores stale answers', async () => {
  resetHarness()
  const pending = []
  fetchImpl = () => new Promise((resolve, reject) => {
    pending.push({ resolve, reject })
  })
  const view = mount(BoardTasksView, { visible: false })
  assert.equal(fetchCalls.length, 0, 'hidden tab does not fetch')
  assert.equal(intervals.length, 0)
  view.rerender({ visible: true })
  assert.equal(fetchCalls.length, 1)
  assert.equal(intervals.length, 1)
  assert.equal(intervals[0].ms, BOARD_TASKS_POLL_MS)
  assert.equal(BOARD_TASKS_POLL_MS, 5000)

  // Stale response after hide/show: the first request resolves late and must not win.
  documentStub.hidden = true
  dispatchVisibility()
  assert.equal(fetchCalls[0][1].signal.aborted, true)
  documentStub.hidden = false
  dispatchVisibility()
  assert.equal(fetchCalls.length, 2)
  pending[1].resolve(jsonResponse({ tasks: [boardRow('159', { state: 'completed' })], cursor: null }))
  await settle()
  pending[0].resolve(jsonResponse({ tasks: [boardRow('157', { state: 'ready' })], cursor: null }))
  await settle()
  assert.deepEqual(byClass(view.tree, 'bt-tchain-row').map(row => row.props['data-task-id']), ['159'])

  // A tick while visible refreshes; overlapping ticks are ignored.
  intervals[0].fn()
  await settle()
  assert.equal(fetchCalls.length, 3)
  intervals[0].fn()
  await settle()
  assert.equal(fetchCalls.length, 3, 'an in-flight refresh blocks re-entry')
  pending[2].resolve(jsonResponse({ tasks: [boardRow('160', { state: 'waiting' })], cursor: null }))
  await settle()
  assert.deepEqual(byClass(view.tree, 'bt-tchain-row').map(row => row.props['data-task-id']), ['160'])

  const pendingCount = fetchCalls.length
  documentStub.hidden = true
  intervals[0].fn()
  await settle()
  assert.equal(fetchCalls.length, pendingCount, 'hidden tab skips timer refresh')
  documentStub.hidden = false

  intervals[0].fn()
  intervals[0].fn()
  await settle()
  assert.equal(fetchCalls.length, pendingCount + 1, 'overlapping refresh is ignored')
  view.unmount()
  assert.equal(intervals[0].cleared, true)
  assert.equal(documentListeners.get('visibilitychange')?.size ?? 0, 0)
  assert.equal(fetchCalls.at(-1)[1].signal.aborted, true)
})
