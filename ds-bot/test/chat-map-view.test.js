// The Thread map's third tab: Lightflow lives inside the chat map side app, not in the
// panel's own Side App list. The view is a client module, so it is bundled across the
// same boundary the client uses and driven with a minimal React stand-in.
import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const { outputFiles } = await build({
  stdin: {
    contents: "export { ChatMapView } from './src/client/chat-map-app.js'\n"
      + "export { LightflowView } from './src/client/lightflow-app.js'\n",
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
  // Memoized like the real hook: effects list callbacks in their deps, and a fresh
  // identity each render would reload the map forever.
  useCallback(fn, deps) {
    const entry = slot()
    if (!entry.fn || !deps || !entry.deps || deps.some((dep, index) => !Object.is(dep, entry.deps[index]))) {
      entry.fn = fn
      entry.deps = deps
    }
    return entry.fn
  },
  useId: () => 'cm-id',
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

let responses = {}
let apiCalls = []
const intervals = new Set()
const graphReads = []
const documentStub = { querySelector: () => null, addEventListener() {}, removeEventListener() {}, hidden: false, body: {} }
const windowStub = { matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {} }
const sandbox = {
  document: documentStub,
  window: windowStub,
  navigator: { onLine: true, clipboard: { writeText: async () => {} } },
  localStorage: { getItem: () => null, setItem() {} },
  fetch: async (url, init) => {
    const target = String(url)
    let requestBody = null
    try { requestBody = JSON.parse(init?.body ?? 'null') } catch { /* not a JSON request */ }
    apiCalls.push({ target, body: requestBody })
    // The Lightflow routes answer their snapshot; the team routes wrap it in a call result.
    if (target.startsWith('/lightflow/')) {
      if (target.startsWith('/lightflow/graph')) graphReads.push(target)
      const body = structuredClone(responses[target.split('?')[0]] ?? null)
      return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body }
    }
    if (target.startsWith('api/rs-board.read')) {
      const raw = responses['rs-board.read']
      const payload = typeof raw === 'function' ? await raw(target, init) : raw
      if (payload instanceof Error) throw payload
      const page = Array.isArray(payload) ? { tasks: payload, cursor: null } : (payload ?? { tasks: [], cursor: null })
      return { ok: true, status: 200, json: async () => page }
    }
    let key = target.split('/').pop()
    if (typeof requestBody?.endpoint === 'string') key = requestBody.endpoint
    const raw = responses[key]
    const value = typeof raw === 'function' ? await raw(requestBody?.payload, requestBody) : raw
    if (value instanceof Error) throw value
    const body = { ok: true, value: value ?? null }
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body }
  },
  setTimeout, clearTimeout, AbortController,
  setInterval(fn) { intervals.add(fn); return fn },
  clearInterval(fn) { intervals.delete(fn) },
  URL, URLSearchParams, btoa, unescape, encodeURIComponent, console,
}
const module = { exports: {} }
runInNewContext(outputFiles[0].text, {
  ...sandbox,
  module, exports: module.exports,
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : {}),
})
const { ChatMapView, LightflowView } = module.exports

const flatten = (node, out = []) => {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { node.forEach(child => flatten(child, out)); return out }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  flatten(node.children, out)
  return out
}
const nodes = (tree, match) => {
  if (!tree || typeof tree !== 'object') return []
  return [...(match(tree) ? [tree] : []), ...(tree.children ?? []).flatMap(child => nodes(child, match))]
}
const buttonByText = (tree, text) => nodes(tree, node => node.type === 'button' && flatten(node).join('') === text)[0]
const classed = (tree, className) => nodes(tree, node => typeof node.props?.className === 'string' && node.props.className.split(/\s+/).includes(className))
const tabButton = (tree, label) => nodes(tree, node => node.type === 'button' && flatten(node).join('').startsWith(label))[0]
const todoElement = (tree, id) => nodes(tree, node => (
  typeof node.type === 'function' && node.type.name === 'TodoRow' && node.props?.item?.id === id
))[0]
const todoTree = (tree, id) => {
  const element = todoElement(tree, id)
  return element ? element.type(element.props) : null
}
const settle = () => new Promise(done => setTimeout(done, 15))
const boardTask = (id, title, state = 'ready') => ({
  message: {
    id,
    text: title,
    channel: 'dsh/DS-Bot',
    createdAt: '2026-12-24T02:00:00.000Z',
    author: { name: 'lead' },
    labels: {},
    task: { state, needs: [] },
  },
  replies: 0,
  last: null,
})

