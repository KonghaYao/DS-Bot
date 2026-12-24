// The Task chain Side App: bundled like the client and driven with a minimal React
// stand-in, a fake same-origin fetch, and a manually controlled visibility/timer stub.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
const jsonResponse = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })
const apiBody = (init) => {
  try { return JSON.parse(init?.body ?? 'null') } catch { return null }
}
const isBoardCall = url => String(url).startsWith('api/rs-board.read')
const routeFetch = ({ board = { tasks: [], cursor: null }, linked = [], boardError = null, linkedError = null, onTodo = null } = {}) => async (url, init) => {
  if (isBoardCall(url, init)) {
    if (boardError) throw boardError
    return jsonResponse(typeof board === 'function' ? board(url, init) : board)
  }
  const body = apiBody(init) ?? {}
  if (body.endpoint === 'chat-map-board-todos') {
    if (linkedError) throw linkedError
    return jsonResponse({ ok: true, value: { todos: typeof linked === 'function' ? linked() : linked } })
  }
  if (body.endpoint === 'chat-map-todo') {
    const value = onTodo ? onTodo(body.payload) : { todos: [] }
    if (value instanceof Error) throw value
    if (value && value.httpError) return jsonResponse({}, value.httpError)
    return jsonResponse({ ok: true, value: value ?? { todos: [] } })
  }
  throw new Error(`unexpected fetch: ${String(url)}`)
}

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

