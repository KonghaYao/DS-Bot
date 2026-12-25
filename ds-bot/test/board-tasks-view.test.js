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
    contents: "export { BoardTasksView, fetchBoardTasks, BOARD_TASKS_POLL_MS, BOARD_TASKS_LIMIT } from './src/client/board-tasks-app.js'\nexport { Dialog } from './src/client/ui/dialog.js'\nexport { assigneeKey, assigneeBotOf } from './src/client/board-assignee.js'\nexport { requestTaskChainFocus, peekTaskChainFocus, consumeTaskChainFocus, subscribeTaskChainFocus, resetTaskChainFocusForTests } from './src/client/task-chain-focus.js'\n",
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
const { BoardTasksView, fetchBoardTasks, BOARD_TASKS_POLL_MS, BOARD_TASKS_LIMIT, Dialog, assigneeKey, assigneeBotOf, requestTaskChainFocus, peekTaskChainFocus, resetTaskChainFocusForTests } = module.exports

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
  if (node.type.name === 'BotMark') {
    const bot = node.props.bot ?? {}
    return {
      type: 'span',
      props: {
        className: 'bt-mark',
        'data-bot': bot.id ?? '',
        'data-size': node.props.size,
        'data-shape': bot.avatar?.image ? 'image' : 'shape',
        'aria-hidden': true,
      },
      children: bot.avatar?.image ? [{ type: 'img', props: { className: 'bt-mark-img', src: bot.avatar.image, alt: '' }, children: [] }] : [],
    }
  }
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

  const mainLists = byClass(mainSection, 'bt-tchain-items')
  assert.equal(mainLists.length, 1, 'each root renders exactly one flat descendant list')
  const items = mainLists[0]
  assert.equal(items.props.id, 'task-chain-items-157')
  assert.equal(items.props.role, 'list')
  assert.equal(items.props.hidden, false)
  assert.equal(items.props['data-parent-id'], '157')
  assert.deepEqual(
    items.children.filter(node => hasClass(node, 'bt-tchain-node')).map(node => node.props['data-node-id']),
    ['159', '161', '160'],
    'all descendants flatten into the root list in pre-order',
  )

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
  assert.equal(byClass(root157, 'bt-tchain-following').length, 0, 'root rows render no following-task badge')
  assert.equal(textOf(root157).includes('following task'), false)
  assert.doesNotMatch(root157Hit.props['aria-label'], /following task/i)
  assert.doesNotMatch(root157Hit.props.title, /following task/i)
  assert.equal(textOf(byClass(root157, 'bt-tchain-assignee')[0]), '@lead', 'root meta keeps the assignee without the following badge')
  const node159 = byClass(mainSection, 'bt-tchain-node').find(node => node.props['data-node-id'] === '159')
  const node160 = byClass(mainSection, 'bt-tchain-node').find(node => node.props['data-node-id'] === '160')
  const node161 = byClass(mainSection, 'bt-tchain-node').find(node => node.props['data-node-id'] === '161')
  assert.ok(node159 && node160 && node161)
  assert.equal(node159.props.role, 'listitem')
  assert.equal(node160.props.role, 'listitem')
  assert.equal(node161.props.role, 'listitem')
  for (const flat of [node159, node160, node161]) {
    assert.equal(byClass(flat, 'bt-tchain-items').length, 0, 'flattened nodes never nest their own list')
    assert.equal(byClass(flat, 'bt-tchain-chevron').length, 0, 'flattened descendants carry no fold chevron')
  }
  assert.equal(node159.props['data-depth'], 1)
  assert.equal(node160.props['data-depth'], 1)
  assert.equal(node161.props['data-depth'], 2)
  assert.equal(node159.props['data-flattened'], undefined)
  assert.equal(node161.props['data-flattened'], 'true')
  const childRows = byClass(mainSection, 'bt-tchain-row').filter(row => row.props['data-depth'] > 0)
  assert.deepEqual(childRows.map(row => [row.props['data-task-id'], row.props['data-depth'], row.props['data-parent-id'], row.props['data-flattened']]), [
    ['159', 1, '157', undefined],
    ['161', 2, '159', 'true'],
    ['160', 1, '157', undefined],
  ])
  for (const child of childRows) {
    const childHit = byClass(child, 'bt-tchain-row-hit')[0]
    assert.equal(childHit.props['aria-haspopup'], 'dialog')
    assert.equal(childHit.props['aria-expanded'], undefined)
    assert.equal(nodes(childHit, node => node.type === 'button' && node !== childHit).length, 0)
    assert.equal(byClass(child, 'bt-tchain-chevron').length, 0, 'only roots get a fold chevron')
  }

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
  const row159Hit = byClass(row159, 'bt-tchain-row-hit')[0]
  const row159Text = textOf(row159)
  assert.match(row159Text, /#159/)
  assert.match(row159Text, /@deploy/)
  assert.match(row159Text, /Needs: #157/)
  assert.doesNotMatch(row159Text, /Completed|2 replies/, 'rows carry no status text or reply badge')
  assert.equal(byClass(row159, 'bt-tchain-state').length, 0)
  assert.equal(byClass(row159, 'bt-tchain-dot').length, 0)
  assert.equal(byClass(row159, 'bt-tchain-replies').length, 0)
  assert.equal(byClass(row159, 'bt-tchain-sub').length, 1, 'assignee keeps the second line')
  assert.equal(byClass(row159, 'bt-cmap-row-title')[0].children.join(''), 'Task 159 title')
  assert.match(row159Hit.props['aria-label'], /^Task 159: Task 159 title · Completed/)
  assert.match(row159Hit.props.title, /Completed/)
  assert.equal(row159Hit.props['aria-haspopup'], 'dialog')

  const row161 = rows.find(row => row.props['data-task-id'] === '161')
  assert.equal(byClass(row161, 'bt-tchain-sub').length, 0, 'no assignee and no live status means no second line')
  assert.equal(byClass(row161, 'bt-tchain-needs').length, 0)
  const row161Hit = byClass(row161, 'bt-tchain-row-hit')[0]
  assert.match(row161Hit.props['aria-label'], /Waiting/)
  assert.match(row161Hit.props['aria-label'], /Needs: #159, #160, #999/)
  assert.match(row161Hit.props['aria-label'], /Missing: #999/)
  assert.match(row161Hit.props.title, /Needs: #159, #160, #999/)
  assert.match(row161Hit.props.title, /Missing: #999/)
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
  assert.match(byClass(row('157'), 'bt-tchain-row-hit')[0].props.title, /^Full description line\nSecond detail line/)
  assert.match(byClass(row('157'), 'bt-tchain-row-hit')[0].props.title, /Ready/)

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
  assert.equal(byClass(section157(), 'bt-tchain-following').length, 0, 'root rows render no following-task badge')
  assert.equal(byClass(section157(), 'bt-tchain-meta').length, 0, 'a root with no assignee or hints renders no meta row')
  assert.doesNotMatch(rootHit().props['aria-label'], /following task/i)
  assert.doesNotMatch(rootHit().props.title, /following task/i)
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
  assert.equal(byClass(row('159'), 'bt-tchain-sub').length, 0, 'no second line without assignee or live status')
  assert.equal(byClass(row('159'), 'bt-tchain-todo-flag').length, 0)
  assert.match(byClass(row('159'), 'bt-tchain-row-hit')[0].props['aria-label'], /1 to-do/)
  assert.match(byClass(row('159'), 'bt-tchain-row-hit')[0].props.title, /1 to-do/)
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

test('all dependency depths flatten into one root list, root folding hides every descendant, and row actions stay intact', async () => {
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
  assert.equal(byClass(view.tree, 'bt-tchain-items').length, 1, 'all depths flatten into one list per root')
  assert.ok(list('100'))
  assert.deepEqual(
    byClass(list('100'), 'bt-tchain-node').map(child => child.props['data-node-id']),
    ['101', '103', '104', '102'],
    'descendants flatten in pre-order regardless of depth',
  )
  assert.ok(byClass(list('100'), 'bt-tchain-node').every(child => child.props.role === 'listitem'))
  for (const id of ['101', '103', '104', '102']) {
    assert.equal(byClass(node(id), 'bt-tchain-items').length, 0, `node ${id} nests no list`)
    assert.equal(byClass(node(id), 'bt-tchain-chevron').length, 0, `node ${id} has no fold chevron`)
    assert.equal(byClass(row(id), 'bt-tchain-chevron').length, 0, `row ${id} has no fold chevron`)
  }
  assert.equal(byClass(node('102'), 'bt-tchain-items').length, 0, 'secondary parent does not duplicate the join')
  assert.equal(node('103').props['data-depth'], 2)
  assert.equal(node('103').props['data-flattened'], 'true')
  assert.equal(node('104').props['data-depth'], 3)
  assert.equal(node('104').props['data-flattened'], 'true')
  assert.equal(node('101').props['data-flattened'], undefined)
  assert.equal(node('102').props['data-flattened'], undefined)
  assert.equal(row('103').props['data-flattened'], 'true')
  assert.equal(row('104').props['data-flattened'], 'true')
  assert.equal(row('101').props['data-flattened'], undefined)
  assert.equal(textOf(byClass(row('103'), 'bt-tchain-needs')[0]), 'Needs: #101, #102', 'the other parent stays visible in needs')
  assert.deepEqual(byClass(row('103'), 'bt-tchain-need').map(span => textOf(span)), ['#101', '#102'])
  assert.equal(byClass(view.tree, 'bt-tchain-chevron').length, 1, 'only the root renders a fold chevron')
  assert.equal(byClass(row('102'), 'bt-tchain-chevron').length, 0)
  assert.equal(byClass(row('103'), 'bt-tchain-ack').length, 0, 'completed subtasks render no acknowledge button')
  assert.equal(byClass(row('103'), 'bt-tchain-row-actions').length, 0, 'completed subtasks leave no actions placeholder')
  assert.equal(byClass(row('103'), 'bt-tchain-sub').length, 1, 'flattened subtask keeps its assignee second line')
  assert.equal(textOf(byClass(row('103'), 'bt-tchain-assignee')[0]), '@deploy')
  assert.equal(row('103').props['data-state'], 'completed')
  assert.equal(byClass(row('103'), 'bt-tchain-id')[0].props['data-state'], 'completed')
  assert.equal(row('101').props['data-state'], 'claimed')
  assert.match(byClass(row('101'), 'bt-tchain-row-hit')[0].props['aria-label'], /Claimed/)
  assert.equal(byClass(row('101'), 'bt-tchain-state').length, 0)
  assert.equal(row('104').props['data-state'], 'claimed')
  assert.match(byClass(row('104'), 'bt-tchain-row-hit')[0].props['aria-label'], /Claimed/)
  assert.equal(row('103').props['data-state'], 'completed')
  assert.match(byClass(row('103'), 'bt-tchain-row-hit')[0].props['aria-label'], /Completed/)
  assert.equal(byClass(row('103'), 'bt-tchain-state').length, 0)

  let stopped = 0
  let prevented = 0
  const chevron100 = () => byClass(row('100'), 'bt-tchain-chevron')[0]
  assert.equal(chevron100().props['aria-expanded'], true)
  assert.equal(chevron100().props['aria-controls'], 'task-chain-items-100')
  chevron100().props.onClick({ stopPropagation() { stopped += 1 }, preventDefault() { prevented += 1 } })
  await settle()
  assert.equal(stopped, 1)
  assert.equal(prevented, 1)
  assert.equal(list('100').props.hidden, true, 'root folding hides every flattened depth')
  assert.equal(chevron100().props['aria-expanded'], false)
  assert.deepEqual(calls, [])
  assert.deepEqual(timelineCalls, [])
  assert.equal(rawDialogs(view.tree).length, 0)

  // Poll refresh keeps the root collapse state.
  intervals[0].fn()
  await settle()
  assert.equal(list('100').props.hidden, true)

  // Row click opens the root timeline for the clicked task without touching the root fold state.
  byClass(row('101'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.deepEqual(timelineCalls, [['101', 'sess-tree']])
  assert.deepEqual(calls, [])
  assert.equal(list('100').props.hidden, true)
  assert.equal(rawDialogs(view.tree).length, 0)

  // Locating a deep task expands the root list and selects its flattened row.
  requestTaskChainFocus('104')
  await settle()
  assert.equal(list('100').props.hidden, false)
  assert.equal(chevron100().props['aria-expanded'], true)
  assert.equal(hasClass(row('104'), 'is-selected'), true, 'deep focus selects the flattened row')
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #104: Leaf')
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()

  // Folding again then locating another deep task re-expands the root and reselects that flat row.
  chevron100().props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.equal(list('100').props.hidden, true)
  requestTaskChainFocus('103')
  await settle()
  assert.equal(list('100').props.hidden, false)
  assert.equal(hasClass(row('103'), 'is-selected'), true, 'second deep focus reselects its flattened row')
  assert.equal(textOf(byClass(dialogOf(view.tree), 'bt-ui-dialog-title')[0]), 'Task #103: Join')
  byClass(dialogOf(view.tree), 'bt-ui-dialog-close')[0].props.onClick()
  await settle()

  // Child rows open the root timeline for the clicked task; task rows carry no
  // Agent chat button, and focus requests open the TaskDialog.
  byClass(row('103'), 'bt-tchain-row-hit')[0].props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['103', 'sess-tree'])
  assert.equal(rawDialogs(view.tree).length, 0)
  assert.equal(byClass(view.tree, 'bt-tchain-chat').length, 0, 'task rows carry no Agent chat button')
  assert.deepEqual(calls, [], 'row clicks never open Agent chat')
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

test('task ids use plain state-colored text without badge chrome and muted styles stay scoped to row buttons', () => {
  const css = readFileSync(new URL('../src/client/side-app-styles.js', import.meta.url), 'utf8')
  assert.ok(css.includes('.bt-tchain-row[data-state=claimed] .bt-tchain-id{color:color-mix(in srgb,var(--bt-star) 58%,var(--bt-ink))}'), 'claimed task ids use yellow text only')
  assert.ok(css.includes('.bt-tchain-row[data-state=completed] .bt-tchain-id{color:color-mix(in srgb,var(--bt-green) 58%,var(--bt-ink))}'), 'completed task ids use green text only')
  assert.ok(css.includes('.bt-tchain-row[data-state=canceled] .bt-tchain-id{color:var(--bt-ink-3)}'), 'canceled task ids use gray text only')
  assert.equal(css.includes('.bt-tchain-row[data-state=canceled]>.bt-tchain-row-hit .bt-tchain-id'), false, 'canceled id selector follows the id out of the row hit')
  const idRule = /(?:^|\n)\.bt-tchain-id\{([^}]*)\}/.exec(css)
  assert.ok(idRule)
  assert.match(idRule[1], /flex:none/)
  assert.match(idRule[1], /display:inline-flex/)
  assert.match(idRule[1], /color:var\(--bt-tag-ink\)/)
  assert.match(idRule[1], /font-family:var\(--bt-mono\)/)
  assert.match(idRule[1], /font-size:10\.5px/)
  assert.match(idRule[1], /line-height:16px/)
  assert.match(idRule[1], /font-variant-numeric:tabular-nums/)
  assert.match(idRule[1], /white-space:nowrap/)
  assert.doesNotMatch(idRule[1], /(?:^|;)(?:background|height|padding|border-radius|border)(?:-|:)/, 'task ids carry no badge background, height, padding, radius or border')
  assert.equal(css.includes('.bt-tchain-state'), false, 'row status dots and text are gone')
  assert.equal(css.includes('.bt-tchain-replies'), false, 'reply badges are gone')
  assert.equal(/\.bt-tchain-row\[data-state=[^\]]+\] \.bt-tchain-dot/.test(css), false, 'rows render no status dots')
  assert.ok(css.includes('.bt-tchain-detail[data-state=completed] .bt-tchain-dot{background:var(--bt-green)}'), 'dialog status dots remain')
  assert.ok(css.includes('.bt-tchain-row[data-tone=muted] > .bt-tchain-row-hit .bt-tchain-title{color:var(--bt-ink-2)}'))
  assert.ok(css.includes('.bt-tchain-row[data-tone=muted] > .bt-tchain-row-hit .bt-tchain-assignee{color:var(--bt-ink-2)}'))
  assert.ok(css.includes('.bt-tchain-row[data-tone=muted] > .bt-tchain-row-hit .bt-tchain-need.is-missing{color:var(--bt-warn)}'))
  const mutedRules = [...css.matchAll(/\.bt-tchain-row\[data-tone=muted\][^{]*\{/g)].map(match => match[0])
  assert.ok(mutedRules.length >= 5)
  for (const rule of mutedRules) assert.match(rule, /> \.bt-tchain-row-hit/)
  const judgmentRule = /\.bt-tchain-judgment\{[^}]*\}/.exec(css)
  assert.ok(judgmentRule)
  assert.match(judgmentRule[0], /var\(--bt-warn\)/)
  assert.match(judgmentRule[0], /border-radius:6px/)
  assert.doesNotMatch(judgmentRule[0], /#{1}[0-9a-f]{3,8}/i)
  assert.equal(css.includes('.bt-tchain-details'), false, 'unused Details button styles are gone')
  assert.equal(css.includes('.bt-tchain-chat'), false, 'Agent chat button styles are gone')
  assert.equal(css.includes('.bt-tchain-following'), false, 'the following-task badge style is gone')
  assert.ok(css.includes('.bt-tchain-dialog-body{'))
  assert.ok(css.includes('.bt-tchain-node{'))
  assert.ok(css.includes('.bt-tchain-items>.bt-tchain-node::before{'))
  assert.equal((css.match(/\.bt-tchain-items\{/g) ?? []).length, 1, 'one indentation and tree-line layer remains')
  const chainCss = css.slice(css.indexOf('.bt-tchain-root{'), css.indexOf('.bt-tchain-judgment{'))
  assert.doesNotMatch(chainCss, /\.bt-tchain-items[^{]*\.bt-tchain-items/, 'no nested items indentation rule')
  assert.doesNotMatch(chainCss, /data-flattened|data-depth/, 'no depth-based indentation or tree-line rules')
  assert.ok(css.includes('.bt-tchain-chevron{'))
  assert.ok(css.includes('.bt-tchain-row-actions{'))
  const trailRule = /\.bt-tchain-row-trail\{([^}]*)\}/.exec(css)
  assert.ok(trailRule)
  assert.match(trailRule[1], /grid-column:3/)
  assert.match(trailRule[1], /grid-row:1/)
  assert.match(trailRule[1], /display:flex/)
  assert.match(trailRule[1], /align-items:center/)
  assert.match(trailRule[1], /justify-content:flex-end/)
  assert.match(trailRule[1], /min-width:0/)
  assert.ok(css.includes('.bt-tchain-row[data-root-task=true]>.bt-tchain-row-trail{padding-top:6px}'))
  assert.ok(css.includes('.bt-tchain-row-actions{display:flex;align-items:center;gap:4px;min-width:0}'))
  assert.ok(css.includes('.bt-tchain-row-actions .bt-tchain-ack{box-sizing:border-box;width:22px;height:22px;padding:0;border-radius:6px;flex:none}'))
  assert.ok(css.includes('.bt-tchain-ack:disabled{opacity:.5;cursor:default}'))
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
  assert.match(boardApp, /const flattenDescendants = \(treeNode, out = \[\]\) => \{/)
  assert.match(boardApp, /descendants\.map\(renderSubtaskBranch\)/)
  assert.equal((boardApp.match(/className: 'bt-tchain-items'/g) ?? []).length, 1, 'only the root renders a descendant list')
  assert.doesNotMatch(boardApp, /renderTreeBranch\(child|chainTree\.parentOf/, 'tree branches never recurse into nested lists and locate does not chase deep ancestors')
  assert.doesNotMatch(boardApp, /followingLabel|bt-tchain-following|1 following task|\{count\} following tasks/, 'no following-task badge logic remains')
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
  assert.equal(hasClass(assigneeOf('101').children[0], 'bt-name-ava'), true, 'root avatar sits before the name')
  assert.equal(assigneeOf('101').children[1], '@Chief', 'root assignee name renders after the avatar')
  assert.equal(nodes(row('101'), node => node.type === 'button' && hasClass(node, 'bt-tchain-assignee')).length, 0)
  const rootAvatar = byClass(assigneeOf('101'), 'bt-name-ava')[0]
  assert.ok(rootAvatar, 'root meta assignee carries an inline Bot avatar')
  assert.equal(rootAvatar.type, 'span')
  assert.equal(rootAvatar.props['aria-hidden'], true)
  assert.equal(rootAvatar.props.title, 'Chief')
  assert.equal(byClass(assigneeOf('101'), 'bt-mark')[0].props['data-bot'], 'bot-chief')
  assert.equal(byClass(assigneeOf('101'), 'bt-mark')[0].props['data-size'], 15)
  const ghostAssignee = assigneeOf('104')
  assert.ok(ghostAssignee, 'unmatched root assignee keeps its text')
  assert.equal(ghostAssignee.children.length, 1, 'unmatched root assignee renders no avatar element')
  assert.equal(ghostAssignee.children[0], '@Ghost')
  assert.equal(textOf(ghostAssignee), '@Ghost')
  assert.equal(byClass(ghostAssignee, 'bt-name-ava').length, 0, 'unmatched root assignee renders no avatar')
  const nobodyAssignee = assigneeOf('105')
  assert.ok(nobodyAssignee, 'unmatched subtask assignee keeps its text')
  assert.equal(nobodyAssignee.children.length, 1, 'unmatched subtask assignee renders no avatar element')
  assert.equal(nobodyAssignee.children[0], '@Nobody')
  assert.equal(textOf(nobodyAssignee), '@Nobody')
  assert.equal(byClass(nobodyAssignee, 'bt-name-ava').length, 0, 'unmatched subtask assignee renders no avatar')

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

  // Task rows never render an Agent Chat button; the row hit has no nested buttons.
  assert.equal(byClass(view.tree, 'bt-tchain-chat').length, 0, 'matched roots show no Agent Chat button')
  const hit101 = rowHit('101')
  assert.equal(nodes(hit101, node => node.type === 'button' && node !== hit101).length, 0)
  assert.deepEqual(calls, [])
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

  // Leaf rows: row click opens the timeline and no row renders Agent chat.
  rowHit('103').props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['103', 'subject-1'])
  assert.equal(rawDialogs(view.tree).length, 0)
  assert.equal(byClass(row('103'), 'bt-tchain-chat').length, 0, 'leaf rows have no Agent Chat button')
  assert.equal(byClass(row('103'), 'bt-tchain-details').length, 0, 'leaf rows have no Details button')

  // Completed child: row click opens the root timeline and no acknowledge button renders.
  rowHit('102').props.onClick()
  await settle()
  assert.deepEqual(timelineCalls.at(-1), ['102', 'subject-1'])
  assert.equal(byClass(row('102'), 'bt-tchain-chat').length, 0)
  assert.equal(byClass(row('102'), 'bt-tchain-ack').length, 0, 'completed child renders no Acknowledge button')
  assert.equal(byClass(row('102'), 'bt-tchain-row-actions').length, 0, 'completed child leaves no actions placeholder')
  assert.equal(byClass(row('102'), 'bt-tchain-details').length, 0, 'completed child has no Details button')

  // Unmatched root and child still open the root timeline and render no Details/Agent Chat buttons.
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
  assert.deepEqual(calls, [])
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
      boardRow('203', { state: 'completed', title: 'Finished child', parent: '201', for: 'local:user:konghayao+Chief' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
      boardRow('204', { state: 'completed', title: 'Finished grandchild', parent: '203' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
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
  assert.equal(textOf(ackButton()), '', 'row acknowledge button has no visible text')
  assert.equal(ackButton().props['aria-label'], 'Acknowledge')
  assert.equal(ackButton().props.title, 'Acknowledge')
  assert.equal(ackButton().type, 'button')
  assert.equal(hasClass(ackButton(), 'bt-icon-btn'), true, 'row acknowledge uses the compact icon button')
  assert.equal(hasClass(ackButton(), 'bt-soft'), false)
  assert.equal(nodes(ackButton(), node => node.type === 'svg').length, 1, 'row acknowledge shows an aria-hidden icon only')
  assert.equal(nodes(ackButton(), node => node.type === 'svg')[0].props['aria-hidden'], true)
  assert.equal(byClass(row('202'), 'bt-tchain-ack').length, 0, 'claimed roots offer no acknowledge')
  assert.equal(byClass(row('203'), 'bt-tchain-ack').length, 0, 'completed subtask renders no acknowledge button')
  assert.equal(byClass(row('203'), 'bt-tchain-row-actions').length, 0, 'completed subtask leaves no actions placeholder')
  assert.equal(byClass(row('204'), 'bt-tchain-ack').length, 0, 'completed deep subtask renders no acknowledge button')
  assert.equal(byClass(row('204'), 'bt-tchain-row-actions').length, 0, 'completed deep subtask leaves no actions placeholder')
  assert.equal(byClass(view.tree, 'bt-tchain-row-actions').length, 1, 'only the completed root row carries row actions')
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
  const archivedHit = byClass(archivedRow, 'bt-tchain-row-hit')[0]
  assert.match(archivedHit.props['aria-label'], /Archived/)
  assert.match(archivedHit.props.title, /Archived/)
  assert.equal(byClass(archivedRow, 'bt-tchain-state').length, 0)
  assert.equal(byClass(archivedRow, 'bt-tchain-ack').length, 0)
  assert.equal(byClass(view.tree, 'bt-tchain-ack').length, 0, 'archived root and completed subtasks render no acknowledge')
  assert.equal(byClass(view.tree, 'bt-tchain-row-actions').length, 0)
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
  assert.equal(byClass(rootSection, 'bt-tchain-items').length, 1, 'the big task renders one flat descendant list')
  assert.deepEqual(
    byClass(byClass(rootSection, 'bt-tchain-items')[0], 'bt-tchain-node').map(item => item.props['data-node-id']),
    ['501', '502', '504', '503'],
    'grandchildren flatten beside their parent in pre-order',
  )
  for (const id of ['501', '502', '504', '503']) {
    assert.equal(byClass(row(id), 'bt-tchain-chevron').length, 0, `flattened child ${id} has no fold chevron`)
  }
  assert.ok(byClass(row('500'), 'bt-tchain-chevron')[0], 'only the big-task root keeps a fold chevron')
  assert.equal(row('502').props['data-flattened'], 'true')
  assert.equal(row('504').props['data-flattened'], 'true')
  assert.equal(row('501').props['data-flattened'], undefined)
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
  assert.equal(byClass(row('504'), 'bt-tchain-sub').length, 0, 'no assignee/live means no second line')
  const hit504 = byClass(row('504'), 'bt-tchain-row-hit')[0]
  assert.match(hit504.props['aria-label'], /Needs: #500/)
  assert.match(hit504.props.title, /Needs: #500/)
  assert.equal(row('503').props['data-state'], 'canceled')
  assert.match(byClass(row('503'), 'bt-tchain-row-hit')[0].props['aria-label'], /Canceled/)
  assert.equal(byClass(row('503'), 'bt-tchain-state').length, 0)
  assert.equal(byClass(row('503'), 'bt-tchain-dot').length, 0)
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

  // Task rows carry no Agent Chat button; row clicks remain the timeline entry.
  assert.equal(byClass(view.tree, 'bt-tchain-chat').length, 0)
  assert.deepEqual(chatCalls, [])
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
  assert.ok(css.includes('.bt-tchain-row[data-state=canceled] > .bt-tchain-row-hit .bt-tchain-title{color:var(--bt-ink-2)}'))
  view.unmount()
})

test('big-task chain containers stay flat and transparent without frames or colour bars', () => {
  const css = readFileSync(new URL('../src/client/side-app-styles.js', import.meta.url), 'utf8')
  const chainRule = /\.bt-tchain-chain\{([^}]*)\}/.exec(css)
  assert.ok(chainRule)
  assert.match(chainRule[1], /\.5px solid color-mix\(in srgb,var\(--bt-ink\) 20%,transparent\)/, 'every big task has a deeper neutral hairline divider above it')
  assert.doesNotMatch(chainRule[1], /var\(--bt-line\)/, 'the divider no longer uses the faint base line token')
  assert.match(chainRule[1], /padding-top:10px/, 'the divider clears the big-task row')
  assert.doesNotMatch(chainRule[1], /border-(?!top)|background|border-radius|box-shadow/, 'the divider stays a hairline without card chrome')
  assert.doesNotMatch(chainRule[1], /var\(--bt-(?:accent|warn|danger|green|star)\)/, 'the divider is neutral, not accent/colored')
  assert.doesNotMatch(chainRule[1], /margin-left|margin-right|padding-left|padding-right/, 'the divider spans the scroll content width, not the tree indent')
  const rootRule = /\.bt-tchain-root\{([^}]*)\}/.exec(css)
  assert.ok(rootRule)
  assert.equal(rootRule[1], 'display:flex;flex-direction:column;min-width:0')
  assert.doesNotMatch(css, /\.bt-tchain-root\[data-has-children=true\]\{/, 'no accent frame rule on big-task containers')
  assert.doesNotMatch(css, /\.bt-tchain-root\[data-has-children=true\][^{]*\{[^}]*(?:border|background|box-shadow|border-radius)/, 'no tinted frame, colour bar or inner separator on big-task containers')
  assert.ok(css.includes('.bt-tchain-root-body{position:relative;background:transparent}'))
  assert.ok(css.includes('.bt-tchain-root[data-has-children=true]>.bt-tchain-node-root>.bt-tchain-root-body .bt-tchain-title{font-weight:600}'))
  const itemsRule = /\.bt-tchain-items\{([^}]*)\}/.exec(css)
  assert.ok(itemsRule)
  assert.match(itemsRule[1], /border-left:\.5px solid color-mix\(in srgb,var\(--bt-ink\) 20%,transparent\)/, 'the tree line uses the deeper neutral color')
  assert.doesNotMatch(itemsRule[1], /var\(--bt-line\)|var\(--bt-(?:accent|warn|danger|green|star)\)/, 'the tree line stays neutral and darker than the base line')
  const branchRule = /\.bt-tchain-items>\.bt-tchain-node::before\{([^}]*)\}/.exec(css)
  assert.ok(branchRule)
  assert.match(branchRule[1], /background:color-mix\(in srgb,var\(--bt-ink\) 20%,transparent\)/, 'the branch line uses the deeper neutral color')
  assert.match(branchRule[1], /height:\.5px/)
  assert.doesNotMatch(branchRule[1], /var\(--bt-line\)|var\(--bt-(?:accent|warn|danger|green|star)\)/, 'the branch line stays neutral and darker than the base line')
  assert.ok(css.includes('.bt-tchain-row[data-state=claimed] .bt-tchain-id{color:color-mix(in srgb,var(--bt-star) 58%,var(--bt-ink))}'), 'claimed task id colors remain as text only')
  assert.ok(css.includes('.bt-tchain-row[data-state=canceled] > .bt-tchain-row-hit .bt-tchain-title{color:var(--bt-ink-2)}'), 'canceled styling remains')
  assert.ok(css.includes('.bt-tchain-sub{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px;line-height:16px;color:var(--bt-ink-3);white-space:nowrap;overflow:hidden}'), 'subtask second-line style remains')
})

test('subtasks render two lines with live status only while working, root rows stay multiline and ids carry state color', async () => {
  resetHarness()
  const hookOf = state => selector => selector(state)
  const since = Date.now() - 5000
  const roster = {
    bots: [
      { id: 'bot-chief', name: 'Chief', role: 'CEO' },
      { id: 'bot-coder', name: 'Coder UI', role: 'Frontend' },
    ],
  }
  const rows = [
    boardRow('810', { state: 'claimed', title: 'Big task', for: 'local:user:k+Chief' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    boardRow('811', { state: 'claimed', title: 'Claimed read', parent: '810', for: 'local:user:k+Chief' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    boardRow('812', { state: 'ready', title: 'Ready task', parent: '810', for: 'local:user:k+Coder UI' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    boardRow('813', { state: 'claimed', title: 'Claimed bash', parent: '810', for: 'local:user:k+Coder UI' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
    boardRow('814', { state: 'completed', title: 'Done task', parent: '810', for: 'local:user:k+Chief' }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    boardRow('815', { state: 'claimed', title: 'Unassigned claimed', parent: '810' }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
    boardRow('820', { state: 'claimed', title: 'Unassigned big' }, {}, { createdAt: '2026-12-24T00:00:07.000Z' }),
    boardRow('816', { state: 'completed', title: 'Done unmatched', parent: '810', for: 'local:user:k+Ghost' }, {}, { createdAt: '2026-12-24T00:00:08.000Z' }),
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

  assert.equal(byClass(view.tree, 'bt-tchain-seg').length, 0, 'status-only view with no By agent switch')
  assert.equal(byClass(view.tree, 'bt-tchain-chat').length, 0, 'rows have no Agent chat button')
  assert.equal(byClass(view.tree, 'bt-tchain-live-node').length, 0, 'no independent active-agent list items remain')
  assert.equal(byClass(view.tree, 'bt-tchain-row-live').length, 0, 'no old second-line live row remains')
  assert.equal(byClass(view.tree, 'bt-tchain-replies').length, 0, 'no reply count badge remains')
  assert.equal(byClass(view.tree, 'bt-tchain-state').length, 0, 'no dot + text status remains in rows')
  assert.equal(byClass(view.tree, 'bt-tchain-dot').length, 0)

  const rowOf = id => byClass(view.tree, 'bt-tchain-row').find(row => row.props['data-task-id'] === id)
  const hitOf = id => byClass(rowOf(id), 'bt-tchain-row-hit')[0]
  const headOf = id => byClass(rowOf(id), 'bt-tchain-row-head')[0]
  const trailOf = id => byClass(rowOf(id), 'bt-tchain-row-trail')[0]
  const idOf = id => byClass(rowOf(id), 'bt-tchain-id')[0]
  const subOf = id => byClass(rowOf(id), 'bt-tchain-sub')[0]
  const liveOf = id => byClass(rowOf(id), 'bt-tchain-live')[0]

  // Root rows keep the normal multiline layout: title line + meta line, no live status.
  assert.equal(rowOf('810').props['data-root-task'], 'true')
  assert.equal(byClass(rowOf('810'), 'bt-tchain-meta').length, 1)
  assert.equal(byClass(rowOf('810'), 'bt-tchain-sub').length, 0)
  assert.equal(liveOf('810'), undefined, 'root does not show a live status line')
  assert.equal(byClass(rowOf('810'), 'bt-tchain-live').length, 0)
  assert.equal(headOf('810').children.length, 1, 'root first line carries the title alone')
  assert.equal(hasClass(headOf('810').children[0], 'bt-tchain-title'), true, 'root title stays left')
  assert.equal(byClass(hitOf('810'), 'bt-tchain-id').length, 0, 'root task id moved out of the row button')
  assert.equal(idOf('810').props['data-state'], 'claimed')
  assert.equal(textOf(idOf('810')), '#810')
  assert.equal(textOf(byClass(headOf('810'), 'bt-tchain-title')[0]), 'Big task')
  const rootTrail810 = trailOf('810').children.filter(Boolean)
  assert.equal(rootTrail810.length, 1, 'claimed root trail holds only the task id')
  assert.equal(hasClass(rootTrail810[0], 'bt-tchain-id'), true, 'root task id stays at the far right of the row')
  assert.equal(byClass(rowOf('810'), 'bt-tchain-row-actions').length, 0, 'claimed root renders no actions')
  assert.match(hitOf('810').props['aria-label'], /Claimed/)
  assert.match(hitOf('810').props.title, /Claimed/)
  assert.equal(byClass(rowOf('810'), 'bt-tchain-state').length, 0)
  assert.equal(byClass(rowOf('810'), 'bt-tchain-replies').length, 0)

  // Claimed subtask: line 1 is title + id; line 2 is @assignee + live tool message + elapsed.
  const hit811 = hitOf('811')
  assert.equal(hit811.children.length, 2, 'subtask has exactly two lines')
  assert.equal(hasClass(hit811.children[0], 'bt-tchain-row-head'), true)
  assert.equal(hasClass(hit811.children[1], 'bt-tchain-sub'), true)
  assert.equal(headOf('811').children.length, 1, 'subtask first line carries the title alone')
  assert.equal(hasClass(headOf('811').children[0], 'bt-tchain-title'), true, 'subtask title stays left')
  assert.equal(byClass(hitOf('811'), 'bt-tchain-id').length, 0, 'subtask id moved out of the row button')
  assert.equal(idOf('811').props['data-state'], 'claimed')
  assert.equal(textOf(byClass(headOf('811'), 'bt-tchain-title')[0]), 'Claimed read')
  const subTrail811 = trailOf('811').children.filter(Boolean)
  assert.equal(subTrail811.length, 1, 'subtask trail holds only the task id')
  assert.equal(hasClass(subTrail811[0], 'bt-tchain-id'), true, 'subtask id stays at the far right of the row')
  assert.equal(byClass(rowOf('811'), 'bt-tchain-state').length, 0)
  assert.equal(byClass(rowOf('811'), 'bt-tchain-dot').length, 0)
  assert.equal(byClass(rowOf('811'), 'bt-tchain-replies').length, 0)
  assert.equal(textOf(byClass(subOf('811'), 'bt-tchain-assignee')[0]), '@Chief')
  const subAssignee = id => byClass(subOf(id), 'bt-tchain-assignee')[0]
  assert.equal(hasClass(subAssignee('811').children[0], 'bt-name-ava'), true, 'subtask avatar sits before the name')
  assert.equal(subAssignee('811').children[1], '@Chief', 'subtask assignee name renders after the avatar')
  const subAvatar = id => byClass(byClass(subOf(id), 'bt-tchain-assignee')[0], 'bt-name-ava')[0]
  const subAvatarMark = id => byClass(byClass(subOf(id), 'bt-tchain-assignee')[0], 'bt-mark')[0]
  const subCheck = id => byClass(subOf(id), 'bt-name-check')[0]
  assert.ok(subAvatar('811'), 'subtask second-line assignee carries an inline Bot avatar')
  assert.equal(subAvatar('811').props['aria-hidden'], true)
  assert.equal(subAvatar('811').props.title, 'Chief')
  assert.equal(subAvatarMark('811').props['data-bot'], 'bot-chief')
  assert.equal(subAvatarMark('811').props['data-size'], 15)
  assert.equal(subAvatarMark('811').props['data-shape'], 'shape')
  assert.equal(byClass(subAvatar('811'), 'bt-badge').length, 0, 'inline avatar has no state ring or badge')
  assert.equal(subAvatarMark('813').props['data-bot'], 'bot-coder')
  const check814 = subCheck('814')
  assert.ok(check814, 'completed subtask replaces its avatar with a check icon')
  assert.equal(hasClass(check814, 'bt-name-check'), true, 'completed check marker class')
  assert.equal(hasClass(check814, 'bt-name-ava'), false, 'completed check has no circular avatar shell')
  assert.equal(check814.props['aria-hidden'], true)
  assert.equal(check814.props.title, 'Completed')
  assert.equal(nodes(check814, node => node.type === 'svg').length, 1, 'check marker renders the CheckIcon')
  assert.equal(byClass(subOf('814'), 'bt-mark').length, 0, 'completed subtask renders no avatar mark')
  assert.equal(hasClass(subAssignee('814').children[0], 'bt-name-check'), true, 'check sits before the completed name')
  assert.equal(subAssignee('814').children[1], '@Chief', 'completed subtask keeps @assignee text after the check')
  const doneUnmatched = subAssignee('816')
  assert.equal(hasClass(doneUnmatched.children[0], 'bt-name-check'), true, 'completed check shows even when roster does not match')
  assert.equal(doneUnmatched.children[1], '@Ghost', 'unmatched completed subtask keeps @assignee text after the check')
  assert.equal(byClass(subOf('816'), 'bt-mark').length, 0, 'unmatched completed subtask has no avatar mark')
  assert.equal(subCheck('816').props.title, 'Completed')
  assert.equal(subAvatar('812').props.title, 'Coder UI')
  assert.equal(byClass(byClass(rowOf('810'), 'bt-tchain-meta')[0], 'bt-name-ava').length, 1, 'root meta assignee carries the inline avatar too')
  const rootAssignee810 = byClass(byClass(rowOf('810'), 'bt-tchain-meta')[0], 'bt-tchain-assignee')[0]
  assert.equal(hasClass(rootAssignee810.children[0], 'bt-name-ava'), true, 'root meta avatar sits before the name')
  assert.equal(rootAssignee810.children[1], '@Chief', 'root meta assignee name renders after the avatar')
  assert.equal(byClass(byClass(rowOf('810'), 'bt-tchain-meta')[0], 'bt-mark')[0].props['data-bot'], 'bot-chief')
  assert.equal(liveOf('811').props['data-live-state'], 'working')
  assert.equal(liveOf('811').props.role, 'status')
  assert.match(textOf(liveOf('811')), /Opening a file · foo\.ts/)
  assert.equal(byClass(liveOf('811'), 'bt-shimmer').length, 1)
  assert.equal(byClass(liveOf('811'), 'bt-tchain-live-time').length, 1)
  const liveIndicator811 = byClass(liveOf('811'), 'bt-live-spin')[0]
  assert.ok(liveIndicator811, 'working subtask row renders the compact animated indicator')
  assert.equal(liveIndicator811.type, 'span')
  assert.equal(liveIndicator811.props['aria-hidden'], true)
  assert.equal(liveIndicator811.props['data-live-state'], 'working')
  assert.equal(hasClass(liveOf('811').children.filter(Boolean)[0], 'bt-live-spin'), true, 'indicator leads the live status before the phrase')
  assert.equal(byClass(liveOf('811'), 'bt-live-spin').length, 1, 'one indicator per live row')
  assert.equal(byClass(rowOf('810'), 'bt-live-spin').length, 0, 'roots render no live indicator')
  assert.equal(byClass(rowOf('812'), 'bt-live-spin').length, 0, 'non-live ready subtasks render no indicator')
  assert.equal(byClass(rowOf('814'), 'bt-live-spin').length, 0, 'completed subtasks render no indicator')
  assert.equal(byClass(rowOf('815'), 'bt-live-spin').length, 0, 'unassigned subtasks render no indicator')
  assert.match(hit811.props['aria-label'], /Claimed read · Claimed/)
  assert.match(hit811.props.title, /Claimed/)

  // Waiting activity label stays clear on the active second line.
  assert.equal(textOf(byClass(subOf('813'), 'bt-tchain-assignee')[0]), '@Coder UI')
  assert.equal(liveOf('813').props['data-live-state'], 'waiting')
  assert.match(textOf(liveOf('813')), /Waiting · Running shell commands/)
  const waitingIndicator813 = byClass(liveOf('813'), 'bt-live-spin')[0]
  assert.ok(waitingIndicator813, 'waiting live row keeps the shared indicator')
  assert.equal(waitingIndicator813.props['data-live-state'], 'waiting')

  // Completed/ready subtasks keep only @assignee on line 2 and hide running status.
  assert.equal(byClass(subOf('814'), 'bt-tchain-assignee')[0] && textOf(byClass(subOf('814'), 'bt-tchain-assignee')[0]), '@Chief')
  assert.equal(liveOf('814'), undefined, 'completed task hides running status')
  assert.equal(byClass(subOf('814'), 'bt-tchain-live').length, 0)
  assert.equal(textOf(byClass(subOf('812'), 'bt-tchain-assignee')[0]), '@Coder UI')
  assert.equal(byClass(subOf('812'), 'bt-tchain-live').length, 0)
  assert.equal(hit811.children.length, 2, 'no third meta line appears')
  assert.equal(hitOf('812').children.length, 2)
  assert.equal(hitOf('814').children.length, 2)
  assert.equal(headOf('811').children.length, 1, 'line 1 holds only the title; the id lives in the trail')

  // Subtask with neither assignee nor live status renders no second line.
  assert.equal(byClass(rowOf('815'), 'bt-tchain-sub').length, 0)
  assert.equal(hitOf('815').children.length, 1)
  assert.equal(byClass(rowOf('815'), 'bt-tchain-live').length, 0)
  assert.equal(byClass(rowOf('820'), 'bt-tchain-sub').length, 0)
  assert.equal(hitOf('820').children.length, 1)

  // Claimed/completed task ids carry state color data while other states stay neutral.
  assert.equal(byClass(rowOf('813'), 'bt-tchain-id')[0].props['data-state'], 'claimed')
  assert.equal(byClass(rowOf('814'), 'bt-tchain-id')[0].props['data-state'], 'completed')
  assert.equal(byClass(rowOf('812'), 'bt-tchain-id')[0].props['data-state'], 'ready')
  assert.equal(rowOf('811').props['data-state'], 'claimed')
  assert.equal(rowOf('814').props['data-state'], 'completed')
  assert.equal(rowOf('812').props['data-state'], 'ready')

  // Completed subtasks render no acknowledge button and no empty actions placeholder.
  assert.equal(byClass(rowOf('814'), 'bt-tchain-ack').length, 0, 'completed subtask has no acknowledge icon')
  assert.equal(byClass(rowOf('814'), 'bt-tchain-row-actions').length, 0, 'completed subtask leaves no actions placeholder')
  assert.equal(byClass(rowOf('810'), 'bt-tchain-ack').length, 0, 'claimed root has no acknowledge icon')

  // Row click still opens the timeline and never opens Agent chat.
  hitOf('811').props.onClick()
  await settle()
  assert.deepEqual(timelineCalls, [['811', 'sess-live']])
  assert.deepEqual(chatCalls, [])
  // Clicking the id outside the row button still activates the row.
  idOf('812').props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.deepEqual(timelineCalls, [['811', 'sess-live'], ['812', 'sess-live']])

  // Work store updates refresh the live phrase on line 2.
  const workSince = Date.now() - 9000
  work = { bots: { 'bot-chief': { since: workSince, tool: 'edit', target: 'app.js' }, 'bot-coder': { since, tool: 'bash' } } }
  activity = { 'bot-chief': 'working', 'bot-coder': 'waiting' }
  view.rerender({ visible: true, actions, roster, sessionId: 'sess-live', useWork: hookOf(work), useActivity: hookOf(activity) })
  await settle()
  assert.match(textOf(liveOf('811')), /Writing changes · app\.js/)
  assert.match(textOf(liveOf('813')), /Waiting · Running shell commands/)

  // Agent end hides only the running status, keeping @assignee on line 2.
  work = { bots: { 'bot-chief': work.bots['bot-chief'] } }
  activity = { 'bot-chief': 'working' }
  view.rerender({ visible: true, actions, roster, sessionId: 'sess-live', useWork: hookOf(work), useActivity: hookOf(activity) })
  await settle()
  assert.equal(liveOf('813'), undefined, 'ended agent hides running status')
  assert.equal(byClass(subOf('813'), 'bt-tchain-assignee').length, 1)
  assert.equal(textOf(byClass(subOf('813'), 'bt-tchain-assignee')[0]), '@Coder UI')
  work = { bots: {} }
  activity = {}
  view.rerender({ visible: true, actions, roster, sessionId: 'sess-live', useWork: hookOf(work), useActivity: hookOf(activity) })
  await settle()
  assert.equal(liveOf('811'), undefined)
  assert.equal(byClass(view.tree, 'bt-live-spin').length, 0, 'when work ends the live indicator disappears')
  assert.equal(textOf(byClass(subOf('811'), 'bt-tchain-assignee')[0]), '@Chief')
  assert.equal(textOf(byClass(subOf('811'), 'bt-tchain-assignee')[0]), '@Chief')
  assert.equal(byClass(subOf('811'), 'bt-name-ava').length, 1, 'claimed subtask keeps its avatar when agent work ends')

  // Collapsing the root hides subtasks together; row click / aria stay intact.
  const chevron810 = byClass(rowOf('810'), 'bt-tchain-chevron')[0]
  chevron810.props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.equal(byClass(section810(), 'bt-tchain-items')[0].props.hidden, true)
  chevron810.props.onClick({ stopPropagation() {}, preventDefault() {} })
  await settle()
  assert.equal(byClass(section810(), 'bt-tchain-items')[0].props.hidden, false)

  // When polling reports claimed tasks completed, no running status remains on any subtask.
  board = {
    tasks: board.tasks.map(row => (['810', '811', '813', '815'].includes(row.message.id)
      ? { ...row, message: { ...row.message, task: { ...row.message.task, state: 'completed' } } }
      : row)),
    cursor: null,
  }
  intervals[0].fn()
  await settle(20)
  assert.equal(byClass(view.tree, 'bt-tchain-live').length, 0, 'completed tasks leave only assignee lines')
  assert.equal(byClass(view.tree, 'bt-live-spin').length, 0, 'completed tasks render no live indicator')
  assert.equal(textOf(byClass(subOf('813'), 'bt-tchain-assignee')[0]), '@Coder UI')
  const doneRootAssignee = byClass(byClass(rowOf('810'), 'bt-tchain-meta')[0], 'bt-tchain-assignee')[0]
  assert.equal(textOf(doneRootAssignee), '@Chief', 'completed root keeps @assignee text')
  assert.equal(hasClass(doneRootAssignee.children[0], 'bt-name-check'), true, 'completed root shows the check icon before its name')
  assert.equal(doneRootAssignee.children[1], '@Chief', 'completed root keeps @assignee text after the check icon')
  assert.equal(byClass(doneRootAssignee, 'bt-mark').length, 0, 'completed root renders no avatar mark')
  assert.equal(byClass(subOf('811'), 'bt-name-check').length, 1, 'completed subtask 811 shows the check badge')
  assert.equal(byClass(subOf('811'), 'bt-mark').length, 0, 'completed subtask 811 renders no avatar mark')
  assert.equal(byClass(subOf('813'), 'bt-name-check').length, 1, 'completed subtask 813 shows the check badge')
  assert.equal(byClass(subOf('813'), 'bt-mark').length, 0, 'completed subtask 813 renders no avatar mark')

  // A completed root shows the icon-only acknowledge button with accessible label/title.
  const head810Done = headOf('810')
  assert.equal(head810Done.children.length, 1, 'completed root keeps the title alone on line 1')
  assert.equal(hasClass(head810Done.children[0], 'bt-tchain-title'), true, 'completed root keeps title on the left')
  const trail810Done = trailOf('810').children.filter(Boolean)
  assert.equal(trail810Done.length, 2, 'completed root trail holds actions then the task id')
  assert.equal(hasClass(trail810Done[0], 'bt-tchain-row-actions'), true, 'acknowledge actions come before the id in DOM order')
  assert.equal(hasClass(trail810Done[1], 'bt-tchain-id'), true, 'completed root id stays the rightmost item')
  assert.equal(trail810Done[1].props['data-state'], 'completed', 'completed root id keeps its green state')
  assert.equal(textOf(trail810Done[1]), '#810')
  const ack810 = byClass(rowOf('810'), 'bt-tchain-ack')[0]
  assert.ok(ack810, 'completed root renders the acknowledge icon button')
  assert.equal(textOf(ack810), '', 'root acknowledge button has no visible text')
  assert.equal(ack810.props['aria-label'], 'Acknowledge')
  assert.equal(ack810.props.title, 'Acknowledge')
  assert.equal(ack810.type, 'button')
  assert.equal(hasClass(ack810, 'bt-icon-btn'), true, 'root acknowledge uses the compact icon button')
  assert.equal(hasClass(ack810, 'bt-soft'), false)
  assert.equal(nodes(ack810, node => node.type === 'svg').length, 1, 'root acknowledge shows an aria-hidden icon only')
  assert.equal(nodes(ack810, node => node.type === 'svg')[0].props['aria-hidden'], true)
  assert.equal(byClass(rowOf('810'), 'bt-tchain-row-actions').length, 1)
  assert.equal(byClass(trail810Done[0], 'bt-tchain-ack').length, 1, 'the acknowledge button sits before the id in the trail')
  assert.equal(byClass(view.tree, 'bt-tchain-ack').length, 1, 'only the completed root row offers acknowledge')
  for (const id of ['811', '812', '813', '814', '815', '816']) {
    assert.equal(byClass(rowOf(id), 'bt-tchain-ack').length, 0, `subtask ${id} renders no acknowledge icon`)
    assert.equal(byClass(rowOf(id), 'bt-tchain-row-actions').length, 0, `subtask ${id} leaves no actions placeholder`)
    const trailChildren = trailOf(id).children.filter(Boolean)
    assert.equal(trailChildren.length, 1, `subtask ${id} trail carries only the task id`)
    assert.equal(hasClass(trailChildren[0], 'bt-tchain-id'), true, `subtask ${id} id stays rightmost`)
  }
  view.unmount()

  function section810() {
    return byClass(view.tree, 'bt-tchain-chain').find(section => section.props['data-root-id'] === '810')
  }
})

test('task chain status view keeps two-line subtask CSS, state-colored task ids and no reply/status-dot chrome', () => {
  const panel = readFileSync(new URL('../src/client/browser-pane.js', import.meta.url), 'utf8')
  assert.match(panel, /customSideApp\.render\(\{ subject: pane\.id, roster, actions: panelActions, visible: !leaving, agentChat: pane\.agentChat, taskTimeline: pane\.taskTimeline, useSessions, useSessionStatus, useActivity, useWork \}\)/)
  assert.match(panel, /render: \(\{ visible, actions, roster, subject, useActivity, useWork \}\) => h\(BoardTasksView, \{ key: 'task-chain', visible, actions, roster, sessionId: subject, useActivity, useWork \}\)/)
  assert.match(panel, /render: \(\{ taskTimeline, roster, actions, visible, subject, useActivity, useWork \}\) => h\(TaskTimelineView, \{/)

  const app = readFileSync(new URL('../src/client/board-tasks-app.js', import.meta.url), 'utf8')
  assert.doesNotMatch(app, /groupTasksByAgent|Segmented|By status|By agent|Group tasks by/)
  assert.doesNotMatch(app, /chatButtonFor|openAssigneeFor|bt-tchain-chat|chatButton/)
  assert.doesNotMatch(app, /renderAgentRow|agentSections|collapsedAgents|groupMode|bt-tchain-agent/)
  assert.doesNotMatch(app, /activeAgentsFor|renderLiveItem|bt-tchain-live-node|bt-tchain-row-live/)
  assert.doesNotMatch(app, /bt-tchain-state|bt-tchain-replies/)
  assert.equal((app.match(/bt-tchain-dot/g) ?? []).length, 1, 'only the dialog badge keeps its dot')
  assert.match(app, /const liveStatusForNode = \(node\) => \{/)
  assert.match(app, /if \(!isClaimedState\(node\?\.state\)\) return null/)
  assert.match(app, /const hasWork = workEntry !== undefined && workEntry !== null/)
  assert.match(app, /if \(!hasWork && !hasActivity\) return null/)
  assert.match(app, /className: 'bt-tchain-sub'/)
  assert.match(app, /className: 'bt-tchain-live'/)
  assert.match(app, /'data-live-for': node\.id/)
  assert.match(app, /'data-live-state': live\.status/)
  assert.match(app, /className: 'bt-tchain-id',\n      'data-state': stateKey,\n      title: stateLabel,/)
  assert.match(app, /title: \[fullText, stateLabel, needsLabel, todoLabel, missingLabel/)
  assert.match(app, /root \? \(rootMeta \? \[rootMeta\] : \[\]\) : \(subLine \? \[subLine\] : \[\]\)/)
  assert.match(app, /const actionsNode = root && isCompleted && typeof onAcknowledge === 'function'/)
  assert.match(app, /const agentCheck = \(\) => h\('span', \{ className: 'bt-name-check', title: t\('Completed'\), 'aria-hidden': true \}, h\(CheckIcon\)\)/)
  assert.match(app, /const assigneeMark = assignee !== '' \? \(isCompleted \? agentCheck\(\) : agentAvatar\(assignee, roster\)\) : null/)
  assert.equal((app.match(/\.\.\.\(assigneeMark \? \[assigneeMark\] : \[\]\), `@\$\{assignee\}`/g) ?? []).length, 2, 'root and subtask assignees render avatar/check before the name')
  assert.doesNotMatch(app, /agentAvatar\(assignee, roster\), `@\$\{assignee\}`/, 'avatar no longer renders after the assignee name')
  assert.doesNotMatch(app, /`@\$\{assignee\}`, isCompleted/, 'completed check no longer renders after the assignee name')
  assert.doesNotMatch(app, /replyLabel !== '' \? h\('span'/)

  const css = readFileSync(new URL('../src/client/side-app-styles.js', import.meta.url), 'utf8')
  assert.doesNotMatch(css, /bt-tchain-chat|bt-tchain-seg|bt-tchain-agent|bt-tchain-bigtask|bt-tchain-parenttask|bt-tchain-row-live|bt-tchain-live-node|bt-tchain-live-item|bt-tchain-state|bt-tchain-replies/)
  assert.equal(/\.bt-tchain-row\[data-state=[^\]]+\] \.bt-tchain-dot/.test(css), false)
  assert.match(css, /\.bt-tchain-row\[data-state=claimed\] \.bt-tchain-id\{color:color-mix\(in srgb,var\(--bt-star\) 58%,var\(--bt-ink\)\)\}/)
  assert.match(css, /\.bt-tchain-row\[data-state=completed\] \.bt-tchain-id\{color:color-mix\(in srgb,var\(--bt-green\) 58%,var\(--bt-ink\)\)\}/)
  const assigneeRule = /\.bt-tchain-assignee\{([^}]*)\}/.exec(css)
  assert.ok(assigneeRule, 'assignee name rule exists')
  assert.match(assigneeRule[1], /flex:none/, 'assignee names never shrink')
  assert.match(assigneeRule[1], /white-space:nowrap/)
  assert.doesNotMatch(assigneeRule[1], /max-width|overflow|text-overflow|ellipsis/, 'assignee names are never clipped or ellipsized')
  const checkRule = /\.bt-name-check\{([^}]*)\}/.exec(css)
  assert.ok(checkRule, 'completed check icon rule exists')
  assert.match(checkRule[1], /color:var\(--bt-green\)/, 'completed check icon is green')
  assert.doesNotMatch(checkRule[1], /background|box-shadow|border-radius|border:/, 'completed check has no circular background or ring')
  assert.doesNotMatch(css, /\.bt-name-ava\.bt-name-check/, 'completed check no longer reuses the avatar circle')
  assert.match(css, /\.bt-name-check>svg\{display:block;flex:none\}/, 'check icon renders inline without a badge shell')
  assert.match(css, /\.bt-tchain-live\{[^}]*flex:1 1 auto;min-width:0/, 'following live phrase keeps shrinking with ellipsis')

  const rootHitRule = /\.bt-tchain-row\[data-root-task=true\] \.bt-cmap-row-hit\{([^}]*)\}/.exec(css)
  assert.ok(rootHitRule, 'root row allows multiline')
  assert.match(rootHitRule[1], /white-space:normal/)
  assert.match(rootHitRule[1], /overflow:visible/)
  const rootTitleRule = /\.bt-tchain-row\[data-root-task=true\] \.bt-tchain-title\{([^}]*)\}/.exec(css)
  assert.ok(rootTitleRule, 'root title stays bold and single-line')
  assert.match(rootTitleRule[1], /font-weight:600/)
  assert.match(rootTitleRule[1], /font-size:14px/)
  assert.match(rootTitleRule[1], /line-height:20px/)
  assert.doesNotMatch(rootTitleRule[1], /white-space:normal|overflow:visible|overflow-wrap:anywhere/, 'root title no longer wraps')
  assert.ok(css.includes('.bt-tchain-root[data-has-children=true]>.bt-tchain-node-root>.bt-tchain-root-body .bt-tchain-title{font-weight:600}'))

  const subtaskRule = /\.bt-tchain-row:not\(\[data-root-task=true\]\) \.bt-cmap-row-hit\{([^}]*)\}/.exec(css)
  assert.ok(subtaskRule)
  assert.match(subtaskRule[1], /overflow:hidden/)
  const subtaskHeadRule = /\.bt-tchain-row:not\(\[data-root-task=true\]\) \.bt-tchain-row-head\{([^}]*)\}/.exec(css)
  assert.ok(subtaskHeadRule)
  assert.match(subtaskHeadRule[1], /white-space:nowrap/)
  assert.match(subtaskHeadRule[1], /overflow:hidden/)
  const titleRule = /(?:^|\n)\.bt-tchain-title\{([^}]*)\}/.exec(css)
  assert.ok(titleRule)
  assert.match(titleRule[1], /font-weight:400/)
  assert.match(titleRule[1], /flex:1 1 0/)
  assert.match(titleRule[1], /min-width:0/)
  assert.match(titleRule[1], /overflow:hidden/)
  assert.match(titleRule[1], /white-space:nowrap/)
  assert.match(titleRule[1], /text-overflow:ellipsis/)
  const headRule = /(?:^|\n)\.bt-tchain-row-head\{([^}]*)\}/.exec(css)
  assert.ok(headRule)
  assert.match(headRule[1], /display:flex/)
  assert.match(headRule[1], /align-items:center/)
  assert.match(headRule[1], /flex-wrap:nowrap/)
  assert.match(css, /\.bt-tchain-id\{flex:none;display:inline-flex;align-items:center;color:var\(--bt-tag-ink\);font-family:var\(--bt-mono\);font-size:10\.5px;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer\}/)
  assert.doesNotMatch(css, /\.bt-tchain-row-head\{[^}]*flex-direction:row-reverse/, 'id order comes from markup, not row reversal')
  assert.match(css, /\.bt-tchain-row-trail\{[^}]*grid-column:3;grid-row:1;/)
  assert.match(app, /const lineOne = h\('span', \{ className: 'bt-tchain-row-head' \},\n    h\('span', \{ className: 'bt-cmap-row-title bt-tchain-title' \}, title\)\)/, 'title line carries the title alone; id lives in the right-end trail')
  assert.match(app, /const trail = h\('div', \{ className: 'bt-tchain-row-trail' \},\n    actionsNode,\n    h\('span', \{[\s\S]*?className: 'bt-tchain-id'[\s\S]*?\}, `#\$\{node\.id\}`\)\)/, 'trail renders actions before the task id')
  assert.match(app, /\)\)\),\n  trail,\n  judgment\)/, 'row renders chevron, hit, trail, then judgment')
  const subRule = /\.bt-tchain-sub\{([^}]*)\}/.exec(css)
  assert.ok(subRule)
  assert.match(subRule[1], /display:flex/)
  assert.match(subRule[1], /white-space:nowrap/)
  assert.match(subRule[1], /overflow:hidden/)
  assert.match(css, /\.bt-tchain-live-phrase\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)
  assert.match(css, /\.bt-tchain-live-time\{[^}]*white-space:nowrap/)
  assert.match(css, /\.bt-tchain-live-time\{[^}]*color:var\(--bt-ink-3\)/, 'elapsed time stays neutral')
  assert.doesNotMatch(subRule[1], /border|background|box-shadow|border-radius/, 'subtask second line adds no card shell')
  assert.match(app, /liveIndicatorNode\(live\)/, 'task chain live row renders the shared indicator helper')
  const liveSpinRule = /(?:^|\n)\.bt-live-spin\{([^}]*)\}/.exec(css)
  assert.ok(liveSpinRule, 'shared live indicator rule exists')
  assert.match(liveSpinRule[1], /width:10px;height:10px/)
  assert.match(liveSpinRule[1], /border-radius:50%/)
  assert.match(liveSpinRule[1], /border:1\.5px solid color-mix\(in srgb,var\(--bt-accent\) 28%,transparent\)/)
  assert.match(liveSpinRule[1], /border-top-color:var\(--bt-accent\)/)
  assert.match(liveSpinRule[1], /animation:bt-live-spin \.9s linear infinite/)
  assert.match(css, /@keyframes bt-live-spin\{to\{transform:rotate\(360deg\)\}\}/)
  assert.match(css, /@keyframes bt-live-pulse\{/)
  const alertSpin = /\.bt-live-spin\[data-live-state=alert\]\{([^}]*)\}/.exec(css)
  assert.ok(alertSpin)
  assert.match(alertSpin[1], /var\(--bt-warn\)/)
  assert.match(alertSpin[1], /animation:bt-live-pulse/)
  const waitingSpin = /\.bt-live-spin\[data-live-state=waiting\]\{([^}]*)\}/.exec(css)
  assert.ok(waitingSpin)
  assert.match(waitingSpin[1], /var\(--bt-accent\)/)
  assert.match(waitingSpin[1], /animation:bt-live-pulse/)
  assert.match(css, /\.bt-tchain-live\[data-live-state=working\] \.bt-tchain-live-phrase,\.bt-timeline-live-state\[data-status=working\] \.bt-timeline-live-phrase\{font-weight:500\}/)
  const workingShimmer = /\.bt-tchain-live\[data-live-state=working\] \.bt-shimmer,[^{]*\{([^}]*)\}/.exec(css)
  assert.ok(workingShimmer, 'working shimmer accent override exists')
  assert.match(workingShimmer[1], /--bt-shimmer-base:color-mix\(in srgb,var\(--bt-accent\) 45%,transparent\)/)
  assert.match(workingShimmer[1], /background-image:linear-gradient\(90deg,var\(--bt-shimmer-base\) 0%,[^}]*var\(--bt-accent\)/)
  assert.match(workingShimmer[1], /background-size:200% 100%/)
  const waitingShimmer = /\.bt-tchain-live\[data-live-state=waiting\] \.bt-shimmer,[^{]*\{([^}]*)\}/.exec(css)
  assert.ok(waitingShimmer, 'waiting shimmer accent override exists')
  assert.match(waitingShimmer[1], /var\(--bt-accent\)/)
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{[\s\S]*?\.bt-live-spin,\.bt-live-spin\[data-live-state\]\{animation:none\}[\s\S]*?\.bt-tchain-live\[data-live-state=working\] \.bt-shimmer[^{]*\{animation:none;background:none;color:var\(--bt-accent\);will-change:auto\}/, 'reduced motion keeps a static indicator and readable accent phrase')
  assert.match(css, /body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-live-spin,body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-live-spin\[data-live-state\]\{animation:none\}/, 'effects=reduced/off disables the live indicator animation')
  assert.match(css, /body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-tchain-live\[data-live-state=working\] \.bt-shimmer[^{]*\{animation:none;background:none;color:var\(--bt-accent\);will-change:auto\}/, 'effects=reduced/off restores readable accent phrasing')
  const rowCss = css.slice(css.indexOf('.bt-tchain-row{'), css.indexOf('.bt-tchain-judgment{'))
  assert.doesNotMatch(rowCss, /#[0-9a-f]{3,8}\b|rgba?\(|!important/iu, 'two-line row CSS uses --bt-* tokens only')
  const liveCss = css.slice(css.indexOf('.bt-tchain-live{'), css.indexOf('.bt-tchain-dialog .bt-ui-dialog-head'))
  assert.doesNotMatch(liveCss, /#[0-9a-f]{3,8}\b|rgba?\(|!important/iu, 'inline live CSS uses --bt-* tokens only')
})