const mapPayload = {
  analyzing: false,
  hasEarlierParts: true,
  partCount: 2,
  staleCount: 0,
  lastError: '',
  map: {
    scopeId: 's1',
    scopeRange: 'current',
    mode: 'heuristic',
    sourceTurnCount: 1,
    origin: { nodeId: 'n1', title: 'OAuth loop', turn: 1, sessionId: 's1' },
    nodes: [{
      id: 'n1', kind: 'origin', branchId: 'main', turn: 1, endTurn: 1,
      title: 'OAuth loop', prompt: 'Fix the loop', response: 'Done', sessionId: 's1',
      isCurrentPart: true, todos: [],
    }],
    branches: [{ id: 'main', status: 'merged' }],
    todos: [],
  },
}
const props = () => ({
  subject: 'bot-1',
  roster: { byId: { 'bot-1': { id: 'bot-1', sessionId: 's1' } }, roomsById: {} },
  actions: {},
  visible: true,
  useSessions: () => '',
  useSessionStatus: () => false,
})

test('the chat map opens on Flow, with Lightflow as the third tab', async () => {
  responses = { 'chat-map-read': mapPayload }
  const view = mount(ChatMapView, props())
  await settle()

  // Flow is the first tab and the one the map opens on; Lightflow is third.
  const tabs = nodes(view.tree, node => node.type === 'button'
    && ['Flow', 'To-dos', 'Lightflow'].includes(flatten(node).join('')))
  assert.deepEqual(tabs.map(node => flatten(node).join('')), ['Flow', 'To-dos', 'Lightflow'])
  assert.equal(buttonByText(view.tree, 'Flow').props['aria-pressed'], true)
  assert.equal(buttonByText(view.tree, 'To-dos').props['aria-pressed'], false)
  assert.equal(buttonByText(view.tree, 'Lightflow').props['aria-pressed'], false)

  // Flow owns the toolbar and status line; Lightflow does not render yet.
  assert.equal(classed(view.tree, 'bt-cmap-scope').length, 1)
  assert.ok(buttonByText(view.tree, 'Analyze'), 'flow tab shows its Analyze action')
  assert.equal(classed(view.tree, 'bt-cmap-status').length, 1, 'flow tab shows its status line')
  assert.equal(nodes(view.tree, node => node.type === LightflowView).length, 0)
  assert.equal(classed(view.tree, 'bt-cmap-lf').length, 0)

  // Lightflow takes the body, and the flow-only controls and status line leave.
  buttonByText(view.tree, 'Lightflow').props.onClick()
  assert.equal(buttonByText(view.tree, 'Lightflow').props['aria-pressed'], true)
  assert.equal(buttonByText(view.tree, 'Flow').props['aria-pressed'], false)
  assert.equal(classed(view.tree, 'bt-cmap-scope').length, 0)
  assert.equal(buttonByText(view.tree, 'Analyze'), undefined)
  assert.equal(buttonByText(view.tree, 'Update'), undefined)
  assert.equal(classed(view.tree, 'bt-cmap-status').length, 0)
  const lightflow = nodes(view.tree, node => node.type === LightflowView)[0]
  assert.ok(lightflow, 'the Lightflow view renders in the chat map body')
  assert.equal(lightflow.props.visible, true)
  assert.equal(classed(view.tree, 'bt-cmap-lf').length, 1)

  // And back to Flow.
  buttonByText(view.tree, 'Flow').props.onClick()
  assert.equal(buttonByText(view.tree, 'Flow').props['aria-pressed'], true)
  assert.equal(buttonByText(view.tree, 'Lightflow').props['aria-pressed'], false)
  assert.equal(nodes(view.tree, node => node.type === LightflowView).length, 0)
  assert.equal(classed(view.tree, 'bt-cmap-scope').length, 1)
  view.unmount()
})