test('BoardTasksView renders root tasks with a flat list of descendants and expands details', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('159', { state: 'completed', needs: ['157'], for: 'local:user:konghayao+deploy', result: 'All checks passed' }, { replies: 2 }, { labels: { area: 'ui', 'board.task': 'completed' } }),
      boardRow('157', { state: 'ready', for: 'local:user:konghayao+lead' }),
      boardRow('160', { state: 'blocked', needs: ['157'], for: 'writer', blocked: { reason: 'Waiting on review' } }),
      boardRow('161', { state: 'waiting', needs: ['159', '160', '999'] }),
      boardRow('170', { state: 'waiting' }),
    ],
    cursor: null,
  }
  const boardPending = Promise.withResolvers()
  const linkedPending = Promise.withResolvers()
  fetchImpl = (url, init) => (isBoardCall(url, init) ? boardPending.promise : linkedPending.promise)
  const view = mount(BoardTasksView, { visible: true })
  assert.equal(fetchCalls.length, 2)
  assert.equal(String(fetchCalls[0][0]), 'api/rs-board.read?view=tasks&state=all&limit=200')
  assert.equal(apiBody(fetchCalls[1][1])?.endpoint, 'chat-map-board-todos')
  assert.equal(byClass(view.tree, 'bt-cmap-skel').length, 1, 'loading skeleton before the response')

  linkedPending.resolve(jsonResponse({ ok: true, value: { todos: [] } }))
  boardPending.resolve(jsonResponse(payload))
  await settle()
  assert.equal(byClass(view.tree, 'bt-cmap-skel').length, 0)
  assert.equal(textOf(byClass(view.tree, 'bt-tchain-heading')[0]), 'Task chain')
  assert.match(textOf(byClass(view.tree, 'bt-tchain-count')[0]), /5 tasks/)
  assert.equal(byClass(view.tree, 'bt-cmap-rail').length, 0, 'the SVG rail is gone')
  assert.equal(byClass(view.tree, 'bt-tchain-edge').length, 0)

  const sections = byClass(view.tree, 'bt-tchain-chain')
  assert.deepEqual(sections.map(section => section.props['data-root-id']), ['157', '170'])
  const [mainSection, lonelySection] = sections

  const mainToggle = byClass(mainSection, 'bt-tchain-toggle')[0]
  assert.ok(mainToggle)
  assert.equal(mainToggle.props['aria-expanded'], true)
  assert.equal(mainToggle.props['aria-controls'], 'task-chain-items-157')
  assert.match(mainToggle.props['aria-label'], /Collapse task list/)
  assert.match(mainToggle.props['aria-label'], /3 following tasks/)
  assert.match(textOf(mainToggle), /3 following tasks/)

  const items = byClass(mainSection, 'bt-tchain-items')[0]
  assert.equal(items.props.id, 'task-chain-items-157')
  assert.equal(items.props.role, 'list')
  assert.equal(items.props.hidden, false)
  assert.equal(nodes(items.children, node => hasClass(node, 'bt-tchain-items')).length, 0, 'no third level: lists are never nested')

  const root157 = byClass(mainSection, 'bt-tchain-root-body')[0]
  assert.equal(root157.props['data-task-id'], '157')
  assert.equal(root157.props.role, undefined)
  assert.ok(hasClass(root157, 'has-toggle'), 'the root row reserves space for its inline toggle')
  assert.equal(byClass(root157, 'bt-tchain-toggle').length, 1, 'the toggle lives inside the root task row')
  assert.equal(byClass(root157, 'bt-tchain-toggle')[0], mainToggle)
  assert.equal(mainToggle.type, 'button')
  const root157Hit = byClass(root157, 'bt-tchain-row-hit')[0]
  assert.equal(root157Hit.type, 'button')
  assert.equal(hasClass(root157Hit, 'bt-tchain-row-hit'), true)
  assert.equal(root157.children[0], mainToggle, 'toggle is a sibling before the root row button')
  assert.equal(root157.children[1], root157Hit)
  assert.equal(byClass(root157Hit, 'bt-tchain-toggle').length, 0, 'toggle is not nested inside the root row button')
  assert.equal(nodes(root157Hit, node => node.type === 'button' && node !== root157Hit).length, 0, 'the root row has no nested buttons')
  const childRows = nodes(items, node => node.props?.role === 'listitem')
  assert.deepEqual(childRows.map(row => row.props['data-task-id']), ['159', '160', '161'])
  // 160 is a grandchild in the DAG but sits flat in the same single list.
  assert.equal(childRows.find(row => row.props['data-task-id'] === '160').props['data-task-id'], '160')
  assert.equal(byClass(lonelySection, 'bt-tchain-toggle').length, 0, 'a root with no descendants has no toggle')
  assert.equal(byClass(lonelySection, 'bt-tchain-items').length, 0)
  const lonelyRoot = byClass(lonelySection, 'bt-tchain-root-body')[0]
  assert.equal(lonelyRoot.props['data-task-id'], '170')
  assert.equal(hasClass(lonelyRoot, 'has-toggle'), false)
  assert.equal(byClass(lonelyRoot, 'bt-tchain-toggle').length, 0)

  const rows = byClass(view.tree, 'bt-tchain-row')
  assert.deepEqual(rows.map(row => row.props['data-task-id']), ['157', '159', '160', '161', '170'])
  const row159 = rows.find(row => row.props['data-task-id'] === '159')
  assert.equal(row159.props['data-state'], 'completed')
  const row159Text = textOf(row159)
  assert.match(row159Text, /#159/)
  assert.match(row159Text, /Completed/)
  assert.match(row159Text, /@deploy/)
  assert.match(row159Text, /2 replies/)
  assert.match(row159Text, /Needs: #157/)
  assert.equal(byClass(row159, 'bt-cmap-row-title')[0].children.join(''), 'Task 159 title')
  const row159Hit = byClass(row159, 'bt-tchain-row-hit')[0]
  assert.match(row159Hit.props['aria-label'], /^Task 159: Task 159 title/)
  assert.equal(row159Hit.props['aria-expanded'], false)

  const row161 = rows.find(row => row.props['data-task-id'] === '161')
  const needs = byClass(row161, 'bt-tchain-needs')[0]
  assert.equal(textOf(needs), 'Needs: #159, #160, #999')
  const missingNeed = byClass(row161, 'bt-tchain-need').find(span => textOf(span) === '#999')
  assert.ok(missingNeed)
  assert.ok(hasClass(missingNeed, 'is-missing'))
  assert.match(textOf(row161), /Missing: #999/)

  byClass(root157, 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  let details = byClass(view.tree, 'bt-tchain-detail')
  assert.equal(details.length, 1)
  assert.match(textOf(details[0]), /Full body for 157/)

  row159Hit.props.onClick()
  await settle()
  details = byClass(view.tree, 'bt-tchain-detail')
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
  byClass(byClass(view.tree, 'bt-tchain-root-body')[0], 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.equal(byClass(view.tree, 'bt-tchain-detail').length, 0)
  view.unmount()
})

test('root chains render needs-human first, completed last, and newest first within a state bucket', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('200', { state: 'blocked' }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
      boardRow('201', { state: 'claimed', blocked: { reason: 'Approve plan' } }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
      boardRow('202', { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
      boardRow('203', { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
      boardRow('204', { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
      boardRow('205', { state: 'blocked', needs: ['204'], blocked: { reason: 'Child blocked' } }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
      boardRow('206', { state: 'waiting' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
      boardRow('207', { state: 'failed' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
      boardRow('208', { state: 'weird' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
      boardRow('209', { state: 'canceled' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
      boardRow('210', { state: 'completed' }, {}, { createdAt: '2026-12-24T00:00:07.000Z' }),
      boardRow('211', { state: 'completed', blocked: { reason: 'Closed' } }, {}, { createdAt: '2026-12-24T00:00:08.000Z' }),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: payload })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  const sections = byClass(view.tree, 'bt-tchain-chain')
  assert.deepEqual(
    sections.map(section => section.props['data-root-id']),
    ['200', '201', '203', '202', '204', '206', '207', '208', '209', '211', '210'],
  )
  const section = rootId => sections.find(item => item.props['data-root-id'] === rootId)
  assert.equal(section('205'), undefined, 'a blocked child does not become a root chain')
  assert.deepEqual(
    nodes(section('204'), row => row.props?.['data-task-id']).map(row => row.props['data-task-id']),
    ['204', '205'],
    'a blocked child stays inside its ready root chain',
  )
  assert.equal(byClass(section('200'), 'bt-tchain-judgment').length, 1)
  assert.equal(byClass(section('211'), 'bt-tchain-judgment').length, 1)
  const rowOrder = byClass(view.tree, 'bt-tchain-row').map(row => row.props['data-task-id'])
  assert.deepEqual(rowOrder, ['200', '201', '203', '202', '204', '205', '206', '207', '208', '209', '211', '210'])
  view.unmount()
})

test('task rows show the short title and details show the full description without repeating it', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow(
        '157',
        { state: 'ready', title: 'Short heading' },
        {},
        { text: 'Full description line\nSecond detail line' },
      ),
      boardRow(
        '159',
        { state: 'completed', needs: ['157'] },
        {},
        { text: 'Old first line\nOld detail line' },
      ),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: payload })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  assert.equal(textOf(byClass(row('157'), 'bt-cmap-row-title')[0]), 'Short heading')
  assert.match(byClass(row('157'), 'bt-tchain-row-hit')[0].props['aria-label'], /^Task 157: Short heading/)
  assert.equal(byClass(row('157'), 'bt-tchain-row-hit')[0].props.title, 'Full description line\nSecond detail line')

  byClass(row('157'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  const detail157 = byClass(view.tree, 'bt-tchain-detail')[0]
  assert.ok(detail157)
  assert.equal(textOf(byClass(detail157, 'bt-tchain-text')[0]), 'Full description line\nSecond detail line')
  assert.equal(textOf(detail157).includes('Short heading'), false, 'detail does not repeat the title')

  // Old tasks without a title keep the clipped first line as the row title and the full text in details.
  const row159 = row('159')
  assert.equal(textOf(byClass(row159, 'bt-cmap-row-title')[0]), 'Old first line')
  byClass(row159, 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  const detail159 = byClass(view.tree, 'bt-tchain-detail')[0]
  assert.equal(textOf(byClass(detail159, 'bt-tchain-text')[0]), 'Old first line\nOld detail line')
  view.unmount()
})

test('root toggles fold and unfold the whole list, keep selection, and survive polling refreshes', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('157', { state: 'ready' }),
      boardRow('159', { state: 'completed', needs: ['157'] }),
      boardRow('160', { state: 'waiting', needs: ['157'] }),
      boardRow('170', { state: 'waiting' }),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: payload })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  const section157 = () => byClass(view.tree, 'bt-tchain-chain').find(section => section.props['data-root-id'] === '157')
  const toggle = () => byClass(section157(), 'bt-tchain-toggle')[0]
  const items = () => byClass(section157(), 'bt-tchain-items')[0]
  assert.match(textOf(toggle()), /2 following tasks/)

  toggle().props.onClick()
  await settle()
  assert.equal(toggle().props['aria-expanded'], false)
  assert.match(toggle().props['aria-label'], /Expand task list/)
  assert.match(textOf(toggle()), /2 following tasks/)
  assert.equal(items().props.hidden, true)
  assert.equal(byClass(section157(), 'bt-tchain-root-body').length, 1, 'the root row stays visible')

  toggle().props.onClick()
  await settle()
  assert.equal(toggle().props['aria-expanded'], true)
  assert.equal(items().props.hidden, false)

  // Selecting a child survives a manual fold and reappears when unfolded.
  const row159 = () => byClass(section157(), 'bt-tchain-row').find(row => row.props['data-task-id'] === '159')
  byClass(row159(), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.match(textOf(byClass(view.tree, 'bt-tchain-detail')[0]), /Full body for 159/)
  toggle().props.onClick()
  await settle()
  assert.equal(items().props.hidden, true)
  assert.match(textOf(byClass(view.tree, 'bt-tchain-detail')[0]), /Full body for 159/)
  toggle().props.onClick()
  await settle()
  assert.equal(items().props.hidden, false)
  assert.match(textOf(byClass(view.tree, 'bt-tchain-detail')[0]), /Full body for 159/)

  // The poll refresh keeps the folded root folded.
  toggle().props.onClick()
  await settle()
  intervals[0].fn()
  await settle()
  assert.equal(fetchCalls.length >= 2, true)
  assert.equal(toggle().props['aria-expanded'], false)
  assert.equal(items().props.hidden, true)
  view.unmount()
})

test('locating a task in a folded list expands its chain, selects it, and scrolls it into view', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('200', { state: 'waiting' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
      boardRow('201', { state: 'waiting', needs: ['200', '159'] }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
      boardRow('157', { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
      boardRow('159', { state: 'completed', needs: ['157'] }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: payload })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  const section = rootId => byClass(view.tree, 'bt-tchain-chain').find(item => item.props['data-root-id'] === rootId)
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  const toggleOf = rootId => byClass(section(rootId), 'bt-tchain-toggle')[0]
  const itemsOf = rootId => byClass(section(rootId), 'bt-tchain-items')[0]
  assert.deepEqual(
    byClass(view.tree, 'bt-tchain-chain').map(item => item.props['data-root-id']),
    ['157', '200'],
    'ready root 157 sorts before waiting root 200',
  )

  const scrollCalls = []
  row('159').props.ref({ scrollIntoView: options => scrollCalls.push(options) })

  // Fold root 157, open root 157's own detail, then follow its Children link to folded child 159.
  toggleOf('157').props.onClick()
  await settle()
  assert.equal(itemsOf('157').props.hidden, true)
  byClass(row('157'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  const rootLinks = byClass(byClass(view.tree, 'bt-tchain-detail')[0], 'bt-tchain-link')
  assert.deepEqual(rootLinks.map(link => textOf(link)), ['#159'])
  rootLinks[0].props.onClick({ stopPropagation() {} })
  await settle()
  assert.equal(toggleOf('157').props['aria-expanded'], true)
  assert.equal(itemsOf('157').props.hidden, false)
  assert.match(textOf(byClass(view.tree, 'bt-tchain-detail')[0]), /Full body for 159/)
  assert.deepEqual(JSON.parse(JSON.stringify(scrollCalls)), [{ block: 'nearest' }])

  // Fold it again, open 201 in the other chain, and follow its Needs link across chains.
  toggleOf('157').props.onClick()
  await settle()
  assert.equal(itemsOf('157').props.hidden, true)
  byClass(row('201'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  const needLinks = byClass(byClass(view.tree, 'bt-tchain-detail')[0], 'bt-tchain-link')
  assert.deepEqual(needLinks.map(link => textOf(link)), ['#200', '#159'])
  needLinks.find(link => textOf(link) === '#159').props.onClick({ stopPropagation() {} })
  await settle()
  assert.equal(toggleOf('157').props['aria-expanded'], true)
  assert.equal(itemsOf('157').props.hidden, false)
  assert.match(textOf(byClass(view.tree, 'bt-tchain-detail')[0]), /Full body for 159/)
  assert.equal(scrollCalls.length, 2)
  assert.equal(scrollCalls[1].block, 'nearest')
  view.unmount()
})

test('BoardTasksView shows the empty state and recovers from errors with Retry', async () => {
  resetHarness()
  fetchImpl = routeFetch({ board: { tasks: [], cursor: null } })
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
  fetchImpl = (url, init) => {
    if (isBoardCall(url, init)) {
      attempt += 1
      if (attempt === 1) return Promise.reject(new Error('temporary failure'))
      return Promise.resolve(jsonResponse({ tasks: [boardRow('157', { state: 'ready' })], cursor: null }))
    }
    return Promise.resolve(jsonResponse({ ok: true, value: { todos: [] } }))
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
  const calls = []
  fetchImpl = (url, init) => new Promise((resolve, reject) => {
    const board = isBoardCall(url, init)
    calls.push({
      board,
      resolve: (payload) => resolve(board ? jsonResponse(payload) : jsonResponse({ ok: true, value: { todos: payload } })),
      reject,
    })
  })
  const boardCalls = () => calls.filter(call => call.board)
  const linkedCalls = () => calls.filter(call => !call.board)
  const view = mount(BoardTasksView, { visible: false })
  assert.equal(calls.length, 0, 'hidden tab does not fetch')
  assert.equal(intervals.length, 0)
  view.rerender({ visible: true })
  assert.equal(calls.length, 2)
  assert.equal(boardCalls().length, 1)
  assert.equal(linkedCalls().length, 1)
  assert.equal(intervals.length, 1)
  assert.equal(intervals[0].ms, BOARD_TASKS_POLL_MS)
  assert.equal(BOARD_TASKS_POLL_MS, 5000)

  // Stale response after hide/show: the first request pair resolves late and must not win.
  documentStub.hidden = true
  dispatchVisibility()
  assert.equal(fetchCalls[0][1].signal.aborted, true)
  assert.equal(fetchCalls[1][1].signal.aborted, true)
  documentStub.hidden = false
  dispatchVisibility()
  assert.equal(calls.length, 4)
  boardCalls()[1].resolve({ tasks: [boardRow('159', { state: 'completed' })], cursor: null })
  linkedCalls()[1].resolve([])
  await settle()
  boardCalls()[0].resolve({ tasks: [boardRow('157', { state: 'ready' })], cursor: null })
  linkedCalls()[0].resolve([])
  await settle()
  assert.deepEqual(byClass(view.tree, 'bt-tchain-row').map(row => row.props['data-task-id']), ['159'])

  // A tick while visible refreshes; overlapping ticks are ignored.
  intervals[0].fn()
  await settle()
  assert.equal(calls.length, 6)
  intervals[0].fn()
  await settle()
  assert.equal(calls.length, 6, 'an in-flight refresh blocks re-entry')
  boardCalls()[2].resolve({ tasks: [boardRow('160', { state: 'waiting' })], cursor: null })
  linkedCalls()[2].resolve([])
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
  assert.equal(fetchCalls.length, pendingCount + 2, 'overlapping refresh is ignored')
  view.unmount()
  assert.equal(intervals[0].cleared, true)
  assert.equal(documentListeners.get('visibilitychange')?.size ?? 0, 0)
  assert.equal(fetchCalls.at(-1)[1].signal.aborted, true)
  assert.equal(fetchCalls.at(-2)[1].signal.aborted, true)
})

test('task rows mark ready, waiting, blocked, failed, canceled, and unknown as muted tones', async () => {
  resetHarness()
  const states = [
    ['ready', '157'],
    ['waiting', '158'],
    ['claimed', '159'],
    ['blocked', '160'],
    ['completed', '161'],
    ['failed', '162'],
    ['canceled', '163'],
    ['weird', '164'],
  ]
  fetchImpl = routeFetch({
    board: {
      tasks: states.map(([state, id]) => boardRow(id, { state })),
      cursor: null,
    },
  })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  const tones = Object.fromEntries(byClass(view.tree, 'bt-tchain-row').map(row => [row.props['data-task-id'], row.props['data-tone']]))
  assert.deepEqual(tones, {
    157: 'muted',
    158: 'muted',
    159: 'normal',
    160: 'muted',
    161: 'normal',
    162: 'muted',
    163: 'muted',
    164: 'muted',
  })
  view.unmount()
})

test('blocked or reasoned root tasks show a decision note outside the row button while children do not', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('195', { state: 'blocked', blocked: { reason: '等待接口字段确认' } }),
      boardRow('196', { state: 'ready', needs: ['195'] }),
      boardRow('300', { state: 'blocked' }),
      boardRow('301', { state: 'completed', blocked: { reason: 'Need approval' } }),
      boardRow('302', { state: 'completed' }),
      boardRow('303', { state: 'claimed' }),
      boardRow('305', { state: 'ready' }),
      boardRow('306', { state: 'blocked', needs: ['305'], blocked: { reason: 'child blocker' } }),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: payload })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  const section = rootId => byClass(view.tree, 'bt-tchain-chain').find(item => item.props['data-root-id'] === rootId)
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  const judgmentOf = rootId => byClass(section(rootId), 'bt-tchain-judgment')

  assert.equal(judgmentOf('195').length, 1)
  const judgment = judgmentOf('195')[0]
  assert.equal(judgment.props.role, 'note')
  assert.equal(judgment.props['data-kind'], 'decision')
  assert.equal(textOf(judgment), 'Needs your decision: 等待接口字段确认')
  assert.equal(textOf(byClass(judgment, 'bt-tchain-judgment-label')[0]), 'Needs your decision: ')
  assert.equal(textOf(byClass(judgment, 'bt-tchain-judgment-reason')[0]), '等待接口字段确认')
  assert.equal(nodes(judgment, node => node.type === 'button').length, 0, 'the judgment note has no buttons')
  const row195 = row('195')
  assert.equal(row195.props['data-tone'], 'muted')
  const row195Hit = byClass(row195, 'bt-tchain-row-hit')[0]
  assert.doesNotMatch(row195Hit.props['aria-label'], /Needs your decision|等待接口字段确认/)
  const row195Note = byClass(row195, 'bt-tchain-judgment')[0]
  assert.equal(row195.children.indexOf(row195Note) > row195.children.indexOf(row195Hit), true, 'the note sits after the row button')
  assert.equal(nodes(section('195'), node => node.props?.role === 'alert').length, 0)

  assert.equal(textOf(judgmentOf('300')[0]), 'Needs your decision')
  assert.equal(byClass(judgmentOf('300')[0], 'bt-tchain-judgment-reason').length, 0)
  assert.equal(textOf(judgmentOf('301')[0]), 'Needs your decision: Need approval')
  assert.equal(row('301').props['data-tone'], 'normal')
  assert.equal(judgmentOf('302').length, 0)
  assert.equal(judgmentOf('303').length, 0)
  assert.equal(judgmentOf('305').length, 0)
  assert.equal(byClass(row('306'), 'bt-tchain-judgment').length, 0, 'blocked child rows show no root decision note')
  assert.equal(row('306').props['data-tone'], 'muted')

  // Folding the root list keeps the decision note visible.
  byClass(section('195'), 'bt-tchain-toggle')[0].props.onClick()
  await settle()
  assert.equal(byClass(section('195'), 'bt-tchain-items')[0].props.hidden, true)
  assert.equal(judgmentOf('195').length, 1)
  assert.equal(textOf(judgmentOf('195')[0]), 'Needs your decision: 等待接口字段确认')
  const toggle = byClass(section('195'), 'bt-tchain-toggle')[0]
  assert.equal(toggle.props['aria-expanded'], false)
  assert.equal(toggle.props['aria-controls'], 'task-chain-items-195')
  toggle.props.onClick()
  await settle()
  assert.equal(byClass(section('195'), 'bt-tchain-items')[0].props.hidden, false)

  // Opening the details keeps the inline Blocked section and the separate note.
  byClass(row('195'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  const expandedRow = row('195')
  const detail = byClass(expandedRow, 'bt-tchain-detail')[0]
  assert.ok(detail)
  assert.match(textOf(detail), /Blocked/)
  assert.match(textOf(detail), /等待接口字段确认/)
  const statusOrder = nodes(expandedRow, node => hasClass(node, 'bt-tchain-judgment') || hasClass(node, 'bt-tchain-detail'))
    .map(node => (hasClass(node, 'bt-tchain-judgment') ? 'note' : 'detail'))
  assert.deepEqual(statusOrder, ['note', 'detail'])
  view.unmount()
})

test('linked Thread Map to-dos appear on task rows and toggle from the task detail', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('157', { state: 'ready' }),
      boardRow('159', { state: 'completed', needs: ['157'] }),
      boardRow('170', { state: 'waiting' }),
    ],
    cursor: null,
  }
  const linked = [
    { id: 'td1', boardTaskId: '157', scopeId: 'b1', scopeKind: 'bot', scopeName: 'Chief', text: 'Trim cold CSS', done: false, source: 'heuristic', nodeId: 'n1', turn: 2, anchorSessionId: 's1', messageId: 'm1', snippet: 'trim', createdAt: 10 },
    { id: 'rt1', boardTaskId: '157', scopeId: 'r1', scopeKind: 'room', scopeName: 'Design', text: 'Shared launch checklist', done: true, source: 'room', syncedRoomTodoId: 'room-1', createdAt: 20 },
    { id: 'u1', boardTaskId: '159', scopeId: 'b1', scopeKind: 'bot', scopeName: 'Chief', text: 'Measure M4 cold boot', done: false, source: 'user', createdAt: 30 },
    { id: 'orphan', boardTaskId: '999', scopeId: 'b1', scopeKind: 'bot', scopeName: 'Chief', text: 'Deleted task todo', done: false, source: 'heuristic', createdAt: 40 },
  ]
  const todoCalls = []
  fetchImpl = routeFetch({
    board: payload,
    linked,
    onTodo: (body) => {
      todoCalls.push(body)
      return {
        todos: linked
          .filter(item => item.scopeId === body.sessionId)
          .map(item => (item.id === body.id ? { ...item, done: body.done === true } : item)),
      }
    },
  })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  assert.equal(textOf(byClass(row('157'), 'bt-tchain-todo-flag')[0]), '2 to-dos')
  assert.equal(textOf(byClass(row('159'), 'bt-tchain-todo-flag')[0]), '1 to-do')
  assert.equal(byClass(row('170'), 'bt-tchain-todo-flag').length, 0)
  assert.equal(textOf(view.tree).includes('Deleted task todo'), false, 'links to missing tasks are not shown')

  byClass(row('157'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  const detail = byClass(view.tree, 'bt-tchain-detail')[0]
  assert.ok(detail)
  assert.match(textOf(detail), /Linked to-dos/)
  const todoRows = byClass(detail, 'bt-tchain-todo')
  assert.equal(todoRows.length, 2)
  assert.match(textOf(todoRows[0]), /Trim cold CSS/)
  assert.match(textOf(todoRows[0]), /Chief/)
  assert.match(textOf(todoRows[1]), /Shared launch checklist/)
  assert.match(textOf(todoRows[1]), /Design/)
  assert.match(textOf(todoRows[1]), /Shared/)
  assert.equal(byClass(todoRows[0], 'bt-cmap-cb-in')[0].props.checked, false)
  assert.equal(byClass(todoRows[1], 'bt-cmap-cb-in')[0].props.checked, true)
  assert.equal(byClass(todoRows[0], 'bt-cmap-cb-in')[0].props.disabled, false)

  byClass(todoRows[0], 'bt-cmap-cb-in')[0].props.onChange()
  await settle()
  assert.equal(todoCalls.length, 1)
  assert.equal(todoCalls[0].sessionId, 'b1')
  assert.equal(todoCalls[0].action, 'toggle')
  assert.equal(todoCalls[0].id, 'td1')
  assert.equal(todoCalls[0].text, 'Trim cold CSS')
  assert.equal(todoCalls[0].source, 'heuristic')
  assert.equal(todoCalls[0].nodeId, 'n1')
  assert.equal(todoCalls[0].turn, 2)
  assert.equal(todoCalls[0].anchorSessionId, 's1')
  assert.equal(todoCalls[0].messageId, 'm1')
  assert.equal(todoCalls[0].snippet, 'trim')
  assert.equal(todoCalls[0].done, true)
  const afterToggle = byClass(byClass(view.tree, 'bt-tchain-detail')[0], 'bt-tchain-todo')
  assert.equal(byClass(afterToggle[0], 'bt-cmap-cb-in')[0].props.checked, true)

  byClass(afterToggle[1], 'bt-cmap-cb-in')[0].props.onChange()
  await settle()
  assert.equal(todoCalls.length, 2)
  assert.equal(todoCalls[1].sessionId, 'r1')
  assert.equal(todoCalls[1].action, 'toggle')
  assert.equal(todoCalls[1].id, 'rt1')
  assert.equal(todoCalls[1].source, 'room')
  assert.equal(todoCalls[1].syncedRoomTodoId, 'room-1')
  assert.equal(todoCalls[1].done, false)
  view.unmount()
})

test('task detail to-dos prefer the shared chatMapTodo action when provided', async () => {
  resetHarness()
  fetchImpl = routeFetch({
    board: { tasks: [boardRow('157', { state: 'ready' })], cursor: null },
    linked: [{
      id: 'u1',
      boardTaskId: '157',
      scopeId: 'b1',
      scopeKind: 'bot',
      scopeName: 'Chief',
      text: 'Measure M4 cold boot',
      done: false,
      source: 'user',
    }],
  })
  const actionCalls = []
  const view = mount(BoardTasksView, {
    visible: true,
    actions: {
      chatMapTodo: async (req) => {
        actionCalls.push(req)
        return { todos: [{ id: req.id, done: req.done }] }
      },
    },
  })
  await settle()
  byClass(byClass(view.tree, 'bt-tchain-row')[0], 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  byClass(byClass(view.tree, 'bt-tchain-detail')[0], 'bt-cmap-cb-in')[0].props.onChange()
  await settle()
  assert.equal(actionCalls.length, 1)
  assert.equal(actionCalls[0].action, 'toggle')
  assert.equal(actionCalls[0].sessionId, 'b1')
  assert.equal(actionCalls[0].id, 'u1')
  assert.equal(actionCalls[0].done, true)
  assert.equal(byClass(byClass(view.tree, 'bt-tchain-detail')[0], 'bt-cmap-cb-in')[0].props.checked, true)
  view.unmount()
})

test('a linked to-do read failure keeps Board tasks visible and Retry reloads them', async () => {
  resetHarness()
  let linkedAttempts = 0
  fetchImpl = (url, init) => {
    if (isBoardCall(url, init)) {
      return Promise.resolve(jsonResponse({ tasks: [boardRow('157', { state: 'ready' })], cursor: null }))
    }
    const body = apiBody(init) ?? {}
    if (body.endpoint === 'chat-map-board-todos') {
      linkedAttempts += 1
      if (linkedAttempts === 1) return Promise.resolve({ ok: false, status: 500, json: async () => ({}) })
      return Promise.resolve(jsonResponse({
        ok: true,
        value: {
          todos: [{
            id: 'td1',
            boardTaskId: '157',
            scopeId: 'b1',
            scopeKind: 'bot',
            scopeName: 'Chief',
            text: 'Trim cold CSS',
            done: false,
            source: 'heuristic',
          }],
        },
      }))
    }
    throw new Error(`unexpected fetch: ${String(url)}`)
  }
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  assert.deepEqual(byClass(view.tree, 'bt-tchain-row').map(row => row.props['data-task-id']), ['157'])
  const status = nodes(view.tree, node => node.props?.role === 'status')[0]
  assert.ok(status)
  assert.match(textOf(status), /Could not load linked to-dos: HTTP 500/)
  assert.equal(byClass(view.tree, 'bt-tchain-todo-flag').length, 0)
  buttonByText(status, 'Retry').props.onClick()
  await settle()
  assert.equal(nodes(view.tree, node => node.props?.role === 'status').length, 0)
  assert.deepEqual(byClass(view.tree, 'bt-tchain-row').map(row => row.props['data-task-id']), ['157'])
  assert.equal(textOf(byClass(view.tree, 'bt-tchain-todo-flag')[0]), '1 to-do')
  assert.equal(linkedAttempts, 2)
  view.unmount()
})

test('waiting dots use the yellow star token and muted styles stay scoped to row buttons', () => {
  const css = readFileSync(new URL('../src/client/side-app-styles.js', import.meta.url), 'utf8')
  assert.ok(css.includes('.bt-tchain-row[data-state=waiting] .bt-tchain-dot,.bt-tchain-detail[data-state=waiting] .bt-tchain-dot{background:var(--bt-star)}'))
  assert.ok(css.includes('.bt-tchain-row[data-state=ready] .bt-tchain-dot,.bt-tchain-detail[data-state=ready] .bt-tchain-dot{background:var(--bt-accent)}'))
  assert.ok(css.includes('.bt-tchain-row[data-tone=muted] > .bt-tchain-row-hit .bt-tchain-title{color:var(--bt-ink-2)}'))
  assert.ok(css.includes('.bt-tchain-row[data-tone=muted] > .bt-tchain-row-hit .bt-tchain-state{color:var(--bt-ink-2)}'))
  assert.ok(css.includes('.bt-tchain-row[data-tone=muted] > .bt-tchain-row-hit .bt-tchain-assignee{color:var(--bt-ink-2)}'))
  assert.ok(css.includes('.bt-tchain-row[data-tone=muted] > .bt-tchain-row-hit .bt-tchain-need.is-missing{color:var(--bt-warn)}'))
  const mutedRules = [...css.matchAll(/\.bt-tchain-row\[data-tone=muted\][^{]*\{/g)].map(match => match[0])
  assert.ok(mutedRules.length >= 6)
  for (const rule of mutedRules) assert.match(rule, /> \.bt-tchain-row-hit/)
  const judgmentRule = /\.bt-tchain-judgment\{[^}]*\}/.exec(css)
  assert.ok(judgmentRule)
  assert.match(judgmentRule[0], /var\(--bt-warn\)/)
  assert.match(judgmentRule[0], /border-radius:6px/)
  assert.doesNotMatch(judgmentRule[0], /#[0-9a-f]{3,8}/i)
})
