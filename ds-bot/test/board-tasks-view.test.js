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
    contents: "export { BoardTasksView, fetchBoardTasks, BOARD_TASKS_POLL_MS, BOARD_TASKS_LIMIT, groupTasksByAgent } from './src/client/board-tasks-app.js'\nexport { Dialog } from './src/client/ui/dialog.js'\nexport { assigneeKey, assigneeBotOf } from './src/client/board-assignee.js'\nexport { requestTaskChainFocus, peekTaskChainFocus, consumeTaskChainFocus, subscribeTaskChainFocus, resetTaskChainFocusForTests } from './src/client/task-chain-focus.js'\n",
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
const windowListeners = new Map()
const windowStub = {
  matchMedia: () => ({ matches: false }),
  addEventListener(type, fn) {
    if (!windowListeners.has(type)) windowListeners.set(type, new Set())
    windowListeners.get(type).add(fn)
  },
  removeEventListener(type, fn) { windowListeners.get(type)?.delete(fn) },
}
const dispatchVisibility = () => {
  for (const fn of documentListeners.get('visibilitychange') ?? []) fn()
}
const dispatchEscape = () => {
  const event = {
    key: 'Escape',
    keyCode: 27,
    isComposing: false,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true },
    stopPropagation() {},
  }
  for (const fn of documentListeners.get('keydown') ?? []) fn(event)
  if (!event.defaultPrevented) {
    for (const fn of windowListeners.get('keydown') ?? []) fn(event)
  }
}
const markdownCalls = []
const clipboardCalls = []
let clipboardSucceeds = true
const primitives = {
  MarkdownText: ({ text, labels }) => {
    markdownCalls.push({ text, labels })
    return {
      type: 'div',
      props: {
        className: 'md_markdown bt-md',
        'data-markdown-text': text,
        'data-copy-label': labels?.code?.copyLabel ?? '',
      },
      children: [text],
    }
  },
  writeClipboard: (text) => {
    clipboardCalls.push(text)
    return Promise.resolve(clipboardSucceeds)
  },
}
const sandbox = {
  document: documentStub,
  window: windowStub,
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
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : primitives),
})
const { BoardTasksView, fetchBoardTasks, BOARD_TASKS_POLL_MS, BOARD_TASKS_LIMIT, groupTasksByAgent, Dialog, assigneeKey, assigneeBotOf, requestTaskChainFocus, peekTaskChainFocus, resetTaskChainFocusForTests } = module.exports