test('the Lightflow view stops polling when the chat map itself is hidden', () => {
  responses = { 'chat-map-read': mapPayload }
  const view = mount(ChatMapView, { ...props(), visible: false })
  buttonByText(view.tree, 'Lightflow').props.onClick()
  const lightflow = nodes(view.tree, node => node.type === LightflowView)[0]
  assert.ok(lightflow)
  assert.equal(lightflow.props.visible, false)
  view.unmount()
})

test('Add to draft inserts a draft and direct Run sends without closing the panel', () => {
  responses = { 'chat-map-read': mapPayload }
  const inserts = []
  const sent = []
  const closed = []
  const view = mount(ChatMapView, {
    ...props(),
    actions: {
      draftInsert: (...args) => inserts.push(args),
      send: (...args) => sent.push(args),
      closeOverlay: () => closed.push(1),
    },
  })
  buttonByText(view.tree, 'Lightflow').props.onClick()
  const lightflow = nodes(view.tree, node => node.type === LightflowView)[0]
  assert.ok(lightflow, 'the chat map renders the Lightflow view')
  // The chat map is an overlay panel on a narrow window; Run still keeps it open.
  const query = documentStub.querySelector
  documentStub.querySelector = selector => (selector === '.bt-panel[data-overlay]' ? {} : null)
  try {
    lightflow.props.onDraft('Run the Lightflow workflow "review-pr" (v3, 4 nodes).')
    assert.equal(sent.length, 0)
    lightflow.props.onSend('direct request')
  } finally {
    documentStub.querySelector = query
  }
  assert.deepEqual(inserts, [['s1', 'Run the Lightflow workflow "review-pr" (v3, 4 nodes).']])
  assert.deepEqual(sent, [['s1', 'direct request']])
  assert.deepEqual(closed, [], 'the panel stays open')
  view.unmount()
})

test('Run sends the picked workflow once and guards against double clicks', async t => {
  responses = {
    '/lightflow/summary': {
      running: true,
      workflows: [{ name: 'review-pr', description: 'Review a pull request', latest_version: 3, node_count: 4, run_counts: {} }],
      runs: [],
    },
    '/lightflow/graph': {
      workflow: { name: 'review-pr', description: 'Review a pull request', latest_version: 3 },
      definition: { nodes: [{ id: 'plan', type: 'agent', title: 'Plan', needs: [] }] },
      run: {
        id: 'run-1',
        description: 'Fix the retry loop',
        status: 'running',
        created_at: '2026-12-11T09:00:00Z',
        ended_at: null,
        progress: { total: 1, pending: 0, waiting: 0, succeeded: 1, failed: 0, skipped: 0, cancelled: 0 },
        nodes: [],
      },
    },
  }
  const prompts = []
  const pending = Promise.withResolvers()
  const drafts = []
  const view = mount(LightflowView, { visible: true, onDraft: text => drafts.push(text),
    onSend: text => { prompts.push(text); return pending.promise } })
  t.after(() => view.unmount())
  await settle()
  await settle()
  const run = buttonByText(view.tree, 'Run')
  assert.ok(run, 'the Lightflow bar shows a Run button')
  assert.equal(run.props['aria-label'], 'Run')
  assert.ok(!run.props.disabled, 'picking a workflow enables Run')
  assert.equal(classed(view.tree, 'bt-lf-pickers').length, 1)
  const toolbar = classed(view.tree, 'bt-lf-bar')[0]
  assert.deepEqual(nodes(toolbar, node => node.type === 'button').map(node => node.props['aria-label'] ?? flatten(node).join('')),
    ['Refresh', 'Add to draft', 'Run'])
  const draft = buttonByText(view.tree, 'Add to draft')
  assert.ok(draft && !draft.props.disabled, 'the draft button is visible beside Run')
  draft.props.onClick()
  assert.equal(drafts.length, 1)
  assert.equal(prompts.length, 0, 'inserting the prompt does not send')
  const request = run.props.onClick()
  run.props.onClick()
  assert.equal(buttonByText(view.tree, 'Sending…').props.disabled, true)
  assert.equal(buttonByText(view.tree, 'Add to draft').props.disabled, true)
  assert.deepEqual(drafts, prompts, 'both actions use the same prompt, exactly once')
  pending.resolve(true)
  await request
  assert.equal(buttonByText(view.tree, 'Sent').props.disabled, true)
  assert.deepEqual(prompts, ['Run the Lightflow workflow "review-pr" (v3, 4 nodes). Start it with lightflow_run_start, passing a short readable description of this run as the description argument; poll lightflow_task_list, complete every waiting task, and report the run result.'])
  // The run description sits on the run row; the strip keeps times and progress.
  const runRow = nodes(view.tree, node => typeof node.type === 'function' && node.type.name === 'RunPicker')[0]
  assert.ok(runRow, 'the panel renders the run row')
  assert.equal(runRow.props.workflow.description, 'Review a pull request')
  assert.equal(runRow.props.run.description, 'Fix the retry loop')
  const brief = nodes(view.tree, node => typeof node.type === 'function' && node.type.name === 'LightflowBrief')[0]
  assert.ok(brief, 'the panel renders the run brief')
  assert.equal(brief.props.run.description, 'Fix the retry loop')
  assert.equal(brief.props.progress.total, 1)
})

test('Lightflow sends setup to the current chat once, without drafting or running a workflow', async t => {
  responses = { 'chat-map-read': mapPayload, '/lightflow/summary': {
    running: false, reason: 'missing', host: 'linux-x64', canInstall: true, error: 'untrusted log',
  } }
  const sent = []
  const pending = Promise.withResolvers()
  for (const readOnly of [true, false]) {
    const options = props()
    options.roster.readOnly = readOnly
    const chat = mount(ChatMapView, {
      ...options, actions: {
        draftInsert: () => assert.fail('leave composer untouched'),
        send: (...args) => { sent.push(args); return pending.promise },
      },
    })
    t.after(() => chat.unmount())
    buttonByText(chat.tree, 'Lightflow').props.onClick()
    const panel = mount(LightflowView, nodes(chat.tree, node => node.type === LightflowView)[0].props)
    t.after(() => panel.unmount())
    await settle()
    const ask = buttonByText(panel.tree, 'Smart install')
    assert.doesNotMatch(flatten(panel.tree).join(''), /Manual setup|Copy install command|curl -/)
    assert.equal(sent.length, 0)
    if (readOnly) {
      assert.equal(ask, undefined)
      assert.equal(buttonByText(panel.tree, 'One-click install'), undefined)
      continue
    }
    const first = ask.props.onClick()
    ask.props.onClick()
    assert.equal(sent.length, 1)
    assert.equal(sent[0][0], 's1')
    assert.match(sent[0][1], /0\.5\.0/)
    assert.match(sent[0][1], /lightflow_workflow_list/)
    assert.match(sent[0][1], /SHA-256.*[a-f0-9]{64}/)
    assert.doesNotMatch(sent[0][1], /untrusted log|lightflow_run_start/)
    assert.ok(buttonByText(panel.tree, 'Sending…').props.disabled)
    assert.ok(buttonByText(panel.tree, 'One-click install').props.disabled)
    pending.resolve(true)
    await first
    assert.match(flatten(panel.tree).join(''), /Request sent to the current chat/)
    assert.doesNotMatch(flatten(panel.tree).join(''), /Smart install|If one-click installation fails|request to the current chat/)
  }
})

test('agent setup can retry a failed send and only starts a stopped engine', async t => {
  responses = { '/lightflow/summary': { running: false, reason: 'missing', host: 'unsupported' } }
  const prompts = []
  const drafts = []
  const view = mount(LightflowView, { onDraft: text => drafts.push(text), onSend: async text => {
    prompts.push(text)
    if (prompts.length === 1) throw new Error('chat unavailable')
  } })
  t.after(() => view.unmount())
  await settle()
  assert.equal(buttonByText(view.tree, 'One-click install'), undefined)
  assert.doesNotMatch(flatten(view.tree).join(''), /If one-click installation fails/)
  assert.match(flatten(view.tree).join(''), /request to the current chat/)
  await buttonByText(view.tree, 'Smart install').props.onClick()
  assert.match(flatten(view.tree).join(''), /chat unavailable/)
  await buttonByText(view.tree, 'Smart install').props.onClick()
  assert.equal(prompts.length, 2)
  responses = { '/lightflow/summary': { running: false, reason: 'stopped' } }
  buttonByText(view.tree, 'Refresh').props.onClick()
  await settle()
  assert.ok(buttonByText(view.tree, 'Start Lightflow'))
  await buttonByText(view.tree, 'Ask Bot to start').props.onClick()
  assert.match(prompts[2], /lightflow_workflow_list/)
  assert.doesNotMatch(prompts[2], /install|download/)
  assert.deepEqual(drafts, [])
  responses = { '/lightflow/summary': { running: true, workflows: [], runs: [] } }
  buttonByText(view.tree, 'Refresh').props.onClick()
  await settle()
  buttonByText(view.tree, 'Try an example').props.onClick()
  assert.match(drafts[0], /lightflow_workflow_define/)
  assert.equal(prompts.length, 3)
})