const expandDialog = (node) => {
  const props = node.props ?? {}
  const style = {}
  if (props.width !== undefined) style.width = props.width
  if (props.height !== undefined) style.height = props.height
  if (props.maxHeight !== undefined) style.maxHeight = props.maxHeight
  const head = props.title !== null && props.title !== undefined
    ? {
        type: 'div',
        props: { className: 'bt-ui-dialog-head' },
        children: [
          { type: 'h2', props: { className: 'bt-ui-dialog-title' }, children: [props.title] },
          props.onClose
            ? {
                type: 'button',
                props: {
                  type: 'button',
                  className: 'bt-icon-btn bt-ui-dialog-close',
                  'aria-label': 'Close',
                  title: 'Close',
                  onClick: props.onClose,
                },
                children: [],
              }
            : null,
        ],
      }
    : null
  return {
    type: 'div',
    props: {
      className: ['bt-ui-dialog', props.size === 'lg' ? 'bt-ui-dialog-lg' : '', props.className].filter(Boolean).join(' '),
      style: Object.keys(style).length > 0 ? style : undefined,
      role: 'dialog',
      'aria-modal': true,
      'aria-label': props.label,
      'data-task-dialog': props.dataAttrs?.['data-task-dialog'],
    },
    children: [head, ...(node.children ?? [])].filter(Boolean),
  }
}
const expandSegmented = (node) => {
  const props = node.props ?? {}
  return {
    type: 'div',
    props: {
      className: ['bt-seg', props.className].filter(Boolean).join(' '),
      role: 'group',
      'aria-label': props.label,
      'data-value': props.value,
    },
    children: Array.isArray(node.children) ? node.children : [],
  }
}
const expandComponent = (node) => {
  if (node.type.name === 'Dialog') return expandDialog(node)
  if (node.type.name === 'Segmented') return expandSegmented(node)
  if (node.type.name === 'Elapsed') return { type: 'span', props: { className: node.props.className }, children: ['· 5s'] }
  if (node.type.name === 'Shimmer') return { type: 'span', props: { className: 'bt-shimmer' }, children: node.children }
  return node.type(node.props)
}
const flatten = (node, out = []) => {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { node.forEach(child => flatten(child, out)); return out }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (typeof node.type === 'function') return flatten(expandComponent(node), out)
  flatten(node.children, out)
  return out
}
const nodes = (tree, match) => {
  if (tree === null || tree === undefined || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap(child => nodes(child, match))
  if (typeof tree.type === 'function') return nodes(expandComponent(tree), match)
  return [...(match(tree) ? [tree] : []), ...(tree.children ?? []).flatMap(child => nodes(child, match))]
}
const rawDialogs = (tree, out = []) => {
  if (tree === null || tree === undefined || typeof tree !== 'object') return out
  if (Array.isArray(tree)) {
    for (const child of tree) rawDialogs(child, out)
    return out
  }
  if (typeof tree.type === 'function') {
    if (tree.type.name === 'Dialog') {
      out.push(tree)
      return out
    }
    return rawDialogs(expandComponent(tree), out)
  }
  for (const child of tree.children ?? []) rawDialogs(child, out)
  return out
}
const dialogOf = tree => byClass(tree, 'bt-ui-dialog')[0]
const dialogBodyOf = tree => byClass(tree, 'bt-tchain-dialog-body')[0]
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
  windowListeners.clear()
  documentStub.hidden = false
  markdownCalls.length = 0
  clipboardCalls.length = 0
  clipboardSucceeds = true
  resetTaskChainFocusForTests()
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

test('BoardTasksView renders nested dependency trees and opens canonical dialogs', async () => {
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
  assert.equal(byClass(view.tree, 'bt-tchain-toggle').length, 0, 'the standalone toggle button is gone')

  const sections = byClass(view.tree, 'bt-tchain-chain')
  assert.deepEqual(sections.map(section => section.props['data-root-id']), ['157', '170'])
  const [mainSection, lonelySection] = sections

  const items = byClass(mainSection, 'bt-tchain-items')[0]
  assert.equal(items.props.id, 'task-chain-items-157')
  assert.equal(items.props.role, 'list')
  assert.equal(items.props.hidden, false)
  assert.equal(items.props['data-parent-id'], '157')
  const nestedItems = byClass(mainSection, 'bt-tchain-items').find(list => list.props.id === 'task-chain-items-159')
  assert.ok(nestedItems, 'grandchildren get their own nested dependency list')
  assert.equal(nestedItems.props.hidden, false)
  assert.equal(nestedItems.props['data-parent-id'], '159')
  assert.deepEqual(items.children.filter(node => hasClass(node, 'bt-tchain-node')).map(node => node.props['data-node-id']), ['159', '160'], 'root 157 has two top-level child nodes')

  const root157 = byClass(mainSection, 'bt-tchain-root-body')[0]
  assert.equal(root157.props['data-task-id'], '157')
  assert.equal(root157.props['data-depth'], 0)
  assert.equal(root157.props['data-parent-id'], undefined)
  assert.equal(root157.props.role, undefined)
  assert.equal(hasClass(root157, 'has-details'), false, 'no details layout class remains on root rows')
  assert.equal(byClass(view.tree, 'bt-tchain-details').length, 0, 'task rows render no Details button')
  assert.equal(byClass(root157, 'bt-tchain-items').length, 0, 'children lists stay outside the row button')
  const root157Hit = byClass(root157, 'bt-tchain-row-hit')[0]
  assert.equal(root157Hit.type, 'button')
  assert.equal(root157Hit.props['aria-expanded'], true)
  assert.equal(root157Hit.props['aria-controls'], 'task-chain-items-157')
  assert.equal(root157Hit.props['aria-haspopup'], undefined)
  const root157Chevron = byClass(root157, 'bt-tchain-chevron')[0]
  assert.ok(root157Chevron)
  assert.equal(root157Chevron.type, 'button')
  assert.equal(root157Chevron.props['aria-expanded'], true)
  assert.equal(root157Chevron.props['aria-controls'], 'task-chain-items-157')
  assert.equal(root157Chevron.props['aria-label'], 'Collapse task list')
  assert.equal(byClass(root157Hit, 'bt-tchain-chevron').length, 0, 'the chevron is not nested inside the row button')
  assert.equal(nodes(root157Hit, node => node.type === 'button' && node !== root157Hit).length, 0, 'the root row has no nested buttons')
  assert.equal(byClass(root157, 'bt-tchain-row-actions').length, 0, 'unmatched roots without acknowledge add no action buttons')
  assert.equal(byClass(root157, 'bt-tchain-toggle').length, 0)
  assert.equal(textOf(byClass(root157, 'bt-tchain-following')[0]), '3 following tasks')
  const node159 = byClass(mainSection, 'bt-tchain-node').find(node => node.props['data-node-id'] === '159')
  const node160 = byClass(mainSection, 'bt-tchain-node').find(node => node.props['data-node-id'] === '160')
  const node161 = byClass(mainSection, 'bt-tchain-node').find(node => node.props['data-node-id'] === '161')
  assert.ok(node159 && node160 && node161)
  assert.equal(node159.props.role, 'listitem')
  assert.ok(byClass(node159, 'bt-tchain-items').includes(nestedItems), '161 nests inside 159, not in a flat list')
  assert.equal(byClass(node160, 'bt-tchain-items').length, 0)
  assert.deepEqual(byClass(nestedItems, 'bt-tchain-row').map(row => row.props['data-task-id']), ['161'])
  const childRows = byClass(mainSection, 'bt-tchain-row').filter(row => row.props['data-depth'] > 0)
  assert.deepEqual(childRows.map(row => [row.props['data-task-id'], row.props['data-depth'], row.props['data-parent-id']]), [
    ['159', 1, '157'],
    ['161', 2, '159'],
    ['160', 1, '157'],
  ])
  for (const child of childRows) {
    const childHit = byClass(child, 'bt-tchain-row-hit')[0]
    assert.equal(childHit.props['aria-haspopup'], 'dialog')
    assert.equal(childHit.props['aria-expanded'], undefined)
    assert.equal(nodes(childHit, node => node.type === 'button' && node !== childHit).length, 0)
  }
  const row159Chevron = byClass(byClass(mainSection, 'bt-tchain-row').find(row => row.props['data-task-id'] === '159'), 'bt-tchain-chevron')[0]
  assert.ok(row159Chevron, 'non-root nodes with children get an independent chevron')
  assert.equal(row159Chevron.props['aria-expanded'], true)
  assert.equal(row159Chevron.props['aria-controls'], 'task-chain-items-159')
  assert.equal(row159Chevron.props['aria-label'], 'Collapse task list')
  assert.equal(byClass(byClass(mainSection, 'bt-tchain-row').find(row => row.props['data-task-id'] === '160'), 'bt-tchain-chevron').length, 0)
  assert.equal(byClass(byClass(mainSection, 'bt-tchain-row').find(row => row.props['data-task-id'] === '161'), 'bt-tchain-chevron').length, 0)

  const lonelyRoot = byClass(lonelySection, 'bt-tchain-root-body')[0]
  assert.equal(lonelyRoot.props['data-task-id'], '170')
  assert.equal(hasClass(lonelyRoot, 'has-details'), false)
  assert.equal(byClass(lonelySection, 'bt-tchain-details').length, 0, 'lonely roots render no Details button')
  assert.equal(byClass(lonelySection, 'bt-tchain-toggle').length, 0, 'a root with no descendants has no toggle')
  assert.equal(byClass(lonelySection, 'bt-tchain-items').length, 0)
  assert.equal(byClass(lonelyRoot, 'bt-tchain-chevron').length, 0)
  const lonelyHit = byClass(lonelyRoot, 'bt-tchain-row-hit')[0]
  assert.equal(lonelyHit.props['aria-haspopup'], 'dialog')
  assert.equal(lonelyHit.props['aria-expanded'], undefined)

  const rows = byClass(view.tree, 'bt-tchain-row')
  assert.deepEqual(rows.map(row => row.props['data-task-id']), ['157', '159', '161', '160', '170'])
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
  assert.equal(row159Hit.props['aria-haspopup'], 'dialog')

  const row161 = rows.find(row => row.props['data-task-id'] === '161')
  const needs = byClass(row161, 'bt-tchain-needs')[0]
  assert.equal(textOf(needs), 'Needs: #159, #160, #999')
  const missingNeed = byClass(row161, 'bt-tchain-need').find(span => textOf(span) === '#999')
  assert.ok(missingNeed)
  assert.ok(hasClass(missingNeed, 'is-missing'))
  assert.match(textOf(row161), /Missing: #999/)
  assert.equal(byClass(view.tree, 'bt-tchain-detail').length, 0, 'no inline detail before opening a dialog')

  // Clicking a child row opens that task's detail dialog.
  row159Hit.props.onClick()
  await settle()
  const rawDialog = rawDialogs(view.tree)[0]
  assert.ok(rawDialog, 'a canonical Dialog renders for the selected task')
  assert.equal(rawDialog.type.name, 'Dialog')
  assert.equal(rawDialog.props.variant, 'modal')
  assert.equal(rawDialog.props.width, 'min(840px, 100%)')
  assert.equal(rawDialog.props.maxHeight, 'min(780px, calc(100% - 16px))')
  assert.equal(rawDialog.props.className, 'bt-tchain-dialog')
  assert.equal(rawDialog.props.focusTrap, true)
  assert.equal(rawDialog.props.portal, true)
  assert.equal(typeof rawDialog.props.onClose, 'function')
  assert.equal(rawDialog.props.title, 'Task #159: Task 159 title')
  assert.equal(rawDialog.props.label, 'Task #159: Task 159 title')
  const dialog = dialogOf(view.tree)
  assert.ok(dialog)
  assert.equal(textOf(byClass(dialog, 'bt-ui-dialog-title')[0]), 'Task #159: Task 159 title')
  assert.equal(byClass(view.tree, 'bt-tchain-detail').length, 1, 'detail exists only inside the dialog')
  const detailText = textOf(dialogBodyOf(view.tree))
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

  // Closing via the Dialog close button unmounts the dialog.
  byClass(dialog, 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  assert.equal(rawDialogs(view.tree).length, 0)
  assert.equal(byClass(view.tree, 'bt-tchain-detail').length, 0)

  // Links inside the dialog switch the dialog to the linked task, including Needs links.
  row159Hit.props.onClick()
  await settle()
  let detailLinks = byClass(dialogBodyOf(view.tree), 'bt-tchain-link')
  assert.deepEqual(detailLinks.map(link => textOf(link)), ['#157', '#161'])
  detailLinks[0].props.onClick({ stopPropagation() {} })
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #157: Task 157 title')
  assert.match(textOf(dialogBodyOf(view.tree)), /Full body for 157/)
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  assert.equal(rawDialogs(view.tree).length, 0)

  // Clicking a root row with children toggles its list instead of opening details.
  const section157 = () => byClass(view.tree, 'bt-tchain-chain').find(item => item.props['data-root-id'] === '157')
  const section170 = () => byClass(view.tree, 'bt-tchain-chain').find(item => item.props['data-root-id'] === '170')
  const root157HitNow = () => byClass(byClass(section157(), 'bt-tchain-root-body')[0], 'bt-tchain-row-hit')[0]
  root157HitNow().props.onClick()
  await settle()
  assert.equal(byClass(section157(), 'bt-tchain-items')[0].props.hidden, true)
  assert.equal(root157HitNow().props['aria-expanded'], false)
  assert.equal(rawDialogs(view.tree).length, 0, 'the root row click does not open a dialog')
  root157HitNow().props.onClick()
  await settle()
  assert.equal(byClass(section157(), 'bt-tchain-items')[0].props.hidden, false)
  assert.equal(root157HitNow().props['aria-expanded'], true)

  // A focus request opens the root task dialog.
  requestTaskChainFocus('157')
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #157: Task 157 title')
  assert.match(textOf(dialogBodyOf(view.tree)), /Full body for 157/)
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  assert.equal(rawDialogs(view.tree).length, 0)
  assert.equal(byClass(view.tree, 'bt-tchain-details').length, 0)

  // A root with no descendants opens its dialog directly from the row click.
  byClass(section170(), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #170: Task 170 title')
  assert.match(textOf(dialogBodyOf(view.tree)), /Full body for 170/)
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  assert.equal(rawDialogs(view.tree).length, 0)
  view.unmount()
})

test('root chains render under status groups in priority order with only claimed expanded by default', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('500', { state: 'blocked' }, {}, { createdAt: '2026-12-24T00:00:07.000Z' }),
      boardRow('501', { state: 'blocked', blocked: { reason: 'Need decision' } }, {}, { createdAt: '2026-12-24T00:00:08.000Z' }),
      boardRow('402', { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:13.000Z' }),
      boardRow('403', { state: 'ready', needs: ['402'] }, {}, { createdAt: '2026-12-24T00:00:14.000Z' }),
      boardRow('400', { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
      boardRow('401', { state: 'ready', needs: ['400'] }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
      boardRow('300', { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
      boardRow('600', { state: 'waiting' }, {}, { createdAt: '2026-12-24T00:00:08.000Z' }),
      boardRow('800', { state: 'failed' }, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
      boardRow('900', { state: 'weird' }, {}, { createdAt: '2026-12-24T00:00:11.000Z' }),
      boardRow('1000', { state: 'canceled' }, {}, { createdAt: '2026-12-24T00:00:12.000Z' }),
      boardRow('700', { state: 'completed' }, {}, { createdAt: '2026-12-24T00:00:09.000Z' }),
      boardRow('701', { state: 'archived' }, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: payload })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  assert.match(textOf(byClass(view.tree, 'bt-tchain-count')[0]), /13 tasks/, 'the top task total counts roots and descendants')
  const groups = byClass(view.tree, 'bt-tchain-group')
  assert.deepEqual(
    groups.map(group => group.props['data-group']),
    ['needs-human', 'claimed', 'ready', 'waiting', 'failed', 'unknown', 'canceled', 'archived'],
  )
  const expectedLabels = [
    'Needs your decision (2)',
    'Claimed & completed (3)',
    'Ready (1)',
    'Waiting (1)',
    'Failed (1)',
    'Other (1)',
    'Canceled (1)',
    'Archived (1)',
  ]
  groups.forEach((group, index) => {
    const key = group.props['data-group']
    const head = byClass(group, 'bt-tchain-group-head')[0]
    assert.ok(head)
    assert.equal(head.type, 'button')
    assert.equal(head.props['aria-expanded'], key === 'claimed')
    assert.equal(head.props['aria-controls'], `task-chain-group-${key}`)
    assert.equal(textOf(byClass(group, 'bt-tchain-group-label')[0]), expectedLabels[index])
    assert.equal(byClass(group, 'bt-tchain-group-chevron').length, 1)
    assert.equal(nodes(head, node => node.type === 'button' && node !== head).length, 0, 'group header has no nested button')
    const body = byClass(group, 'bt-tchain-group-body')[0]
    assert.equal(body.props.id, `task-chain-group-${key}`)
    assert.equal(body.props.hidden, key !== 'claimed')
  })
  const chainIds = groupKey => byClass(byClass(groups.find(group => group.props['data-group'] === groupKey), 'bt-tchain-group-body')[0], 'bt-tchain-chain')
    .map(section => section.props['data-root-id'])
  assert.deepEqual(chainIds('needs-human'), ['501', '500'], 'needs-human group keeps newest-first order')
  assert.deepEqual(chainIds('claimed'), ['402', '700', '400'], 'claimed and completed mix in one bucket ordered by time/id')
  assert.deepEqual(chainIds('ready'), ['300'])
  assert.deepEqual(chainIds('archived'), ['701'])

  const group = key => () => byClass(view.tree, 'bt-tchain-group').find(item => item.props['data-group'] === key)
  const headOf = key => () => byClass(group(key)(), 'bt-tchain-group-head')[0]
  const bodyOf = key => () => byClass(group(key)(), 'bt-tchain-group-body')[0]

  // Clicking a group header toggles only that group.
  headOf('ready')().props.onClick()
  await settle()
  assert.equal(headOf('ready')().props['aria-expanded'], true)
  assert.equal(bodyOf('ready')().props.hidden, false)
  // Claimed is pinned open: clicking its header is a no-op.
  assert.equal(headOf('claimed')().props['aria-expanded'], true)
  assert.equal(bodyOf('claimed')().props.hidden, false)
  headOf('claimed')().props.onClick()
  await settle()
  assert.equal(headOf('claimed')().props['aria-expanded'], true)
  assert.equal(bodyOf('claimed')().props.hidden, false)

  // Inside a group the root-row folding and child fallback dialog interactions still work.
  const section = rootId => byClass(view.tree, 'bt-tchain-chain').find(item => item.props['data-root-id'] === rootId)
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  const root402Hit = () => byClass(byClass(section('402'), 'bt-tchain-root-body')[0], 'bt-tchain-row-hit')[0]
  assert.equal(root402Hit().props['aria-expanded'], true)
  root402Hit().props.onClick()
  await settle()
  assert.equal(root402Hit().props['aria-expanded'], false)
  assert.equal(byClass(section('402'), 'bt-tchain-items')[0].props.hidden, true)
  root402Hit().props.onClick()
  await settle()
  assert.equal(byClass(section('402'), 'bt-tchain-items')[0].props.hidden, false)
  byClass(row('403'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #403: Task 403 title')
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  requestTaskChainFocus('402')
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #402: Task 402 title')
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  assert.equal(byClass(view.tree, 'bt-tchain-details').length, 0)
  view.unmount()
})

test('claimed stays pinned open across polling while other group toggles survive', async () => {
  resetHarness()
  let board = {
    tasks: [
      boardRow('402', { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:13.000Z' }),
      boardRow('403', { state: 'ready', needs: ['402'] }, {}, { createdAt: '2026-12-24T00:00:14.000Z' }),
      boardRow('300', { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: () => board })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  const group = key => () => byClass(view.tree, 'bt-tchain-group').find(item => item.props['data-group'] === key)
  const headOf = key => () => byClass(group(key)(), 'bt-tchain-group-head')[0]
  const bodyOf = key => () => byClass(group(key)(), 'bt-tchain-group-body')[0]
  assert.deepEqual(byClass(view.tree, 'bt-tchain-group').map(item => item.props['data-group']), ['claimed', 'ready'])
  assert.equal(bodyOf('claimed')().props.hidden, false)
  assert.equal(bodyOf('ready')().props.hidden, true, 'non-claimed groups start folded')

  // Manual state: claimed ignores collapse; expand ready.
  headOf('claimed')().props.onClick()
  await settle()
  headOf('ready')().props.onClick()
  await settle()
  assert.equal(headOf('claimed')().props['aria-expanded'], true)
  assert.equal(bodyOf('claimed')().props.hidden, false)
  assert.equal(bodyOf('ready')().props.hidden, false)

  // A poll adds waiting and failed groups: they initialize folded; manual states survive.
  board = {
    tasks: [
      boardRow('402', { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:13.000Z' }),
      boardRow('403', { state: 'ready', needs: ['402'] }, {}, { createdAt: '2026-12-24T00:00:14.000Z' }),
      boardRow('300', { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
      boardRow('600', { state: 'waiting' }, {}, { createdAt: '2026-12-24T00:00:08.000Z' }),
      boardRow('800', { state: 'failed' }, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
    ],
    cursor: null,
  }
  intervals[0].fn()
  await settle()
  assert.deepEqual(byClass(view.tree, 'bt-tchain-group').map(item => item.props['data-group']), ['claimed', 'ready', 'waiting', 'failed'])
  assert.equal(headOf('claimed')().props['aria-expanded'], true)
  assert.equal(bodyOf('claimed')().props.hidden, false, 'claimed stays expanded across polling')
  assert.equal(headOf('ready')().props['aria-expanded'], true)
  assert.equal(bodyOf('ready')().props.hidden, false, 'manual ready expand survives polling')
  assert.equal(headOf('waiting')().props['aria-expanded'], false)
  assert.equal(bodyOf('waiting')().props.hidden, true, 'new non-claimed group starts folded')
  assert.equal(headOf('failed')().props['aria-expanded'], false)
  assert.equal(bodyOf('failed')().props.hidden, true, 'new non-claimed group starts folded')

  // Empty groups are not rendered once their roots disappear.
  board = { tasks: [boardRow('600', { state: 'waiting' }, {}, { createdAt: '2026-12-24T00:00:08.000Z' })], cursor: null }
  intervals[0].fn()
  await settle()
  assert.deepEqual(byClass(view.tree, 'bt-tchain-group').map(item => item.props['data-group']), ['waiting'])

  // A claimed group that disappeared and came back is still expanded.
  board = {
    tasks: [
      boardRow('410', { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:15.000Z' }),
      boardRow('600', { state: 'waiting' }, {}, { createdAt: '2026-12-24T00:00:08.000Z' }),
    ],
    cursor: null,
  }
  intervals[0].fn()
  await settle()
  assert.deepEqual(byClass(view.tree, 'bt-tchain-group').map(item => item.props['data-group']), ['claimed', 'waiting'])
  assert.equal(headOf('claimed')().props['aria-expanded'], true)
  assert.equal(bodyOf('claimed')().props.hidden, false, 'a claimed group that reappears is expanded')
  assert.equal(bodyOf('waiting')().props.hidden, true)
  view.unmount()
})

test('root chains render needs-human first, mix completed with claimed, and keep newest first within a state bucket', async () => {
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
    ['200', '201', '211', '210', '203', '202', '204', '206', '207', '208', '209'],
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
  assert.deepEqual(rowOrder, ['200', '201', '211', '210', '203', '202', '204', '205', '206', '207', '208', '209'])
  view.unmount()
})

test('task rows show the short title and dialogs show the full description without repeating it', async () => {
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

  // Root with descendants: the row toggles the list, a focus request opens the dialog.
  byClass(row('157'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.equal(rawDialogs(view.tree).length, 0)
  assert.equal(byClass(view.tree, 'bt-tchain-details').length, 0)
  requestTaskChainFocus('157')
  await settle()
  const dialog157 = dialogOf(view.tree)
  assert.ok(dialog157)
  assert.equal(textOf(byClass(dialog157, 'bt-ui-dialog-title')[0]), 'Task #157: Short heading')
  const body157 = dialogBodyOf(view.tree)
  assert.equal(textOf(byClass(body157, 'bt-tchain-desc')[0]), 'Full description line\nSecond detail line')
  assert.equal(byClass(body157, 'bt-tchain-text').length, 0, 'the description is rendered by MarkdownText, not a plain paragraph')
  assert.equal(textOf(body157).includes('Short heading'), false, 'the dialog body does not repeat the title')
  byClass(dialog157, 'bt-ui-dialog-close')[0].props.onClick()
  await settle()

  // Old tasks without a title keep the clipped first line as the row title and the full text in dialogs.
  const row159 = row('159')
  assert.equal(textOf(byClass(row159, 'bt-cmap-row-title')[0]), 'Old first line')
  byClass(row159, 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  const dialog159 = dialogOf(view.tree)
  assert.equal(textOf(byClass(dialog159, 'bt-ui-dialog-title')[0]), 'Task #159: Old first line')
  assert.equal(textOf(byClass(dialogBodyOf(view.tree), 'bt-tchain-desc')[0]), 'Old first line\nOld detail line')
  view.unmount()
})

test('root row clicks fold and unfold the whole list and keep the folded state across polling refreshes', async () => {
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
  const rootHit = () => byClass(byClass(section157(), 'bt-tchain-root-body')[0], 'bt-tchain-row-hit')[0]
  const items = () => byClass(section157(), 'bt-tchain-items')[0]
  assert.match(textOf(byClass(section157(), 'bt-tchain-following')[0]), /2 following tasks/)
  assert.equal(byClass(section157(), 'bt-tchain-toggle').length, 0)

  rootHit().props.onClick()
  await settle()
  assert.equal(rootHit().props['aria-expanded'], false)
  assert.equal(rootHit().props['aria-controls'], 'task-chain-items-157')
  assert.equal(items().props.hidden, true)
  assert.equal(byClass(section157(), 'bt-tchain-root-body').length, 1, 'the root row stays visible')
  assert.equal(rawDialogs(view.tree).length, 0, 'the root row click toggles instead of opening details')

  rootHit().props.onClick()
  await settle()
  assert.equal(rootHit().props['aria-expanded'], true)
  assert.equal(items().props.hidden, false)

  // Folding the list while a child dialog is open keeps the dialog and its target intact.
  const row159 = () => byClass(section157(), 'bt-tchain-row').find(row => row.props['data-task-id'] === '159')
  byClass(row159(), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.match(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), /Task #159:/)
  rootHit().props.onClick()
  await settle()
  assert.equal(items().props.hidden, true)
  assert.match(textOf(dialogBodyOf(view.tree)), /Full body for 159/)
  rootHit().props.onClick()
  await settle()
  assert.equal(items().props.hidden, false)
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  assert.equal(rawDialogs(view.tree).length, 0)

  // The poll refresh keeps the folded root folded, and the dialog updates / closes safely with its task.
  rootHit().props.onClick()
  await settle()
  intervals[0].fn()
  await settle()
  assert.equal(fetchCalls.length >= 4, true)
  assert.equal(rootHit().props['aria-expanded'], false)
  assert.equal(items().props.hidden, true)
  view.unmount()
})

test('polling refreshes an open dialog with the latest task and closes it when the task disappears', async () => {
  resetHarness()
  let board = {
    tasks: [
      boardRow('157', { state: 'ready' }),
      boardRow('159', { state: 'completed', needs: ['157'] }),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: () => board })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  byClass(row('159'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #159: Task 159 title')

  board = {
    tasks: [
      boardRow('157', { state: 'ready' }),
      boardRow('159', { state: 'completed', needs: ['157'], title: 'Updated 159' }, {}, { text: 'Updated description' }),
    ],
    cursor: null,
  }
  intervals[0].fn()
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #159: Updated 159')
  assert.match(textOf(dialogBodyOf(view.tree)), /Updated description/)

  board = { tasks: [boardRow('157', { state: 'ready' })], cursor: null }
  intervals[0].fn()
  await settle()
  assert.equal(rawDialogs(view.tree).length, 0, 'a vanished selected task closes the dialog safely')
  assert.equal(byClass(view.tree, 'bt-tchain-detail').length, 0)

  board = {
    tasks: [
      boardRow('157', { state: 'ready' }),
      boardRow('159', { state: 'completed', needs: ['157'] }),
    ],
    cursor: null,
  }
  intervals[0].fn()
  await settle()
  assert.equal(rawDialogs(view.tree).length, 0, 'a reappearing task does not reopen a closed dialog')
  view.unmount()
})

test('locating a task in a folded chain and group expands both, switches the dialog, and scrolls it into view', async () => {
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
  const groupOfRoot = rootId => byClass(view.tree, 'bt-tchain-group')
    .find(group => byClass(group, 'bt-tchain-chain').some(section => section.props['data-root-id'] === rootId))
  const groupState = rootId => ({
    key: groupOfRoot(rootId).props['data-group'],
    head: byClass(groupOfRoot(rootId), 'bt-tchain-group-head')[0],
    body: byClass(groupOfRoot(rootId), 'bt-tchain-group-body')[0],
  })
  const section = rootId => byClass(view.tree, 'bt-tchain-chain').find(item => item.props['data-root-id'] === rootId)
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  const rootHit = rootId => byClass(byClass(section(rootId), 'bt-tchain-root-body')[0], 'bt-tchain-row-hit')[0]
  const itemsOf = rootId => byClass(section(rootId), 'bt-tchain-items')[0]
  assert.deepEqual(
    byClass(view.tree, 'bt-tchain-group').map(group => group.props['data-group']),
    ['ready', 'waiting'],
    'ready root 157 sorts before waiting root 200',
  )
  assert.equal(groupState('157').head.props['aria-expanded'], false)
  assert.equal(groupState('157').body.props.hidden, true)
  assert.equal(groupState('200').head.props['aria-expanded'], false)

  const scrollCalls = []
  row('159').props.ref({ scrollIntoView: options => scrollCalls.push(options) })

  // Expand ready, fold root157's child list, then collapse ready again to test group auto-expand.
  groupState('157').head.props.onClick()
  await settle()
  assert.equal(groupState('157').body.props.hidden, false)
  rootHit('157').props.onClick()
  await settle()
  assert.equal(itemsOf('157').props.hidden, true)
  groupState('157').head.props.onClick()
  await settle()
  assert.equal(groupState('157').body.props.hidden, true)

  // Expand waiting and open 201; its Needs link targets 159 in the folded ready group.
  groupState('200').head.props.onClick()
  await settle()
  assert.equal(groupState('200').body.props.hidden, false)
  byClass(row('201'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  const needLinks = byClass(dialogBodyOf(view.tree), 'bt-tchain-link')
  assert.deepEqual(needLinks.map(link => textOf(link)), ['#200', '#159'])
  needLinks.find(link => textOf(link) === '#159').props.onClick({ stopPropagation() {} })
  await settle()
  assert.equal(groupState('157').key, 'ready')
  assert.equal(groupState('157').head.props['aria-expanded'], true)
  assert.equal(groupState('157').body.props.hidden, false)
  assert.equal(rootHit('157').props['aria-expanded'], true)
  assert.equal(itemsOf('157').props.hidden, false)
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #159: Task 159 title')
  assert.match(textOf(dialogBodyOf(view.tree)), /Full body for 159/)
  assert.deepEqual(JSON.parse(JSON.stringify(scrollCalls)), [{ block: 'nearest' }])

  // Children link from root157's focus dialog targets folded child 159 and expands its root list.
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  requestTaskChainFocus('157')
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #157: Task 157 title')
  rootHit('157').props.onClick()
  await settle()
  assert.equal(itemsOf('157').props.hidden, true)
  const rootLinks = byClass(dialogBodyOf(view.tree), 'bt-tchain-link')
  assert.deepEqual(rootLinks.map(link => textOf(link)), ['#159'])
  rootLinks[0].props.onClick({ stopPropagation() {} })
  await settle()
  assert.equal(rootHit('157').props['aria-expanded'], true)
  assert.equal(itemsOf('157').props.hidden, false)
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #159: Task 159 title')
  assert.match(textOf(dialogBodyOf(view.tree)), /Full body for 159/)
  assert.equal(scrollCalls.length, 2)
  assert.equal(scrollCalls[1].block, 'nearest')
  view.unmount()
})

test('external focus requests wait for data, expand the group and chain, select the task, scroll, and retrigger on the same task', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('300', { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
      boardRow('301', { state: 'waiting', needs: ['300'] }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
      boardRow('157', { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
      boardRow('159', { state: 'completed', needs: ['157'] }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
    ],
    cursor: null,
  }
  const boardPending = Promise.withResolvers()
  const linkedPending = Promise.withResolvers()
  fetchImpl = (url, init) => (isBoardCall(url, init) ? boardPending.promise : linkedPending.promise)
  const view = mount(BoardTasksView, { visible: true })
  const request = requestTaskChainFocus('159')
  assert.equal(peekTaskChainFocus()?.seq, request.seq, 'the focus request stays pending while tasks load')
  linkedPending.resolve(jsonResponse({ ok: true, value: { todos: [] } }))
  boardPending.resolve(jsonResponse(payload))
  await settle()
  const group = key => byClass(view.tree, 'bt-tchain-group').find(item => item.props['data-group'] === key)
  const section = rootId => byClass(view.tree, 'bt-tchain-chain').find(item => item.props['data-root-id'] === rootId)
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  assert.equal(group('ready').props['data-group'], 'ready')
  assert.equal(byClass(group('ready'), 'bt-tchain-group-body')[0].props.hidden, false, 'focus expands the collapsed group')
  assert.equal(byClass(section('157'), 'bt-tchain-items')[0].props.hidden, false, 'focus expands the root chain')
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #159: Task 159 title')
  assert.equal(peekTaskChainFocus(), null, 'an applied focus request is consumed')
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()

  // Collapse the claimed root and the ready chain, register scrollable rows, then focus.
  const scrollCalls = []
  byClass(byClass(section('300'), 'bt-tchain-root-body')[0], 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.equal(byClass(section('300'), 'bt-tchain-items')[0].props.hidden, true)
  row('300').props.ref({ scrollIntoView: options => scrollCalls.push(['300', options]) })
  row('159').props.ref({ scrollIntoView: options => scrollCalls.push(['159', options]) })
  requestTaskChainFocus('300')
  await settle()
  assert.equal(byClass(section('300'), 'bt-tchain-items')[0].props.hidden, false, 'focusing a collapsed root expands its chain')
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #300: Task 300 title')
  assert.deepEqual(scrollCalls.map(([id]) => id), ['300'])
  assert.equal(scrollCalls[0][1].block, 'nearest')
  assert.equal(peekTaskChainFocus(), null)

  // Clicking the same task again retriggers locate/scroll without toggling the chain or dialog closed.
  requestTaskChainFocus('300')
  await settle()
  assert.equal(byClass(section('300'), 'bt-tchain-items')[0].props.hidden, false, 'same-task focus does not toggle the chain')
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #300: Task 300 title')
  assert.deepEqual(scrollCalls.map(([id]) => id), ['300', '300'], 'same-task focus scrolls again')
  assert.equal(byClass(section('300'), 'bt-tchain-items')[0].props.hidden, false)
  view.unmount()

  // A consumed request is not replayed when the panel mounts again later.
  fetchImpl = routeFetch({ board: payload })
  const remounted = mount(BoardTasksView, { visible: true })
  await settle()
  assert.equal(rawDialogs(remounted.tree).length, 0)
  remounted.unmount()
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

  // Folding the root list via its row keeps the decision note visible.
  const rootHit195 = () => byClass(byClass(section('195'), 'bt-tchain-root-body')[0], 'bt-tchain-row-hit')[0]
  rootHit195().props.onClick()
  await settle()
  assert.equal(byClass(section('195'), 'bt-tchain-items')[0].props.hidden, true)
  assert.equal(judgmentOf('195').length, 1)
  assert.equal(textOf(judgmentOf('195')[0]), 'Needs your decision: 等待接口字段确认')
  assert.equal(rootHit195().props['aria-expanded'], false)
  assert.equal(rootHit195().props['aria-controls'], 'task-chain-items-195')
  assert.equal(rawDialogs(view.tree).length, 0, 'folding the list does not open a dialog')
  rootHit195().props.onClick()
  await settle()
  assert.equal(byClass(section('195'), 'bt-tchain-items')[0].props.hidden, false)

  // Opening the root dialog via a focus request keeps the Blocked section and the row note.
  requestTaskChainFocus('195')
  await settle()
  const detail = dialogBodyOf(view.tree)
  assert.ok(detail)
  assert.match(textOf(detail), /Blocked/)
  assert.match(textOf(detail), /等待接口字段确认/)
  assert.equal(judgmentOf('195').length, 1)
  assert.equal(byClass(row('195'), 'bt-tchain-detail').length, 0, 'no inline detail is rendered in the row')
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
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

  requestTaskChainFocus('157')
  await settle()
  const detail = dialogBodyOf(view.tree)
  assert.ok(detail)
  assert.match(textOf(detail), /Linked to-dos/)
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #157: Task 157 title')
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

test('the canonical Dialog closes from its button and Escape with the dialog props used by task details', async () => {
  resetHarness()
  let closed = 0
  const view = mount(Dialog, {
    open: true,
    title: 'Task #159: Task 159 title',
    label: 'Task #159: Task 159 title',
    onClose: () => { closed += 1 },
    variant: 'modal',
    width: 'min(840px, 100%)',
    maxHeight: 'min(780px, calc(100% - 16px))',
    focusTrap: true,
    portal: true,
    className: 'bt-tchain-dialog',
  })
  const dialog = byClass(view.tree, 'bt-ui-dialog')[0]
  assert.ok(dialog)
  assert.equal(dialog.props.style.width, 'min(840px, 100%)')
  assert.equal(dialog.props.style.maxHeight, 'min(780px, calc(100% - 16px))')
  assert.equal(hasClass(dialog, 'bt-tchain-dialog'), true)
  const close = byClass(view.tree, 'bt-ui-dialog-close')[0]
  assert.ok(close)
  close.props.onClick()
  assert.equal(closed, 1)
  dispatchEscape()
  assert.equal(closed, 2)
  view.unmount()
})

test('task dialogs render markdown sections, a status badge, a metadata grid and a copy action', async () => {
  resetHarness()
  const markdown = '# Plan\n\n- **bold** item\n- `inline` item\n\n```js\nconst answer = 42\n```\n\n[link](https://example.com)'
  const blockedReason = '**Blocked** on [review](https://example.com/review)'
  const reason = '> canceled because\n> upstream changed'
  const result = '## Checks\n\n| name | status |\n| --- | --- |\n| unit | ok |\n\n```\nall green\n```'
  const payload = {
    tasks: [
      boardRow('159', { state: 'blocked', title: 'Markdown task', for: 'local:user:konghayao+deploy', blocked: { reason: blockedReason }, reason, result }, { replies: 2 }, { text: markdown, createdAt: '2026-12-24T02:00:00.000Z', author: { name: 'lead' }, channel: 'dsh/DS-Bot', labels: { area: 'ui', priority: 'high' } }),
      boardRow('160', { state: 'ready', needs: ['159'], title: 'Child task' }, {}, { text: 'Child **body**' }),
    ],
    cursor: null,
  }
  const linked = [{ id: 'td1', boardTaskId: '159', scopeId: 'b1', scopeKind: 'bot', scopeName: 'Chief', text: 'Trim cold CSS', done: false, source: 'heuristic', createdAt: 10 }]
  fetchImpl = routeFetch({ board: payload, linked })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  assert.equal(byClass(view.tree, 'bt-tchain-details').length, 0)
  requestTaskChainFocus('159')
  await settle()

  const rawOpenDialog = rawDialogs(view.tree)[0]
  assert.equal(rawOpenDialog.props.width, 'min(840px, 100%)')
  assert.equal(rawOpenDialog.props.maxHeight, 'min(780px, calc(100% - 16px))')
  const dialog = dialogOf(view.tree)
  assert.equal(dialog.props.style.width, 'min(840px, 100%)')
  assert.equal(dialog.props.style.maxHeight, 'min(780px, calc(100% - 16px))')
  assert.equal(textOf(byClass(dialog, 'bt-ui-dialog-title')[0]), 'Task #159: Markdown task')
  const body = dialogBodyOf(view.tree)
  assert.equal(body.props['data-state'], 'blocked')
  const badge = byClass(body, 'bt-tchain-badge')[0]
  assert.ok(badge)
  assert.equal(badge.props['data-state'], 'blocked')
  assert.equal(textOf(badge), 'Blocked')
  assert.equal(byClass(badge, 'bt-tchain-dot').length, 1)
  assert.equal(byClass(body, 'bt-tchain-detail-state').length, 0)

  // Description, blocked reason, reason and result all go through MarkdownText with md labels.
  assert.deepEqual(
    [...new Set(markdownCalls.map(call => call.text))].sort(),
    [markdown, blockedReason, reason, result].sort(),
  )
  for (const call of markdownCalls) {
    assert.deepEqual(JSON.parse(JSON.stringify(call.labels)), { code: { copyLabel: 'Copy', copiedLabel: 'Copied' }, footnotes: 'Footnotes' })
  }
  const desc = byClass(body, 'bt-tchain-desc')[0]
  assert.ok(desc)
  assert.equal(hasClass(desc, 'bt-tchain-md'), true)
  assert.equal(byClass(desc, 'md_markdown')[0].props['data-markdown-text'], markdown)
  assert.equal(textOf(desc), markdown)
  assert.equal(byClass(body, 'bt-tchain-text').length, 0)
  assert.equal(byClass(body, 'bt-tchain-pre').length, 0)

  const sections = byClass(body, 'bt-tchain-section')
  const sectionOf = label => sections.find(item => textOf(byClass(item, 'bt-tchain-section-key')[0]) === label)
  const blockedBlock = byClass(sectionOf('Blocked'), 'bt-tchain-md-block')[0]
  assert.equal(blockedBlock.props['data-tone'], 'warn')
  assert.equal(byClass(blockedBlock, 'md_markdown')[0].props['data-markdown-text'], blockedReason)
  const reasonBlock = byClass(sectionOf('Reason'), 'bt-tchain-md-block')[0]
  assert.equal(byClass(reasonBlock, 'md_markdown')[0].props['data-markdown-text'], reason)
  const resultBlock = byClass(sectionOf('Result'), 'bt-tchain-md-block')[0]
  assert.equal(hasClass(resultBlock, 'bt-tchain-md-bounded'), true)
  assert.equal(byClass(resultBlock, 'md_markdown')[0].props['data-markdown-text'], result)

  const meta = byClass(body, 'bt-tchain-meta-grid')[0]
  assert.ok(meta)
  assert.equal(meta.type, 'dl')
  const fields = byClass(meta, 'bt-tchain-meta-item')
  const metaMap = Object.fromEntries(fields.map(item => [
    textOf(byClass(item, 'bt-tchain-meta-key')[0]),
    textOf(byClass(item, 'bt-tchain-meta-val')[0]),
  ]))
  assert.deepEqual(Object.keys(metaMap), ['Assignee', 'Author', 'Channel', 'Created', 'Replies'])
  assert.equal(metaMap.Assignee, '@deploy')
  assert.equal(metaMap.Author, 'lead')
  assert.equal(metaMap.Channel, 'dsh/DS-Bot')
  assert.equal(metaMap.Replies, '2 replies')
  assert.ok(metaMap.Created.length > 0)

  assert.equal(byClass(sectionOf('Linked to-dos'), 'bt-tchain-todo').length, 1)
  assert.deepEqual(byClass(sectionOf('Children'), 'bt-tchain-link').map(link => textOf(link)), ['#160'])
  assert.deepEqual(byClass(sectionOf('Labels'), 'bt-cmap-tag').map(tag => textOf(tag)), ['area: ui', 'priority: high'])

  // Copy uses writeClipboard, ignores failures and shows a brief Copied state.
  const copyBtn = byClass(body, 'bt-tchain-copy')[0]
  assert.ok(copyBtn)
  assert.equal(copyBtn.type, 'button')
  assert.match(copyBtn.props.className, /\bbt-soft\b/u)
  assert.match(copyBtn.props.className, /\bbt-soft-sm\b/u)
  assert.equal(copyBtn.props['aria-label'], 'Copy task content')
  assert.equal(textOf(copyBtn), 'Copy')
  clipboardSucceeds = false
  copyBtn.props.onClick()
  await settle()
  assert.deepEqual(clipboardCalls, [markdown])
  assert.equal(textOf(byClass(dialogBodyOf(view.tree), 'bt-tchain-copy')[0]), 'Copy')
  assert.equal(byClass(dialogBodyOf(view.tree), 'bt-tchain-copy')[0].props['data-copied'], undefined)
  clipboardSucceeds = true
  byClass(dialogBodyOf(view.tree), 'bt-tchain-copy')[0].props.onClick()
  await settle()
  assert.deepEqual(clipboardCalls, [markdown, markdown])
  const copiedBtn = byClass(dialogBodyOf(view.tree), 'bt-tchain-copy')[0]
  assert.equal(copiedBtn.props['data-copied'], true)
  assert.equal(copiedBtn.props['aria-label'], 'Copied')
  assert.equal(textOf(copiedBtn), 'Copied')

  // Needs/Children links still switch the same dialog, and copy state does not leak to the next task.
  byClass(sectionOf('Children'), 'bt-tchain-link')[0].props.onClick({ stopPropagation() {} })
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #160: Child task')
  assert.equal(byClass(dialogBodyOf(view.tree), 'bt-tchain-copy')[0].props['data-copied'], undefined)
  assert.equal(byClass(dialogBodyOf(view.tree), 'bt-tchain-badge')[0].props['data-state'], 'ready')
  view.unmount()
})

test('task dialogs fall back to the title or task id when the description is empty', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('201', { state: 'claimed', title: 'Title only' }, {}, { text: '', labels: {} }),
      boardRow('202', { state: 'claimed' }, {}, { text: '', title: '', labels: {} }),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: payload })
  const view = mount(BoardTasksView, { visible: true })
  await settle()
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  byClass(row('201'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  let body = dialogBodyOf(view.tree)
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #201: Title only')
  assert.equal(byClass(body, 'md_markdown')[0].props['data-markdown-text'], 'Title only')
  assert.equal(byClass(body, 'bt-tchain-section').length, 0)
  assert.equal(byClass(body, 'bt-tchain-md-block').length, 0)

  byClass(row('202'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  body = dialogBodyOf(view.tree)
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #202: #202')
  assert.equal(byClass(body, 'md_markdown')[0].props['data-markdown-text'], '#202')

  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  assert.equal(rawDialogs(view.tree).length, 0)
  view.unmount()
})

test('nested dependency trees collapse per node, keep multi-parent joins once, and preserve row actions', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('100', { state: 'claimed', title: 'Root', for: 'local:user:konghayao+Chief' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
      boardRow('101', { state: 'claimed', title: 'Branch', needs: ['100'], for: 'local:user:konghayao+Chief' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
      boardRow('102', { state: 'claimed', title: 'Other branch', needs: ['100'] }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
      boardRow('103', { state: 'completed', title: 'Join', needs: ['101', '102'], for: 'local:user:konghayao+deploy' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
      boardRow('104', { state: 'claimed', title: 'Leaf', needs: ['103'], for: 'local:user:konghayao+Chief' }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: payload })
  const timelineCalls = []
  const calls = []
  const actions = {
    openTaskTimeline: (taskId, sessionId) => timelineCalls.push([taskId, sessionId]),
    openAgentChat: (botId, sessionId) => calls.push([botId, sessionId]),
  }
  const roster = { bots: [{ id: 'bot-chief', name: 'Chief' }, { id: 'bot-deploy', name: 'Deploy', handle: 'deploy' }] }
  const view = mount(BoardTasksView, { visible: true, actions, roster, sessionId: 'sess-tree' })
  await settle()
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  const node = id => byClass(view.tree, 'bt-tchain-node').find(item => item.props['data-node-id'] === id)
  const list = id => byClass(view.tree, 'bt-tchain-items').find(item => item.props.id === `task-chain-items-${id}`)
  const rows = byClass(view.tree, 'bt-tchain-row')
  assert.deepEqual(
    rows.map(item => [item.props['data-task-id'], item.props['data-depth'], item.props['data-parent-id']]),
    [['100', 0, undefined], ['101', 1, '100'], ['103', 2, '101'], ['104', 3, '103'], ['102', 1, '100']],
  )
  assert.equal(rows.filter(item => item.props['data-task-id'] === '103').length, 1, 'a join appears once')
  assert.ok(byClass(node('101'), 'bt-tchain-items').includes(list('101')))
  assert.ok(byClass(list('101'), 'bt-tchain-node').some(child => child.props['data-node-id'] === '103'), 'join nests under primary parent 101')
  assert.equal(byClass(node('102'), 'bt-tchain-items').length, 0, 'secondary parent does not duplicate the join')
  assert.equal(textOf(byClass(row('103'), 'bt-tchain-needs')[0]), 'Needs: #101, #102', 'the other parent stays visible in needs')
  assert.deepEqual(byClass(row('103'), 'bt-tchain-need').map(span => textOf(span)), ['#101', '#102'])
  assert.equal(byClass(row('102'), 'bt-tchain-chevron').length, 0)
  assert.ok(byClass(row('103'), 'bt-tchain-ack')[0], 'completed nested rows keep acknowledge')
  assert.equal(row('101').props['data-state'], 'claimed')
  assert.equal(textOf(byClass(row('101'), 'bt-tchain-state')[0]), 'Claimed')
  assert.equal(row('104').props['data-state'], 'claimed')
  assert.equal(textOf(byClass(row('104'), 'bt-tchain-state')[0]), 'Claimed')
  assert.equal(row('103').props['data-state'], 'completed')
  assert.equal(textOf(byClass(row('103'), 'bt-tchain-state')[0]), 'Completed')

  let stopped = 0
  let prevented = 0
  const chevron101 = () => byClass(row('101'), 'bt-tchain-chevron')[0]
  assert.equal(chevron101().props['aria-expanded'], true)
  assert.equal(chevron101().props['aria-controls'], 'task-chain-items-101')
  chevron101().props.onClick({ stopPropagation() { stopped += 1 }, preventDefault() { prevented += 1 } })
  await settle()
  assert.equal(stopped, 1)
  assert.equal(prevented, 1)
  assert.equal(list('101').props.hidden, true)
  assert.equal(list('103').props.hidden, false)
  assert.equal(chevron101().props['aria-expanded'], false)
  assert.deepEqual(calls, [])
  assert.deepEqual(timelineCalls, [])
  assert.equal(rawDialogs(view.tree).length, 0)

  // Poll refresh keeps the per-node collapse state.
  intervals[0].fn()
  await settle()
  assert.equal(list('101').props.hidden, true)

  // Row click opens the root timeline for the clicked task without touching the chevron state.
  byClass(row('101'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.deepEqual(timelineCalls, [['101', 'sess-tree']])
  assert.deepEqual(calls, [])
  assert.equal(list('101').props.hidden, true)
  assert.equal(rawDialogs(view.tree).length, 0)

  chevron101().props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.equal(list('101').props.hidden, false)
  byClass(row('103'), 'bt-tchain-chevron')[0].props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.equal(list('103').props.hidden, true)
  chevron101().props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.equal(list('101').props.hidden, true)
  chevron101().props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.equal(list('101').props.hidden, false)
  assert.equal(list('103').props.hidden, true, 'ancestor toggling keeps the child node collapse state')

  // Locating a deep task expands every collapsed ancestor.
  requestTaskChainFocus('104')
  await settle()
  assert.equal(list('101').props.hidden, false)
  assert.equal(list('103').props.hidden, false)
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #104: Leaf')
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()

  // Child rows open the root timeline for the clicked task; the separate Agent Chat
  // button still opens the matched assignee's chat, and focus requests open the TaskDialog.
  byClass(row('103'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['103', 'sess-tree'])
  assert.equal(rawDialogs(view.tree).length, 0)
  byClass(row('103'), 'bt-tchain-chat')[0].props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.deepEqual(calls.at(-1), ['bot-deploy', 'sess-tree'])
  assert.deepEqual(timelineCalls.at(-1), ['103', 'sess-tree'])
  assert.equal(byClass(view.tree, 'bt-tchain-details').length, 0, 'no Details button renders on any task row')
  requestTaskChainFocus('103')
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #103: Join')
  const completedBadge = byClass(dialogBodyOf(view.tree), 'bt-tchain-badge')[0]
  assert.equal(completedBadge.props['data-state'], 'completed')
  assert.equal(textOf(completedBadge), 'Completed')
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  byClass(row('104'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['104', 'sess-tree'])
  byClass(row('102'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['102', 'sess-tree'])
  assert.equal(rawDialogs(view.tree).length, 0)
  requestTaskChainFocus('102')
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #102: Other branch')
  const claimedBadge = byClass(dialogBodyOf(view.tree), 'bt-tchain-badge')[0]
  assert.equal(claimedBadge.props['data-state'], 'claimed')
  assert.equal(textOf(claimedBadge), 'Claimed')
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  assert.equal(byClass(row('102'), 'bt-tchain-chat').length, 0, 'unmatched rows have no Agent Chat button')
  view.unmount()
})

test('waiting dots use the yellow star token and muted styles stay scoped to row buttons', () => {
  const css = readFileSync(new URL('../src/client/side-app-styles.js', import.meta.url), 'utf8')
  assert.ok(css.includes('.bt-tchain-row[data-state=waiting] .bt-tchain-dot,.bt-tchain-detail[data-state=waiting] .bt-tchain-dot{background:var(--bt-star)}'))
  assert.ok(css.includes('.bt-tchain-row[data-state=ready] .bt-tchain-dot,.bt-tchain-detail[data-state=ready] .bt-tchain-dot{background:var(--bt-accent)}'))
  assert.ok(css.includes('.bt-tchain-row[data-state=claimed] .bt-tchain-dot,.bt-tchain-detail[data-state=claimed] .bt-tchain-dot{background:var(--bt-star)}'), 'claimed dots use yellow')
  assert.ok(css.includes('.bt-tchain-row[data-state=completed] .bt-tchain-dot,.bt-tchain-detail[data-state=completed] .bt-tchain-dot{background:var(--bt-green)}'), 'completed dots stay green')
  assert.ok(css.includes('.bt-tchain-row[data-state=claimed] .bt-tchain-state{color:color-mix(in srgb,var(--bt-star) 58%,var(--bt-ink))}'), 'claimed state text uses yellow')
  assert.ok(css.includes('.bt-tchain-row[data-state=completed] .bt-tchain-state{color:color-mix(in srgb,var(--bt-green) 58%,var(--bt-ink))}'), 'completed state text uses green')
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
  assert.doesNotMatch(judgmentRule[0], /#{1}[0-9a-f]{3,8}/i)
  assert.equal(css.includes('.bt-tchain-details'), false, 'unused Details button styles are gone')
  assert.ok(css.includes('.bt-tchain-chat{'))
  assert.ok(css.includes('.bt-tchain-dialog-body{'))
  assert.ok(css.includes('.bt-tchain-node{'))
  assert.ok(css.includes('.bt-tchain-items>.bt-tchain-node::before{'))
  assert.ok(css.includes('.bt-tchain-chevron{'))
  assert.ok(css.includes('.bt-tchain-row-actions{'))
  assert.ok(css.includes('.bt-tchain-ack{'))
  assert.ok(!css.includes('.bt-tchain-toggle'))
  assert.ok(css.includes('.bt-tchain-group-head{'))
  assert.ok(css.includes('.bt-tchain-group-body[hidden]{display:none}'))
  assert.ok(css.includes('.bt-tchain-group-head[aria-expanded=true] .bt-tchain-group-chevron svg{transform:rotate(90deg)}'))
  assert.ok(css.includes('.bt-tchain-scroll{display:flex;flex-direction:column;min-height:0;overflow-y:auto;padding-top:10px}'))
  assert.match(css, /\.bt-tchain-chains\{[^}]*flex:1 0 auto[^}]*min-height:100%[^}]*box-sizing:border-box\}/)
  assert.ok(css.includes('.bt-tchain-group[data-group=claimed]{flex:1 0 auto}'))
  assert.ok(css.includes('prefers-reduced-motion:reduce){.bt-tchain-row,.bt-tchain-chevron svg,.bt-tchain-group-head,.bt-tchain-group-chevron svg{transition:none}'))
  const boardApp = readFileSync(new URL('../src/client/board-tasks-app.js', import.meta.url), 'utf8')
  assert.doesNotMatch(boardApp, /detailsButtonFor|bt-tchain-details|has-details/, 'no unused Details button code remains')
  // Task detail dialog: markdown sections, badge tones, metadata grid and scoped markdown typography.
  const dialogCss = css.slice(css.indexOf('.bt-tchain-dialog .bt-ui-dialog-head'), css.indexOf('.bt-tchain-todo-flag'))
  assert.ok(dialogCss.length > 0)
  for (const selector of [
    '.bt-tchain-badge{',
    '.bt-tchain-badge[data-state=ready]{',
    '.bt-tchain-badge[data-state=claimed]{',
    '.bt-tchain-badge[data-state=waiting]{',
    '.bt-tchain-badge[data-state=blocked]{',
    '.bt-tchain-badge[data-state=completed]{',
    '.bt-tchain-badge[data-state=failed]{',
    '.bt-tchain-dialog .bt-soft.bt-tchain-copy[data-copied]{color:var(--bt-green)}',
    '.bt-tchain-desc{',
    '.bt-tchain-meta-grid{',
    '.bt-tchain-md-block{',
    '.bt-tchain-md-bounded{',
    '.bt-tchain-dialog .bt-ui-dialog-title{',
    '.bt-tchain-md .md_markdown{',
    '.bt-tchain-md .md_markdown h1{',
    '.bt-tchain-md .md_markdown strong{',
    '.bt-tchain-md .md_markdown a{',
    '.bt-tchain-md .md_markdown blockquote{',
    '.bt-tchain-md .md_markdown .md-code pre{',
    '.bt-tchain-md .md_markdown .md-code-bar{',
    '.bt-tchain-md .md_markdown :is(.md-wrap,.md-copy){',
    '.bt-tchain-md .md_markdown .md-table-wrap{',
    '.bt-tchain-md .md_markdown table{',
    '@media (max-width:600px){.bt-tchain-dialog .bt-ui-dialog-head{padding:12px 14px 0}.bt-tchain-dialog-body{padding:10px 14px 14px}.bt-tchain-meta-grid{grid-template-columns:minmax(0,1fr)}}',
  ]) assert.ok(dialogCss.includes(selector), `dialog CSS missing ${selector}`)
  const scopedMarkdownCount = dialogCss.split('.bt-tchain-md .md_markdown').length - 1
  assert.ok(scopedMarkdownCount > 15)
  assert.equal(dialogCss.replaceAll('.bt-tchain-md .md_markdown', '').includes('.md_markdown'), false, 'every markdown rule is scoped to the task dialog')
  assert.doesNotMatch(dialogCss, /#[0-9a-f]{3,8}|rgba?\(|!important/iu, 'dialog CSS uses scoped theme tokens only')
  assert.ok(dialogCss.includes('.bt-tchain-badge[data-state=ready]{border-color:color-mix(in srgb,var(--bt-accent) 28%,transparent)'))
  assert.ok(dialogCss.includes('.bt-tchain-badge[data-state=claimed]{border-color:color-mix(in srgb,var(--bt-star) 34%,transparent)'))
  assert.ok(dialogCss.includes('.bt-tchain-badge[data-state=completed]{border-color:color-mix(in srgb,var(--bt-green) 30%,transparent)'))
  assert.ok(dialogCss.includes('.bt-tchain-meta-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))'))
})

test('task rows open the root timeline while Agent Chat buttons, chevrons and row actions stay available', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('101', { state: 'claimed', title: 'Root task', for: 'local:user:konghayao+Chief' }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
      boardRow('102', { state: 'completed', title: 'Child task', needs: ['101'], for: 'local:user:konghayao+deploy' }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
      boardRow('103', { state: 'claimed', title: 'Leaf task', for: 'local:user:konghayao+Chief' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
      boardRow('104', { state: 'claimed', title: 'Unmatched root', for: 'local:user:konghayao+Ghost' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
      boardRow('105', { state: 'claimed', title: 'Unmatched child', needs: ['104'], for: 'local:user:konghayao+Nobody' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: payload })
  const timelineCalls = []
  const calls = []
  const actions = {
    openTaskTimeline: (taskId, sessionId) => timelineCalls.push([taskId, sessionId]),
    openAgentChat: (botId, sessionId) => calls.push([botId, sessionId]),
  }
  const roster = {
    bots: [
      { id: 'bot-chief', name: 'Chief' },
      { id: 'bot-deploy', name: 'Deploy', handle: 'deploy' },
      { id: 'bot-other', name: 'Someone', handle: 'lead' },
    ],
  }
  assert.equal(assigneeKey('  @Coder   UI  '), 'coder ui')
  assert.equal(assigneeBotOf('  @CHIEF  ', roster)?.id, 'bot-chief')
  assert.equal(assigneeBotOf('deploy', roster)?.id, 'bot-deploy')
  assert.equal(assigneeBotOf('LEAD', roster)?.id, 'bot-other')
  assert.equal(assigneeBotOf('bot-chief', roster)?.id, 'bot-chief')
  assert.equal(assigneeBotOf('Ghost', roster), null)
  assert.equal(assigneeBotOf('', roster), null)

  const view = mount(BoardTasksView, { visible: true, actions, roster, sessionId: 'subject-1' })
  await settle()
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  const section = id => byClass(view.tree, 'bt-tchain-chain').find(item => item.props['data-root-id'] === id)
  const rowHit = id => byClass(row(id), 'bt-tchain-row-hit')[0]
  const assigneeOf = id => byClass(row(id), 'bt-tchain-assignee')[0]
  assert.equal(byClass(view.tree, 'bt-tchain-details').length, 0, 'no task row renders a Details button')

  // Assignees stay plain text; row clicks open the clicked task's root timeline.
  assert.equal(assigneeOf('101').type, 'span')
  assert.equal(textOf(assigneeOf('101')), '@Chief')
  assert.equal(nodes(row('101'), node => node.type === 'button' && hasClass(node, 'bt-tchain-assignee')).length, 0)

  rowHit('101').props.onClick()
  await settle()
  assert.deepEqual(timelineCalls, [['101', 'subject-1']])
  assert.deepEqual(calls, [])
  assert.equal(rawDialogs(view.tree).length, 0)
  assert.equal(byClass(section('101'), 'bt-tchain-items')[0].props.hidden, false, 'row click does not toggle the tree')
  const chevron101 = byClass(row('101'), 'bt-tchain-chevron')[0]
  assert.ok(chevron101)
  assert.equal(chevron101.type, 'button')
  assert.equal(chevron101.props['aria-expanded'], true)
  assert.equal(chevron101.props['aria-label'], 'Collapse task list')
  chevron101.props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.equal(byClass(section('101'), 'bt-tchain-items')[0].props.hidden, true)
  assert.equal(timelineCalls.length, 1, 'chevron does not open the timeline')
  byClass(row('101'), 'bt-tchain-chevron')[0].props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.equal(byClass(section('101'), 'bt-tchain-items')[0].props.hidden, false)

  // Matched rows keep a separate Agent Chat button (never nested in the row hit button).
  const chat101 = byClass(row('101'), 'bt-tchain-chat')[0]
  assert.ok(chat101, 'matched root keeps an Agent Chat button')
  assert.equal(chat101.type, 'button')
  const hit101 = rowHit('101')
  assert.equal(nodes(hit101, node => node.type === 'button' && node !== hit101).length, 0)
  chat101.props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.deepEqual(calls, [['bot-chief', 'subject-1']])
  assert.deepEqual(timelineCalls, [['101', 'subject-1']])

  // A focus request opens the root task dialog; assignee stays plain text in the dialog.
  requestTaskChainFocus('101')
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #101: Root task')
  const dialogMetaVal = byClass(dialogBodyOf(view.tree), 'bt-tchain-meta-val')[0]
  assert.equal(textOf(dialogMetaVal), '@Chief')
  assert.equal(nodes(dialogMetaVal, node => node.type === 'button').length, 0, 'dialog assignee stays plain text')
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()

  // Matched leaf rows: row click opens the timeline; the chat button opens Agent chat.
  rowHit('103').props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['103', 'subject-1'])
  assert.equal(rawDialogs(view.tree).length, 0)
  const leafChat = byClass(row('103'), 'bt-tchain-chat')[0]
  assert.ok(leafChat)
  assert.equal(byClass(row('103'), 'bt-tchain-details').length, 0, 'leaf rows have no Details button')
  leafChat.props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.deepEqual(calls.at(-1), ['bot-chief', 'subject-1'])

  // Matched completed child: row click opens the root timeline; chat and acknowledge stay separate.
  rowHit('102').props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['102', 'subject-1'])
  const childChat = byClass(row('102'), 'bt-tchain-chat')[0]
  assert.ok(childChat)
  assert.ok(byClass(row('102'), 'bt-tchain-ack')[0], 'completed child keeps Acknowledge')
  assert.equal(byClass(row('102'), 'bt-tchain-details').length, 0, 'completed child has no Details button')
  childChat.props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.deepEqual(calls.at(-1), ['bot-deploy', 'subject-1'])

  // Unmatched root and child still open the root timeline, render no Details button, and have no Agent Chat button.
  assert.equal(assigneeOf('104').type, 'span')
  assert.equal(textOf(assigneeOf('104')), '@Ghost')
  assert.equal(byClass(row('104'), 'bt-tchain-chat').length, 0)
  rowHit('104').props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['104', 'subject-1'])
  assert.equal(rawDialogs(view.tree).length, 0)
  assert.equal(byClass(row('104'), 'bt-tchain-details').length, 0, 'unmatched root has no Details button')

  const child105 = row('105')
  assert.equal(byClass(child105, 'bt-tchain-chat').length, 0)
  assert.equal(byClass(child105, 'bt-tchain-details').length, 0, 'unmatched child has no Details button')
  rowHit('105').props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['105', 'subject-1'])
  assert.equal(rawDialogs(view.tree).length, 0)

  // Every row button contains no nested button.
  for (const id of ['101', '102', '103', '104', '105']) {
    const hit = rowHit(id)
    assert.equal(nodes(hit, node => node.type === 'button' && node !== hit).length, 0, `${id} row button has no nested button`)
  }
  view.unmount()
})

test('completed rows acknowledge through the archive route, disable while pending, show failures, and move to archived on refresh', async () => {
  resetHarness()
  let archived = false
  let archiveMode = 'fail'
  const archivePending = Promise.withResolvers()
  const archiveCalls = []
  const boardRead = () => ({
    tasks: [
      boardRow('201', { state: archived ? 'archived' : 'completed', title: 'Finished task', for: 'local:user:konghayao+Chief' }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
      boardRow('202', { state: 'claimed', title: 'Active task', for: 'local:user:konghayao+Deploy' }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    ],
    cursor: null,
  })
  fetchImpl = async (url, init = {}) => {
    if (String(url).startsWith('api/rs-board.read')) {
      const body = apiBody(init)
      return jsonResponse(boardRead(body))
    }
    if (String(url) === 'api/rs-board.archive') {
      archiveCalls.push({ url: String(url), init, body: JSON.parse(init.body ?? '{}') })
      if (archiveMode === 'pending') return archivePending.promise
      if (archiveMode === 'fail') {
        return jsonResponse({ ok: false, error: 'Only completed tasks can be archived' }, 409)
      }
      archived = true
      return jsonResponse({ ok: true, message: 'Archived' })
    }
    return routeFetch({ board: boardRead() })(url, init)
  }
  const actions = { openAgentChat: () => { throw new Error('acknowledge must not open Agent chat') } }
  const roster = { bots: [{ id: 'bot-chief', name: 'Chief' }, { id: 'bot-deploy', name: 'Deploy' }] }
  const view = mount(BoardTasksView, { visible: true, actions, roster, sessionId: 'subject-1' })
  await settle()
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  const ackButton = () => byClass(row('201'), 'bt-tchain-ack')[0]
  assert.ok(ackButton())
  assert.equal(textOf(ackButton()), 'Acknowledge')
  assert.equal(ackButton().type, 'button')
  assert.equal(byClass(row('202'), 'bt-tchain-ack').length, 0, 'only completed rows offer acknowledge')
  const hit201 = byClass(row('201'), 'bt-tchain-row-hit')[0]
  assert.equal(nodes(hit201, node => node.type === 'button' && node !== hit201).length, 0)

  // Pending: disabled and no duplicate POST; failure restores the button and shows the error.
  archiveMode = 'pending'
  let stopped = 0
  let prevented = 0
  ackButton().props.onClick({ stopPropagation() { stopped += 1 }, preventDefault() { prevented += 1 } })
  await settle()
  assert.equal(stopped, 1)
  assert.equal(prevented, 1)
  assert.equal(archiveCalls.length, 1)
  assert.equal(archiveCalls[0].url, 'api/rs-board.archive')
  assert.deepEqual(archiveCalls[0].body, { id: '201' })
  assert.equal(archiveCalls[0].init.method, 'POST')
  assert.equal(archiveCalls[0].init.credentials, 'same-origin')
  assert.equal(archiveCalls[0].init.cache, 'no-store')
  assert.equal(ackButton().props.disabled, true)
  // A second click while pending must not send another POST.
  archiveMode = 'fail'
  ackButton().props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.equal(archiveCalls.length, 1, 'a pending acknowledge button ignores repeated clicks')
  archivePending.resolve(jsonResponse({ ok: false, error: 'Only completed tasks can be archived' }, 409))
  await settle(10)
  assert.equal(ackButton().props.disabled, false)
  const errorBar = byClass(view.tree, 'bt-tchain-archive-status')[0]
  assert.ok(errorBar)
  assert.equal(errorBar.props.role, 'alert')
  assert.ok(textOf(errorBar).includes('Only completed tasks can be archived'))
  assert.deepEqual(byClass(view.tree, 'bt-tchain-group').map(group => group.props['data-group']), ['claimed'])

  // Retry succeeds: refresh runs, task leaves claimed and appears under Archived.
  archiveMode = 'ok'
  const readsBefore = fetchCalls.filter(([url]) => String(url).startsWith('api/rs-board.read')).length
  ackButton().props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle(20)
  assert.equal(archiveCalls.length, 2)
  assert.equal(fetchCalls.filter(([url]) => String(url).startsWith('api/rs-board.read')).length, readsBefore + 1, 'archive success refreshes the task list')
  assert.equal(byClass(view.tree, 'bt-tchain-archive-status').length, 0)
  const groups = byClass(view.tree, 'bt-tchain-group')
  assert.deepEqual(groups.map(group => group.props['data-group']), ['claimed', 'archived'])
  const claimedGroup = groups.find(group => group.props['data-group'] === 'claimed')
  const archivedGroup = groups.find(group => group.props['data-group'] === 'archived')
  assert.deepEqual(byClass(claimedGroup, 'bt-tchain-chain').map(item => item.props['data-root-id']), ['202'])
  assert.deepEqual(byClass(archivedGroup, 'bt-tchain-chain').map(item => item.props['data-root-id']), ['201'])
  assert.equal(textOf(byClass(archivedGroup, 'bt-tchain-group-label')[0]), 'Archived (1)')
  const archivedRow = byClass(archivedGroup, 'bt-tchain-row')[0]
  assert.equal(archivedRow.props['data-state'], 'archived')
  assert.ok(textOf(archivedRow).includes('Archived'))
  assert.equal(byClass(archivedRow, 'bt-tchain-ack').length, 0)
  view.unmount()
})

test('task dialog offers acknowledge for completed tasks and surfaces archive failures inside the dialog', async () => {
  resetHarness()
  const archivePending = Promise.withResolvers()
  const archiveBodies = []
  fetchImpl = async (url, init = {}) => {
    if (String(url).startsWith('api/rs-board.read')) {
      return jsonResponse({
        tasks: [boardRow('159', { state: 'completed', title: 'Done task', for: 'local:user:konghayao+Chief' })],
        cursor: null,
      })
    }
    if (String(url) === 'api/rs-board.archive') {
      archiveBodies.push(JSON.parse(init.body ?? '{}'))
      return archivePending.promise
    }
    return routeFetch({ board: { tasks: [], cursor: null } })(url, init)
  }
  const actions = { openAgentChat: () => {} }
  const roster = { bots: [{ id: 'bot-chief', name: 'Chief' }] }
  const view = mount(BoardTasksView, { visible: true, actions, roster, sessionId: 'subject-1' })
  await settle()
  const row = byClass(view.tree, 'bt-tchain-row')[0]
  assert.equal(byClass(row, 'bt-tchain-details').length, 0, 'the completed row renders no Details button')
  byClass(row, 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  const dialog = dialogOf(view.tree)
  const dialogAck = byClass(dialog, 'bt-tchain-ack')[0]
  assert.ok(dialogAck)
  assert.equal(textOf(dialogAck), 'Acknowledge')
  dialogAck.props.onClick()
  await settle()
  assert.deepEqual(archiveBodies, [{ id: '159' }])
  assert.equal(byClass(dialogOf(view.tree), 'bt-tchain-ack')[0].props.disabled, true)
  archivePending.resolve(jsonResponse({ ok: false, error: 'Archive refused' }))
  await settle(10)
  assert.equal(byClass(dialogOf(view.tree), 'bt-tchain-ack')[0].props.disabled, false)
  const errors = byClass(dialogBodyOf(view.tree), 'bt-tchain-archive-error')
  assert.equal(errors.length, 1)
  assert.ok(textOf(errors[0]).includes('Archive refused'))
  view.unmount()
})

test('explicit parent hierarchy renders one big-task container with parent-only, canceled and needs children and opens the root timeline', async () => {
  resetHarness()
  const payload = {
    tasks: [
      boardRow('500', { state: 'claimed', title: 'Big task', for: 'local:user:konghayao+Chief' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
      boardRow('501', { state: 'ready', title: 'Parent-only child', parent: '500' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
      boardRow('502', { state: 'claimed', title: 'Grandchild', parent: '501' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
      boardRow('503', { state: 'canceled', title: 'Canceled child', parent: '500' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
      boardRow('504', { state: 'ready', title: 'Needs child', parent: '501', needs: ['500'] }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
      boardRow('600', { state: 'ready', title: 'Standalone root' }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
    ],
    cursor: null,
  }
  fetchImpl = routeFetch({ board: payload })
  const timelineCalls = []
  const chatCalls = []
  const actions = {
    openTaskTimeline: (taskId, sessionId) => timelineCalls.push([taskId, sessionId]),
    openAgentChat: (botId, sessionId) => chatCalls.push([botId, sessionId]),
  }
  const roster = { bots: [{ id: 'bot-chief', name: 'Chief' }] }
  const view = mount(BoardTasksView, { visible: true, actions, roster, sessionId: 'sess-h' })
  await settle()
  const section = id => byClass(view.tree, 'bt-tchain-chain').find(item => item.props['data-root-id'] === id)
  const row = id => byClass(view.tree, 'bt-tchain-row').find(item => item.props['data-task-id'] === id)
  const rootSection = section('500')
  assert.ok(rootSection, 'big task stays one root chain')
  assert.equal(section('503'), undefined, 'canceled child has no separate root section')
  const rootBox = byClass(rootSection, 'bt-tchain-root')[0]
  assert.equal(rootBox.props['data-root-id'], '500')
  assert.equal(rootBox.props['data-root-task'], 'true')
  assert.equal(rootBox.props['data-has-children'], 'true')
  assert.equal(rootBox.props['data-descendants'], '4')
  const rootBody = byClass(rootSection, 'bt-tchain-root-body')[0]
  assert.equal(rootBody.props['data-root-task'], 'true')
  assert.equal(rootBody.props['data-has-children'], 'true')

  assert.equal(byClass(rootBox, 'bt-tchain-row').some(item => item.props['data-task-id'] === '503'), true, 'canceled child renders inside the big-task container')
  assert.deepEqual(
    ['501', '502', '503', '504'].map(id => [id, row(id).props['data-depth'], row(id).props['data-parent-id'], row(id).props['data-parent-task']]),
    [
      ['501', 1, '500', '500'],
      ['502', 2, '501', '501'],
      ['503', 1, '500', '500'],
      ['504', 2, '501', '501'],
    ],
  )
  assert.equal(byClass(row('501'), 'bt-tchain-needs').length, 0, 'parent-only child needs no needs label')
  assert.equal(textOf(byClass(row('504'), 'bt-tchain-needs')[0]), 'Needs: #500', 'needs label remains visible alongside parent hierarchy')
  assert.equal(row('503').props['data-state'], 'canceled')
  assert.equal(textOf(byClass(row('503'), 'bt-tchain-state')[0]), 'Canceled')
  assert.equal(row('503').props['data-tone'], 'muted')
  assert.deepEqual(byClass(view.tree, 'bt-tchain-group').map(group => group.props['data-group']), ['claimed', 'ready'], 'groups follow the big-task root state, not the canceled child')
  const claimedGroup = byClass(view.tree, 'bt-tchain-group').find(group => group.props['data-group'] === 'claimed')
  assert.deepEqual(byClass(claimedGroup, 'bt-tchain-chain').map(item => item.props['data-root-id']), ['500'])

  // Clicking root or any descendant opens the timeline with that clicked task id.
  byClass(row('502'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.deepEqual(timelineCalls, [['502', 'sess-h']])
  byClass(row('503'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['503', 'sess-h'])
  byClass(row('500'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['500', 'sess-h'])

  // Matched Agent Chat button still works separately.
  byClass(row('500'), 'bt-tchain-chat')[0].props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.deepEqual(chatCalls, [['bot-chief', 'sess-h']])
  assert.deepEqual(timelineCalls.at(-1), ['500', 'sess-h'])

  // A focus request opens the TaskDialog; children follow the explicit parent hierarchy, and needs still show.
  assert.equal(byClass(view.tree, 'bt-tchain-details').length, 0, 'big-task rows render no Details button')
  requestTaskChainFocus('500')
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #500: Big task')
  assert.deepEqual(byClass(dialogBodyOf(view.tree), 'bt-tchain-link').map(link => textOf(link)), ['#501', '#503', '#504'])
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  requestTaskChainFocus('504')
  await settle()
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #504: Needs child')
  assert.deepEqual(byClass(dialogBodyOf(view.tree), 'bt-tchain-link').map(link => textOf(link)), ['#500'])
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()
  const css = readFileSync(new URL('../src/client/side-app-styles.js', import.meta.url), 'utf8')
  assert.ok(css.includes('.bt-tchain-root{display:flex;flex-direction:column;min-width:0}'))
  assert.ok(css.includes('.bt-tchain-row[data-state=canceled] > .bt-tchain-row-hit .bt-tchain-state{color:var(--bt-ink-3)}'))
  view.unmount()
})

test('big-task chain containers stay flat and transparent without frames or colour bars', () => {
  const css = readFileSync(new URL('../src/client/side-app-styles.js', import.meta.url), 'utf8')
  const rootRule = /\.bt-tchain-root\{([^}]*)\}/.exec(css)
  assert.ok(rootRule)
  assert.equal(rootRule[1], 'display:flex;flex-direction:column;min-width:0')
  assert.doesNotMatch(css, /\.bt-tchain-root\[data-has-children=true\]\{/, 'no accent frame rule on big-task containers')
  assert.doesNotMatch(css, /\.bt-tchain-root\[data-has-children=true\][^{]*\{[^}]*(?:border|background|box-shadow|border-radius)/, 'no tinted frame, colour bar or inner separator on big-task containers')
  assert.ok(css.includes('.bt-tchain-root-body{position:relative;background:transparent}'))
  assert.ok(css.includes('.bt-tchain-root[data-has-children=true]>.bt-tchain-node-root>.bt-tchain-root-body .bt-tchain-title{font-weight:600}'))
  assert.ok(css.includes('.bt-tchain-root[data-has-children=true]>.bt-tchain-node-root>.bt-tchain-root-body .bt-tchain-id{color:var(--bt-ink)}'))
  assert.ok(css.includes('.bt-tchain-items{display:flex;flex-direction:column;gap:2px;margin-left:14px;padding-left:10px;border-left:.5px solid var(--bt-line);min-width:0}'), 'neutral tree line remains')
  assert.ok(css.includes('.bt-tchain-row[data-state=claimed] .bt-tchain-dot'), 'status dot colours remain')
  assert.ok(css.includes('.bt-tchain-row[data-state=canceled] > .bt-tchain-row-hit .bt-tchain-state{color:var(--bt-ink-3)}'), 'canceled styling remains')
  assert.ok(css.includes('.bt-tchain-agent-progress[data-progress=working]'), 'agent progress pill remains')
})

test('groupTasksByAgent buckets roster Bots, unmatched assignees and unassigned tasks with derived progress', () => {
  const roster = {
    bots: [
      { id: 'bot-chief', name: 'Chief', role: 'CEO', handle: 'chief' },
      { id: 'bot-coder', name: 'Coder UI', role: 'Frontend', handle: 'coder' },
      { id: 'bot-idle', name: 'Idle Bot', role: '' },
      { id: 'bot-blocked', name: 'Blocked Bot', role: 'Ops', blocked: { reason: 'Model' } },
      { id: 'bot-waiting', name: 'Waiting Bot', role: 'QA', waiting: true },
      { id: 'bot-done', name: 'Done Bot', role: 'Review', handle: 'done' },
    ],
  }
  const make = (id, state, assignee = '', createdAt = 0) => ({ id, title: `Task ${id}`, state, assignee, createdAt })
  const groups = groupTasksByAgent([
    make('1', 'completed', 'Chief', 100),
    make('2', 'blocked', 'chief', 200),
    make('3', 'claimed', 'Chief', 300),
    make('4', 'waiting', '  @CODER UI  ', 100),
    make('5', 'ready', 'coder', 200),
    make('6', 'failed', 'chief', 400),
    make('7', 'canceled', 'Ghost', 100),
    make('8', 'archived', 'ghost', 200),
    make('9', 'waiting', '', 100),
    make('10', 'completed', '', 300),
    make('11', 'claimed', 'Chief', 500),
    make('12', 'completed', 'done', 100),
    { id: '', state: 'claimed', assignee: 'Chief' },
    null,
  ], roster)
  assert.deepEqual(Array.from(groups, group => group.key), [
    'bot:bot-chief',
    'bot:bot-coder',
    'bot:bot-idle',
    'bot:bot-blocked',
    'bot:bot-waiting',
    'bot:bot-done',
    'assignee:ghost',
    'unassigned',
  ])
  const byKey = key => groups.find(group => group.key === key)
  assert.deepEqual([byKey('bot:bot-chief').name, byKey('bot:bot-chief').role, byKey('bot:bot-chief').kind], ['Chief', 'CEO', 'bot'])
  assert.deepEqual(Array.from(byKey('bot:bot-chief').tasks, task => task.id), ['11', '3', '2', '6', '1'])
  assert.deepEqual({ ...byKey('bot:bot-chief').progress }, { key: 'working', labelKey: 'Working' })
  assert.equal(byKey('bot:bot-chief').currentTask.id, '11')
  assert.deepEqual(Array.from(byKey('bot:bot-coder').tasks, task => task.id), ['4', '5'])
  assert.equal(byKey('bot:bot-coder').progress.key, 'waiting')
  assert.equal(byKey('bot:bot-coder').currentTask, null)
  assert.equal(byKey('bot:bot-idle').tasks.length, 0)
  assert.equal(byKey('bot:bot-idle').progress.key, 'idle')
  assert.equal(byKey('bot:bot-blocked').progress.key, 'blocked')
  assert.equal(byKey('bot:bot-waiting').progress.key, 'waiting')
  assert.equal(byKey('bot:bot-done').progress.key, 'completed')
  assert.equal(byKey('assignee:ghost').kind, 'assignee')
  assert.equal(byKey('assignee:ghost').name, 'Ghost')
  assert.deepEqual(Array.from(byKey('assignee:ghost').tasks, task => task.id), ['7', '8'])
  assert.equal(byKey('assignee:ghost').progress.key, 'idle')
  assert.equal(byKey('unassigned').kind, 'unassigned')
  assert.deepEqual(Array.from(byKey('unassigned').tasks, task => task.id), ['9', '10'])
  assert.equal(byKey('unassigned').progress.key, 'waiting')
  assert.equal(byKey('unassigned').assignee, '')

  // An active claimed task on a roster-blocked Bot reports working; a byId-only roster still matches.
  const active = groupTasksByAgent([make('20', 'claimed', 'Blocked Bot', 1)], roster).find(group => group.key === 'bot:bot-blocked')
  assert.equal(active.progress.key, 'working')
  const byIdRoster = { byId: { b1: { id: 'b1', name: 'Chief', role: 'CEO' } } }
  const byIdGroups = groupTasksByAgent([make('30', 'claimed', 'Chief', 1)], byIdRoster)
  assert.deepEqual(Array.from(byIdGroups, group => group.key), ['bot:b1'])
  assert.equal(byIdGroups[0].currentTask.id, '30')
  assert.deepEqual(Array.from(groupTasksByAgent([], null)), [])
  const unmatchedOnly = groupTasksByAgent([make('31', 'failed', 'Ghost', 1)], {})
  assert.deepEqual(Array.from(unmatchedOnly, group => [group.key, group.kind, group.progress.key]), [['assignee:ghost', 'assignee', 'failed']])
})

test('agent grouping mode groups tasks by assignee with progress, folding, hierarchy and row actions', async () => {
  resetHarness()
  const rows = [
    boardRow('700', { state: 'claimed', title: 'Big task', for: 'local:user:konghayao+Chief' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    boardRow('701', { state: 'canceled', title: 'Canceled child', parent: '700', for: 'local:user:konghayao+Chief' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    boardRow('702', { state: 'waiting', title: 'Deploy child', parent: '700', for: 'local:user:konghayao+Deploy' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    boardRow('703', { state: 'claimed', title: 'Frontend child', parent: '702', for: 'local:user:konghayao+Coder UI' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
    boardRow('704', { state: 'ready', title: 'Frontend leaf', parent: '703', needs: ['700'], for: 'local:user:konghayao+Coder UI' }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    boardRow('705', { state: 'failed', title: 'Ghost task', for: 'local:user:konghayao+Ghost' }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
    boardRow('706', { state: 'completed', title: 'Helper done', for: 'local:user:konghayao+Helper' }, {}, { createdAt: '2026-12-24T00:00:07.000Z' }),
    boardRow('707', { state: 'ready', title: 'Unassigned ready' }, {}, { createdAt: '2026-12-24T00:00:08.000Z' }),
    boardRow('708', { state: 'completed', title: 'Unassigned done' }, {}, { createdAt: '2026-12-24T00:00:09.000Z' }),
  ]
  let board = { tasks: rows, cursor: null }
  const archiveBodies = []
  const setState = (id, state) => {
    board = {
      ...board,
      tasks: board.tasks.map(row => (row.message.id === id ? { ...row, message: { ...row.message, task: { ...row.message.task, state } } } : row)),
    }
  }
  fetchImpl = async (url, init = {}) => {
    if (isBoardCall(url)) return jsonResponse(board)
    if (String(url) === 'api/rs-board.archive') {
      const body = JSON.parse(init.body ?? '{}')
      archiveBodies.push(body)
      setState(body.id, 'archived')
      return jsonResponse({ ok: true })
    }
    return routeFetch({ board })(url, init)
  }
  const timelineCalls = []
  const chatCalls = []
  const actions = {
    openTaskTimeline: (taskId, sessionId) => timelineCalls.push([taskId, sessionId]),
    openAgentChat: (botId, sessionId) => chatCalls.push([botId, sessionId]),
  }
  const roster = {
    bots: [
      { id: 'bot-chief', name: 'Chief', role: 'CEO' },
      { id: 'bot-coder', name: 'Coder UI', role: 'Frontend' },
      { id: 'bot-deploy', name: 'Deploy', role: 'Release', handle: 'deploy' },
      { id: 'bot-helper', name: 'Helper', role: 'QA' },
      { id: 'bot-idle', name: 'Idle Bot', role: 'Ops' },
    ],
  }
  const view = mount(BoardTasksView, { visible: true, actions, roster, sessionId: 'sess-a' })
  await settle()

  const root = () => byClass(view.tree, 'bt-tchain')[0]
  const seg = () => byClass(view.tree, 'bt-tchain-seg')[0]
  const modeButtons = () => nodes(seg(), node => node.type === 'button')
  assert.ok(seg(), 'mode switch uses the canonical Segmented carrier')
  assert.equal(seg().props.role, 'group')
  assert.equal(seg().props['aria-label'], 'Group tasks by')
  assert.deepEqual(modeButtons().map(button => textOf(button)), ['By status', 'By agent'])
  assert.deepEqual(modeButtons().map(button => button.props['aria-pressed']), [true, false])
  assert.equal(root().props['data-mode'], 'status')
  assert.ok(byClass(view.tree, 'bt-tchain-group').length > 0, 'status groups stay the default view')
  assert.equal(byClass(view.tree, 'bt-tchain-agent-group').length, 0)

  modeButtons()[1].props.onClick()
  await settle()
  assert.equal(root().props['data-mode'], 'agent')
  assert.deepEqual(modeButtons().map(button => button.props['aria-pressed']), [false, true])
  assert.equal(byClass(view.tree, 'bt-tchain-group').length, 0)
  const agentGroups = () => byClass(view.tree, 'bt-tchain-agent-group')
  assert.deepEqual(agentGroups().map(group => group.props['data-agent-group']), [
    'bot:bot-chief',
    'bot:bot-coder',
    'bot:bot-deploy',
    'bot:bot-helper',
    'bot:bot-idle',
    'assignee:ghost',
    'unassigned',
  ])
  assert.deepEqual(agentGroups().map(group => group.props['data-agent-kind']), ['bot', 'bot', 'bot', 'bot', 'bot', 'assignee', 'unassigned'])
  assert.deepEqual(agentGroups().map(group => group.props['data-progress']), ['working', 'working', 'waiting', 'completed', 'idle', 'failed', 'waiting'])
  assert.equal(agentGroups()[0].props['data-bot-id'], 'bot-chief')
  assert.equal(agentGroups()[5].props['data-assignee'], 'Ghost')

  const agentGroup = key => agentGroups().find(group => group.props['data-agent-group'] === key)
  const agentHead = key => byClass(agentGroup(key), 'bt-tchain-agent-head')[0]
  const agentBody = key => byClass(agentGroup(key), 'bt-tchain-agent-body')[0]
  const headPart = (key, className) => textOf(byClass(agentHead(key), className)[0])
  for (const group of agentGroups()) {
    const head = byClass(group, 'bt-tchain-agent-head')[0]
    const body = byClass(group, 'bt-tchain-agent-body')[0]
    assert.equal(head.type, 'button')
    assert.equal(head.props['aria-expanded'], true)
    assert.equal(head.props['aria-controls'], body.props.id)
    assert.equal(body.props.hidden, false)
    assert.equal(body.props.role, 'list')
    assert.equal(nodes(head, node => node.type === 'button' && node !== head).length, 0, 'agent group header has no nested interactive controls')
  }
  assert.equal(headPart('bot:bot-chief', 'bt-tchain-agent-name'), 'Chief')
  assert.equal(headPart('bot:bot-chief', 'bt-tchain-agent-role'), 'CEO')
  assert.equal(headPart('bot:bot-chief', 'bt-tchain-agent-progress'), 'Working')
  assert.equal(headPart('bot:bot-chief', 'bt-tchain-agent-count'), '2 tasks')
  assert.equal(headPart('bot:bot-chief', 'bt-tchain-agent-current'), 'Task #700: Big task')
  assert.equal(headPart('bot:bot-coder', 'bt-tchain-agent-progress'), 'Working')
  assert.equal(headPart('bot:bot-coder', 'bt-tchain-agent-current'), 'Task #703: Frontend child')
  assert.equal(headPart('bot:bot-deploy', 'bt-tchain-agent-progress'), 'Waiting')
  assert.equal(byClass(agentHead('bot:bot-deploy'), 'bt-tchain-agent-current').length, 0)
  assert.equal(headPart('bot:bot-helper', 'bt-tchain-agent-progress'), 'Completed')
  assert.equal(headPart('bot:bot-idle', 'bt-tchain-agent-progress'), 'Idle')
  assert.equal(headPart('bot:bot-idle', 'bt-tchain-agent-count'), '0 tasks')
  assert.equal(byClass(agentHead('bot:bot-idle'), 'bt-tchain-agent-current').length, 0)
  assert.equal(headPart('assignee:ghost', 'bt-tchain-agent-name'), 'Ghost')
  assert.equal(headPart('assignee:ghost', 'bt-tchain-agent-progress'), 'Failed')
  assert.equal(byClass(agentHead('assignee:ghost'), 'bt-tchain-agent-role').length, 0)
  assert.equal(headPart('unassigned', 'bt-tchain-agent-name'), 'Unassigned')
  assert.equal(headPart('unassigned', 'bt-tchain-agent-progress'), 'Waiting')

  // Every task is bucketed once, keeping hierarchy, parent/big-task info, needs and canceled visible.
  const allRowIds = agentGroups().flatMap(group => byClass(group, 'bt-tchain-row').map(row => row.props['data-task-id']))
  assert.deepEqual(allRowIds.sort(), ['700', '701', '702', '703', '704', '705', '706', '707', '708'])
  const rowIn = (groupKey, id) => byClass(agentBody(groupKey), 'bt-tchain-row').find(row => row.props['data-task-id'] === id)
  assert.deepEqual(byClass(agentBody('bot:bot-chief'), 'bt-tchain-row').map(row => row.props['data-task-id']), ['700', '701'])
  assert.equal(rowIn('bot:bot-chief', '700').props['data-state'], 'claimed')
  assert.equal(rowIn('bot:bot-chief', '700').props['data-root-task'], 'true')
  assert.equal(rowIn('bot:bot-chief', '700').props['data-root-id'], '700')
  assert.match(textOf(byClass(rowIn('bot:bot-chief', '700'), 'bt-tchain-following')[0]), /4 following tasks/)
  assert.equal(byClass(rowIn('bot:bot-chief', '701'), 'bt-tchain-bigtask')[0].props['data-big-task'], '700')
  assert.equal(textOf(byClass(rowIn('bot:bot-chief', '701'), 'bt-tchain-bigtask')[0]), 'Big task #700')
  assert.equal(byClass(rowIn('bot:bot-chief', '701'), 'bt-tchain-parenttask').length, 0, 'direct root child shows only the big task')
  assert.equal(rowIn('bot:bot-chief', '701').props['data-state'], 'canceled')
  assert.equal(rowIn('bot:bot-chief', '701').props['data-tone'], 'muted')
  assert.equal(textOf(byClass(rowIn('bot:bot-chief', '701'), 'bt-tchain-state')[0]), 'Canceled')

  assert.deepEqual(byClass(agentBody('bot:bot-coder'), 'bt-tchain-row').map(row => row.props['data-task-id']), ['703', '704'])
  assert.equal(rowIn('bot:bot-coder', '703').props['data-root-id'], '700')
  assert.equal(rowIn('bot:bot-coder', '703').props['data-root-task'], undefined)
  assert.equal(rowIn('bot:bot-coder', '703').props['data-parent-id'], '702')
  assert.equal(rowIn('bot:bot-coder', '703').props['data-depth'], 2)
  assert.equal(textOf(byClass(rowIn('bot:bot-coder', '703'), 'bt-tchain-bigtask')[0]), 'Big task #700')
  assert.equal(textOf(byClass(rowIn('bot:bot-coder', '703'), 'bt-tchain-parenttask')[0]), 'Parent #702')
  assert.equal(textOf(byClass(rowIn('bot:bot-coder', '704'), 'bt-tchain-bigtask')[0]), 'Big task #700')
  assert.equal(textOf(byClass(rowIn('bot:bot-coder', '704'), 'bt-tchain-parenttask')[0]), 'Parent #703')
  assert.equal(textOf(byClass(rowIn('bot:bot-coder', '704'), 'bt-tchain-needs')[0]), 'Needs: #700')
  assert.equal(byClass(rowIn('bot:bot-helper', '706'), 'bt-tchain-bigtask').length, 0, 'standalone completed task has no big-task chip')
  assert.equal(rowIn('bot:bot-helper', '706').props['data-root-task'], 'true')
  assert.equal(byClass(rowIn('assignee:ghost', '705'), 'bt-tchain-bigtask').length, 0, 'standalone task has no big-task chip')
  assert.equal(rowIn('assignee:ghost', '705').props['data-root-task'], 'true')
  assert.equal(byClass(agentBody('bot:bot-helper'), 'bt-tchain-ack').length, 1)
  assert.equal(byClass(rowIn('bot:bot-helper', '706'), 'bt-tchain-chat').length, 1)
  assert.equal(byClass(rowIn('unassigned', '707'), 'bt-tchain-chat').length, 0)
  assert.match(textOf(agentBody('unassigned')), /Unassigned ready/)

  // Each agent folds independently and keeps its state across polling; progress updates live.
  agentHead('bot:bot-coder').props.onClick()
  await settle()
  assert.equal(agentHead('bot:bot-coder').props['aria-expanded'], false)
  assert.equal(agentBody('bot:bot-coder').props.hidden, true)
  assert.equal(agentBody('bot:bot-chief').props.hidden, false)
  setState('702', 'claimed')
  intervals[0].fn()
  await settle()
  assert.equal(agentGroup('bot:bot-deploy').props['data-progress'], 'working')
  assert.equal(headPart('bot:bot-deploy', 'bt-tchain-agent-current'), 'Task #702: Deploy child')
  assert.equal(agentHead('bot:bot-coder').props['aria-expanded'], false)
  assert.equal(agentBody('bot:bot-coder').props.hidden, true, 'agent fold survives polling')
  agentHead('bot:bot-coder').props.onClick()
  await settle()
  assert.equal(agentBody('bot:bot-coder').props.hidden, false)

  // Row clicks open the big-task timeline for the clicked task; Agent Chat and Acknowledge stay separate.
  assert.equal(byClass(view.tree, 'bt-tchain-details').length, 0, 'agent rows render no Details button')
  byClass(rowIn('bot:bot-coder', '703'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.deepEqual(timelineCalls, [['703', 'sess-a']])
  assert.equal(rawDialogs(view.tree).length, 0)
  byClass(rowIn('bot:bot-chief', '700'), 'bt-tchain-chat')[0].props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.deepEqual(chatCalls, [['bot-chief', 'sess-a']])
  assert.equal(byClass(rowIn('assignee:ghost', '705'), 'bt-tchain-chat').length, 0)
  byClass(rowIn('bot:bot-helper', '706'), 'bt-tchain-ack')[0].props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle(20)
  assert.deepEqual(archiveBodies, [{ id: '706' }])
  const helperGroup = agentGroup('bot:bot-helper')
  const archivedRow = byClass(helperGroup, 'bt-tchain-row')[0]
  assert.equal(archivedRow.props['data-state'], 'archived')
  assert.equal(byClass(archivedRow, 'bt-tchain-ack').length, 0)
  assert.equal(helperGroup.props['data-progress'], 'idle')

  // A focus request expands the containing agent group and opens that task.
  agentHead('bot:bot-chief').props.onClick()
  await settle()
  assert.equal(agentBody('bot:bot-chief').props.hidden, true)
  requestTaskChainFocus('701')
  await settle()
  assert.equal(agentHead('bot:bot-chief').props['aria-expanded'], true)
  assert.equal(agentBody('bot:bot-chief').props.hidden, false)
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #701: Canceled child')
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()

  // Switching back restores the status-grouped view.
  modeButtons()[0].props.onClick()
  await settle()
  assert.equal(root().props['data-mode'], 'status')
  assert.ok(byClass(view.tree, 'bt-tchain-group').length > 0)
  assert.equal(byClass(view.tree, 'bt-tchain-agent-group').length, 0)
  view.unmount()
})

test('agent grouping styles use flat carriers and theme tokens for progress and hierarchy chips', () => {
  const css = readFileSync(new URL('../src/client/side-app-styles.js', import.meta.url), 'utf8')
  const start = css.indexOf('.bt-tchain-seg{')
  const end = css.indexOf('.bt-tchain-dialog .bt-ui-dialog-head', start)
  assert.ok(start > 0 && end > start)
  const agentCss = css.slice(start, end)
  assert.ok(agentCss.includes('.bt-tchain-seg{flex:none}'))
  assert.ok(agentCss.includes('.bt-tchain-agent-head{'))
  assert.ok(agentCss.includes('.bt-tchain-agent-head[aria-expanded=true] .bt-tchain-group-chevron svg{transform:rotate(90deg)}'))
  assert.ok(agentCss.includes('.bt-tchain-agent-body[hidden]{display:none}'))
  assert.ok(agentCss.includes('.bt-tchain-bigtask,.bt-tchain-parenttask{'))
  const groupRule = /\.bt-tchain-agent-group\{([^}]*)\}/.exec(agentCss)
  assert.ok(groupRule)
  assert.doesNotMatch(groupRule[1], /border|background|box-shadow|border-radius/, 'agent groups add no card shell')
  const tokenRules = [
    ['.bt-tchain-agent-progress[data-progress=working]', '--bt-star'],
    ['.bt-tchain-agent-progress[data-progress=waiting]', '--bt-accent'],
    ['.bt-tchain-agent-progress[data-progress=blocked]', '--bt-warn'],
    ['.bt-tchain-agent-progress[data-progress=failed]', '--bt-danger'],
    ['.bt-tchain-agent-progress[data-progress=completed]', '--bt-green'],
    ['.bt-tchain-agent-progress[data-progress=idle]', '--bt-ink-3'],
  ]
  for (const [selector, token] of tokenRules) {
    const rule = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`).exec(agentCss)
    assert.ok(rule, `missing ${selector}`)
    assert.ok(rule[1].includes(token), `${selector} uses ${token}`)
  }
  assert.doesNotMatch(agentCss, /#[0-9a-f]{3,8}\b|rgba?\(|!important/iu, 'agent grouping CSS uses --bt-* tokens only')
})

test('claimed task rows show one live status line per claimed task, driven by useWork/useActivity and disappearing when unclaimed', async () => {
  resetHarness()
  const hookOf = state => selector => selector(state)
  const since = Date.now() - 5000
  const roster = {
    bots: [
      { id: 'bot-chief', name: 'Chief', role: 'CEO' },
      { id: 'bot-coder', name: 'Coder UI', role: 'Frontend' },
      { id: 'bot-idle', name: 'Idle Bot', role: 'Ops' },
    ],
  }
  const rows = [
    boardRow('810', { state: 'claimed', title: 'Claimed read', for: 'local:user:k+Chief' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    boardRow('811', { state: 'ready', title: 'Ready task', for: 'local:user:k+Coder UI' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    boardRow('812', { state: 'claimed', title: 'Claimed bash', for: 'local:user:k+Coder UI' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    boardRow('813', { state: 'claimed', title: 'Claimed edit', for: 'local:user:k+Chief' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
    boardRow('814', { state: 'completed', title: 'Done task', for: 'local:user:k+Chief' }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    boardRow('815', { state: 'claimed', title: 'Claimed idle', for: 'local:user:k+Idle Bot' }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
  ]
  let board = { tasks: rows, cursor: null }
  fetchImpl = routeFetch({ board: () => board })
  const timelineCalls = []
  const chatCalls = []
  const actions = {
    openTaskTimeline: (taskId, sessionId) => timelineCalls.push([taskId, sessionId]),
    openAgentChat: (botId, sessionId) => chatCalls.push([botId, sessionId]),
  }
  let work = { bots: { 'bot-chief': { since, tool: 'read', target: 'foo.ts' }, 'bot-coder': { since, tool: 'bash' } } }
  let activity = { 'bot-chief': 'working', 'bot-coder': 'waiting' }
  const view = mount(BoardTasksView, {
    visible: true,
    actions,
    roster,
    sessionId: 'sess-live',
    useWork: hookOf(work),
    useActivity: hookOf(activity),
  })
  await settle()

  const rowOf = id => byClass(view.tree, 'bt-tchain-row').find(row => row.props['data-task-id'] === id)
  const liveIn = id => byClass(rowOf(String(id)), 'bt-tchain-row-live')
  const liveFor = id => liveIn(id)[0]

  // Only claimed tasks get a live row: one line each, even when one Bot owns two of them.
  assert.deepEqual(
    [810, 811, 812, 813, 814, 815].map(id => [id, liveIn(id).length]),
    [[810, 1], [811, 0], [812, 1], [813, 1], [814, 0], [815, 1]],
  )
  assert.equal(byClass(view.tree, 'bt-tchain-row-live').length, 4)
  assert.equal(liveFor('810').props['data-live-state'], 'working')
  assert.equal(liveFor('810').props['data-live-for'], '810')
  assert.equal(liveFor('810').props.role, 'status')
  assert.match(textOf(liveFor('810')), /Opening a file · foo\.ts/)
  assert.ok(byClass(liveFor('810'), 'bt-shimmer').length === 1, 'working phrase shimmers')
  assert.ok(byClass(liveFor('810'), 'bt-tchain-live-time').length === 1, 'working row shows elapsed')
  assert.match(textOf(byClass(liveFor('810'), 'bt-tchain-live-time')[0]), /·/)
  assert.match(textOf(liveFor('813')), /Opening a file · foo\.ts/, 'a second claimed task for the same Bot gets its own line')

  assert.equal(liveFor('812').props['data-live-state'], 'waiting')
  assert.match(textOf(liveFor('812')), /Waiting · Running shell commands/)
  assert.equal(liveFor('815').props['data-live-state'], 'working')
  assert.equal(textOf(liveFor('815')), 'Working')
  assert.ok(byClass(liveFor('815'), 'bt-shimmer').length === 1, 'missing doing falls back to the shimmering Working label')
  assert.equal(byClass(liveFor('815'), 'bt-tchain-live-time').length, 0, 'no elapsed timer without a work timestamp')

  // The live line sits beside, not inside, the clickable row hit so row clicks stay intact.
  const hit810 = byClass(rowOf('810'), 'bt-tchain-row-hit')[0]
  assert.equal(nodes(hit810, node => hasClass(node, 'bt-tchain-row-live')).length, 0)
  hit810.props.onClick()
  await settle()
  assert.deepEqual(timelineCalls, [['810', 'sess-live']])
  byClass(rowOf('810'), 'bt-tchain-chat')[0].props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.deepEqual(chatCalls, [['bot-chief', 'sess-live']])

  // Live updates from the work store re-render immediately (no extra timer).
  const workSince = Date.now() - 9000
  work = { bots: { 'bot-chief': { since: workSince, tool: 'edit', target: 'app.js' }, 'bot-coder': { since, tool: 'bash' } } }
  activity = { 'bot-chief': 'working', 'bot-coder': 'waiting' }
  view.rerender({ visible: true, actions, roster, sessionId: 'sess-live', useWork: hookOf(work), useActivity: hookOf(activity) })
  await settle()
  assert.match(textOf(liveFor('810')), /Writing changes · app\.js/)
  assert.match(textOf(liveFor('813')), /Writing changes · app\.js/)
  assert.match(textOf(liveFor('812')), /Waiting · Running shell commands/)

  // Agent mode uses the same TaskRow live line for its claimed rows only.
  const seg = byClass(view.tree, 'bt-tchain-seg')[0]
  nodes(seg, node => node.type === 'button')[1].props.onClick()
  await settle(20)
  const agentRows = byClass(view.tree, 'bt-tchain-row')
  const agentLiveIds = agentRows.filter(row => byClass(row, 'bt-tchain-row-live').length > 0).map(row => row.props['data-task-id']).sort()
  assert.deepEqual(agentLiveIds, ['810', '812', '813', '815'])
  const agentRow810 = agentRows.find(row => row.props['data-task-id'] === '810')
  assert.match(textOf(byClass(agentRow810, 'bt-tchain-row-live')[0]), /Writing changes · app\.js/)

  // When polling reports the task is no longer claimed, its live line disappears.
  board = {
    tasks: board.tasks.map(row => (['810', '812', '813', '815'].includes(row.message.id)
      ? { ...row, message: { ...row.message, task: { ...row.message.task, state: 'completed' } } }
      : row)),
    cursor: null,
  }
  intervals[0].fn()
  await settle(20)
  assert.equal(byClass(view.tree, 'bt-tchain-row-live').length, 0, 'completed tasks lose their live status')
  view.unmount()
})

test('live task status is wired through BotPanel side apps and stays token-driven and flat', () => {
  const panel = readFileSync(new URL('../src/client/browser-pane.js', import.meta.url), 'utf8')
  assert.match(panel, /customSideApp\.render\(\{ subject: pane\.id, roster, actions: panelActions, visible: !leaving, agentChat: pane\.agentChat, taskTimeline: pane\.taskTimeline, useSessions, useSessionStatus, useActivity, useWork \}\)/)
  assert.match(panel, /render: \(\{ visible, actions, roster, subject, useActivity, useWork \}\) => h\(BoardTasksView, \{ key: 'task-chain', visible, actions, roster, sessionId: subject, useActivity, useWork \}\)/)
  assert.match(panel, /render: \(\{ taskTimeline, roster, actions, visible, subject, useActivity, useWork \}\) => h\(TaskTimelineView, \{/)
  assert.match(panel, /useActivity,\n\s+useWork,\n\s+\}\)/)
  assert.match(panel, /\.bt-timeline-live\{/)
  assert.match(panel, /\.bt-timeline-live-phrase\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)

  const app = readFileSync(new URL('../src/client/board-tasks-app.js', import.meta.url), 'utf8')
  assert.match(app, /import \{ EMPTY_LIVE_ACTIVITY, EMPTY_LIVE_BOTS, isClaimedState, liveElapsedNode, livePhraseNode, liveStatusForAssignee, useNoActivity, useNoWork \} from '\.\/board-live-status\.js'/)
  assert.match(app, /const useReadActivity = useActivity \?\? useNoActivity/)
  assert.match(app, /const useReadWork = useWork \?\? useNoWork/)
  assert.match(app, /const activityMap = useReadActivity\(map => map \?\? EMPTY_LIVE_ACTIVITY\)/)
  assert.match(app, /const workBots = useReadWork\(work => work\?\.bots \?\? EMPTY_LIVE_BOTS\)/)
  assert.match(app, /if \(!isClaimedState\(node\?\.state\)\) return null/)
  assert.match(app, /liveStatusForAssignee\(\{ assignee: node\.assignee, roster, workBots, activityMap \}\)/)
  assert.match(app, /className: 'bt-tchain-row-live'/)

  const css = readFileSync(new URL('../src/client/side-app-styles.js', import.meta.url), 'utf8')
  const liveRule = /\.bt-tchain-row-live\{([^}]*)\}/.exec(css)
  assert.ok(liveRule)
  assert.match(liveRule[1], /grid-column:2\/-1/)
  assert.match(liveRule[1], /min-width:0/)
  assert.doesNotMatch(liveRule[1], /border|background|box-shadow|border-radius/, 'live status adds no card shell or colored frame')
  assert.match(css, /\.bt-tchain-live-phrase\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)
  const liveCss = css.slice(css.indexOf('.bt-tchain-row-live{'), css.indexOf('.bt-tchain-seg{'))
  assert.doesNotMatch(liveCss, /#[0-9a-f]{3,8}\b|rgba?\(|!important/iu, 'live status CSS uses --bt-* tokens only')

  const timelineCss = panel.slice(panel.indexOf('.bt-timeline-live{'), panel.indexOf('.bt-timeline-list{'))
  assert.ok(timelineCss.length > 0)
  assert.match(timelineCss, /\.bt-timeline-live-row\{/)
  assert.doesNotMatch(/\.bt-timeline-live\{([^}]*)\}/.exec(timelineCss)[1], /border|background|box-shadow|border-radius/, 'timeline live area adds no card shell')
  assert.doesNotMatch(timelineCss, /#[0-9a-f]{3,8}\b|rgba?\(|!important/iu, 'timeline live CSS uses --bt-* tokens only')
})