test('a pending install hides agent setup and a failure keeps the log and both recovery options', async t => {
  const show = async setup => {
    responses = { '/lightflow/summary': { running: false, reason: 'missing', host: 'linux-x64', canInstall: true, setup } }
    const view = mount(LightflowView, { onDraft: () => assert.fail(), onSend: () => assert.fail() })
    t.after(() => view.unmount())
    await settle()
    return view.tree
  }
  const initial = await show(undefined)
  assert.ok(buttonByText(initial, 'One-click install'))
  const checkFallback = tree => {
    const assist = nodes(tree, n => n.props?.className === 'bt-lf-assist')[0]
    assert.deepEqual(flatten(assist), [
      'If one-click installation fails, try Smart install.',
      'This sends a request to the current chat asking the agent to fix the issue and complete the installation.',
      'Smart install',
    ])
    assert.ok(buttonByText(assist, 'Smart install'))
  }
  checkFallback(initial)
  const busy = await show({ busy: true, step: 'download', percent: 34 })
  assert.equal(buttonByText(busy, 'One-click install'), undefined)
  assert.equal(buttonByText(busy, 'Smart install'), undefined)
  assert.equal(nodes(busy, n => n.type === 'progress')[0].props.value, 34)
  const failure = await show({ busy: false, step: 'verify', log: ['download', 'verify'], error: 'SHA-256 mismatch' })
  assert.ok(buttonByText(failure, 'Retry'))
  assert.match(flatten(failure).join(''), /SHA-256 mismatch/)
  checkFallback(failure)
})

test('Lightflow does not offer setup or examples when the engine state is unknown', async t => {
  for (const summary of [null, { running: false, error: 'permission denied', host: {} }, { running: true, workflows: [], error: 'list failed' }]) {
    responses = { '/lightflow/summary': summary }
    const view = mount(LightflowView, { onDraft: () => assert.fail(), onSend: () => assert.fail() })
    t.after(() => view.unmount())
    await settle()
    assert.ok(buttonByText(view.tree, 'Refresh'))
    assert.equal(buttonByText(view.tree, 'Try an example'), undefined)
    assert.equal(buttonByText(view.tree, 'Smart install'), undefined)
    assert.equal(buttonByText(view.tree, 'Ask Bot to start'), undefined)
  }
})

test('switching from a Bot to a group targets the current group session', async t => {
  responses = { 'chat-map-read': mapPayload }
  const sent = []
  const options = { ...props(), actions: { send: (...args) => sent.push(args) } }
  const chat = mount(ChatMapView, options)
  t.after(() => chat.unmount())
  buttonByText(chat.tree, 'Lightflow').props.onClick()
  options.roster.roomsById.room = { id: 'room', sessionId: 'room-part' }
  chat.rerender({ ...options, subject: 'room' })
  const panel = nodes(chat.tree, node => node.type === LightflowView)[0]
  await panel.props.onSend('setup request')
  assert.deepEqual(sent, [['room-part', 'setup request']])
})

test('summary polls refresh the graph from idle through completion and keep a picked run pinned', async t => {
  const tick = async () => {
    for (const poll of [...intervals]) poll()
    await settle()
  }
  const workflow = { name: 'spring-title', latest_version: 1 }
  const summary = { running: true, workflows: [workflow], runs: [] }
  const graph = { workflow, definition: { nodes: [{ id: 'draft', type: 'agent' }] }, run: null }
  responses = { '/lightflow/summary': summary, '/lightflow/graph': graph }
  const picker = () => nodes(view.tree, node => node.type?.name === 'RunPicker')[0].props
  const status = () => nodes(view.tree, node => node.type?.name === 'Dag')[0].props.model.nodes[0].status
  const view = mount(LightflowView, { visible: true })
  t.after(() => view.unmount())
  await settle()
  assert.equal(picker().run, null)
  graphReads.length = 0
  await tick()
  assert.equal(graphReads.length, 0, 'idle workflows skip graph reads')
  const first = { id: 'a', workflow: workflow.name, status: 'running', created_at: '2026-12-16T10:00:00Z' }
  summary.runs = [first]
  workflow.run_counts = { running: 1 }
  await tick() // The graph cache may still return the definition alone.
  assert.equal(picker().run, null)
  graph.run = { ...first, nodes: [{ node_id: 'draft', status: 'waiting' }] }
  await tick()
  assert.equal(picker().run?.id, 'a')
  assert.equal(status(), 'waiting')
  graph.run.nodes[0].status = 'succeeded'
  await tick()
  assert.equal(status(), 'succeeded')
  first.status = graph.run.status = 'succeeded'
  workflow.run_counts = { succeeded: 1 }
  await tick()
  assert.equal(picker().run.status, 'succeeded')
  const second = { ...first, id: 'b', created_at: '2026-12-16T10:01:00Z' }
  summary.runs.push(second)
  workflow.run_counts.succeeded++
  graph.run = second
  await tick()
  assert.equal(picker().run.id, 'b', 'short runs can finish between polls')
  graph.run = first
  picker().onPick('a')
  await settle()
  assert.match(graphReads.at(-1), /run=a/)
  graphReads.length = 0
  summary.runs.push({ ...second, id: 'c', status: 'running' })
  workflow.run_counts.running = 1
  await tick()
  assert.equal(picker().run.id, 'a')
  assert.equal(graphReads.length, 0, 'a newer run does not disturb a selected historical run')
  view.rerender({ visible: false })
  assert.equal(intervals.size, 0)
})

test('an unsuccessful Run restores the action for retry and shows the send error', async t => {
  const workflow = { name: 'spring-title' }
  responses = {
    '/lightflow/summary': { running: true, workflows: [workflow], runs: [] },
    '/lightflow/graph': { workflow, definition: { nodes: [] } },
  }
  const view = mount(LightflowView, { onSend: async () => { throw new Error('not delivered') } })
  t.after(() => view.unmount())
  await settle()
  await buttonByText(view.tree, 'Run').props.onClick()
  assert.match(flatten(view.tree).join(''), /not delivered/)
  assert.equal(buttonByText(view.tree, 'Run').props.disabled, false)
})

test('native Windows shows only the support notice and stops polling, including older host responses', async t => {
  for (const summary of [
    { running: false, reason: 'unsupported-windows', canInstall: false },
    { running: false, reason: 'missing', host: 'win32-x64' },
    { running: false, reason: 'missing', host: 'win32-arm64' },
  ]) {
    responses = { '/lightflow/summary': summary }
    const view = mount(LightflowView, { onDraft: () => assert.fail(), onSend: () => assert.fail() })
    t.after(() => view.unmount())
    await settle()
    assert.match(flatten(view.tree).join(''), /Lightflow is not yet supported on Windows/)
    assert.doesNotMatch(flatten(view.tree).join(''), /install|setup|download|start Lightflow/i)
    assert.equal(nodes(view.tree, n => n.type === 'button' || n.type === 'a').length, 0)
    assert.equal(intervals.size, 0)
  }
})

test('a Windows browser can still set up Lightflow on a Linux DSH host', async t => {
  sandbox.navigator.platform = 'Win32'
  t.after(() => { delete sandbox.navigator.platform })
  responses = { '/lightflow/summary': { running: false, reason: 'missing', host: 'linux-x64', canInstall: true } }
  const view = mount(LightflowView, { onDraft: () => assert.fail(), onSend: () => assert.fail() })
  t.after(() => view.unmount())
  await settle()
  assert.ok(buttonByText(view.tree, 'One-click install'))
  assert.ok(buttonByText(view.tree, 'Smart install'))
  assert.equal(intervals.size, 1)
})

test('Thread map to-dos can link, filter, and unlink a Board task from the inline picker', async () => {
  const todo = {
    id: 'u1', text: 'Trim cold CSS', done: false, source: 'user', nodeId: null, turn: null,
    sessionId: 's1', messageId: null, snippet: '', syncedRoomTodoId: null, createdAt: 1, updatedAt: 1, boardTaskId: null,
  }
  const linkedTodo = { ...todo, boardTaskId: '247', updatedAt: 2 }
  const unlinkedTodo = { ...linkedTodo, boardTaskId: null, updatedAt: 3 }
  responses = {
    'chat-map-read': { ...mapPayload, map: { ...mapPayload.map, todos: [todo] } },
    'rs-board.read': [boardTask('247', 'Task 247 title'), boardTask('248', 'Other task', 'waiting')],
    'chat-map-todo': payload => ({ todos: [payload.boardTaskId ? linkedTodo : unlinkedTodo] }),
  }
  apiCalls = []
  const view = mount(ChatMapView, props())
  await settle()
  tabButton(view.tree, 'To-dos').props.onClick()
  await settle()
  let row = todoTree(view.tree, 'u1')
  assert.ok(row, 'to-do row renders')
  assert.equal(classed(row, 'bt-cmap-tag-task').length, 0)
  const linkButton = nodes(row, node => node.type === 'button' && node.props?.['aria-label'] === 'Link Board task')[0]
  assert.ok(linkButton)
  linkButton.props.onClick()
  await settle()
  row = todoTree(view.tree, 'u1')
  const picker = classed(row, 'bt-cmap-task-pick')[0]
  assert.ok(picker, 'link picker opens inline under the to-do')
  assert.match(flatten(picker).join(''), /Link to Board task/)
  const boardCall = apiCalls.find(call => call.target.startsWith('api/rs-board.read'))
  assert.ok(boardCall)
  assert.equal(boardCall.target, 'api/rs-board.read?view=tasks&state=all&limit=200')
  let options = classed(row, 'bt-cmap-task-opt')
  assert.equal(options.length, 2)
  assert.match(flatten(options[0]).join(''), /#247/)
  options[0].props.onClick()
  await settle()
  const linkCall = apiCalls.filter(call => call.body?.endpoint === 'chat-map-todo').at(-1)
  assert.equal(linkCall.body.payload.action, 'set-board-task')
  assert.equal(linkCall.body.payload.sessionId, 's1')
  assert.equal(linkCall.body.payload.id, 'u1')
  assert.equal(linkCall.body.payload.text, 'Trim cold CSS')
  assert.equal(linkCall.body.payload.source, 'user')
  assert.equal(linkCall.body.payload.boardTaskId, '247')
  row = todoTree(view.tree, 'u1')
  assert.equal(classed(row, 'bt-cmap-task-pick').length, 0, 'picker closes after linking')
  const chip = classed(row, 'bt-cmap-tag-task')[0]
  assert.ok(chip)
  assert.equal(flatten(chip).join(''), '#247')

  const change = nodes(row, node => node.type === 'button' && node.props?.['aria-label'] === 'Change Board task #247')[0]
  assert.ok(change)
  change.props.onClick()
  await settle()
  row = todoTree(view.tree, 'u1')
  const search = classed(row, 'bt-cmap-task-pick-in')[0]
  assert.ok(search)
  search.props.onChange({ target: { value: 'Other' } })
  await settle()
  row = todoTree(view.tree, 'u1')
  options = classed(row, 'bt-cmap-task-opt')
  assert.equal(options.length, 1)
  assert.match(flatten(options[0]).join(''), /#248/)
  const unlinkButton = nodes(row, node => node.type === 'button' && flatten(node).join('') === 'Unlink from Board task')[0]
  assert.ok(unlinkButton)
  unlinkButton.props.onClick()
  await settle()
  const unlinkCall = apiCalls.filter(call => call.body?.endpoint === 'chat-map-todo').at(-1)
  assert.equal(unlinkCall.body.payload.action, 'set-board-task')
  assert.equal(unlinkCall.body.payload.boardTaskId, null)
  row = todoTree(view.tree, 'u1')
  assert.equal(classed(row, 'bt-cmap-tag-task').length, 0)
  assert.ok(nodes(row, node => node.type === 'button' && node.props?.['aria-label'] === 'Link Board task')[0])
  view.unmount()
})

test('group shared Thread map to-dos link with their room sync reference', async () => {
  const roomTodo = {
    id: 'rt1', text: 'Rotate prod cert', done: false, source: 'room', nodeId: null, turn: null,
    sessionId: 'sr1', messageId: null, snippet: '', syncedRoomTodoId: 'rt-1', createdAt: 1, updatedAt: 1, boardTaskId: null,
  }
  const roomLinked = { ...roomTodo, boardTaskId: '247' }
  responses = {
    'chat-map-read': { ...mapPayload, map: { ...mapPayload.map, scopeId: 'room-1', todos: [roomTodo] } },
    'rs-board.read': [boardTask('247', 'Task 247 title')],
    'chat-map-todo': { todos: [roomLinked] },
  }
  apiCalls = []
  const view = mount(ChatMapView, {
    subject: 'room-1',
    roster: {
      byId: {},
      roomsById: {
        'room-1': { id: 'room-1', sessionId: 'sr1', name: 'Design', todos: [{ id: 'rt-1', text: 'Rotate prod cert', done: false }] },
      },
    },
    actions: {},
    visible: true,
    useSessions: () => '',
    useSessionStatus: () => false,
  })
  await settle()
  tabButton(view.tree, 'To-dos').props.onClick()
  await settle()
  let row = todoTree(view.tree, 'rt1')
  assert.ok(row)
  assert.match(flatten(classed(row, 'bt-cmap-todo-meta')[0]).join(''), /Shared/)
  nodes(row, node => node.type === 'button' && node.props?.['aria-label'] === 'Link Board task')[0].props.onClick()
  await settle()
  row = todoTree(view.tree, 'rt1')
  classed(row, 'bt-cmap-task-opt')[0].props.onClick()
  await settle()
  const call = apiCalls.filter(item => item.body?.endpoint === 'chat-map-todo').at(-1)
  assert.equal(call.body.payload.sessionId, 'sr1')
  assert.equal(call.body.payload.action, 'set-board-task')
  assert.equal(call.body.payload.source, 'room')
  assert.equal(call.body.payload.syncedRoomTodoId, 'rt-1')
  assert.equal(call.body.payload.boardTaskId, '247')
  row = todoTree(view.tree, 'rt1')
  assert.equal(flatten(classed(row, 'bt-cmap-tag-task')[0]).join(''), '#247')
  view.unmount()
})

test('the Board task picker shows load errors and retries in place', async () => {
  const todo = {
    id: 'u1', text: 'Trim cold CSS', done: false, source: 'user', nodeId: null, turn: null,
    sessionId: 's1', messageId: null, snippet: '', syncedRoomTodoId: null, createdAt: 1, updatedAt: 1, boardTaskId: null,
  }
  let attempts = 0
  responses = {
    'chat-map-read': { ...mapPayload, map: { ...mapPayload.map, todos: [todo] } },
    'rs-board.read': () => {
      attempts += 1
      if (attempts === 1) throw new Error('board offline')
      return [boardTask('247', 'Task 247 title')]
    },
  }
  apiCalls = []
  const view = mount(ChatMapView, props())
  await settle()
  tabButton(view.tree, 'To-dos').props.onClick()
  await settle()
  nodes(todoTree(view.tree, 'u1'), node => node.type === 'button' && node.props?.['aria-label'] === 'Link Board task')[0].props.onClick()
  await settle()
  let row = todoTree(view.tree, 'u1')
  const picker = classed(row, 'bt-cmap-task-pick')[0]
  assert.ok(picker)
  assert.match(flatten(picker).join(''), /Could not load Board tasks: board offline/)
  const retry = nodes(row, node => node.type === 'button' && flatten(node).join('') === 'Retry')[0]
  assert.ok(retry)
  retry.props.onClick()
  await settle()
  row = todoTree(view.tree, 'u1')
  assert.equal(classed(row, 'bt-cmap-task-pick-note').length, 0)
  assert.equal(classed(row, 'bt-cmap-task-opt').length, 1)
  assert.match(flatten(classed(row, 'bt-cmap-task-opt')[0]).join(''), /#247/)
  view.unmount()
})
