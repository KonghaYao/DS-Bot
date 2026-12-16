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
const documentStub = { querySelector: () => null, addEventListener() {}, removeEventListener() {}, hidden: false, body: {} }
const windowStub = { matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {} }
const sandbox = {
  document: documentStub,
  window: windowStub,
  navigator: { onLine: true, clipboard: { writeText: async () => {} } },
  localStorage: { getItem: () => null, setItem() {} },
  fetch: async (url, init) => {
    const target = String(url)
    // The Lightflow routes answer their snapshot; the team routes wrap it in a call result.
    if (target.startsWith('/lightflow/')) {
      const body = responses[target.split('?')[0]] ?? null
      return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body }
    }
    let key = target.split('/').pop()
    try {
      const body = JSON.parse(init?.body ?? 'null')
      if (typeof body?.endpoint === 'string') key = body.endpoint
    } catch { /* not a JSON request */ }
    const body = { ok: true, value: responses[key] ?? null }
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body }
  },
  setTimeout, clearTimeout, setInterval, clearInterval, AbortController,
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
const settle = () => new Promise(done => setTimeout(done, 15))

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

test('the Run prompt Lightflow hands up becomes a composer draft, not a send', () => {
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
    lightflow.props.onRun('Run the Lightflow workflow "review-pr" (v3, 4 nodes).')
  } finally {
    documentStub.querySelector = query
  }
  assert.deepEqual(inserts, [['s1', 'Run the Lightflow workflow "review-pr" (v3, 4 nodes).']])
  assert.deepEqual(sent, [], 'the prompt is not sent')
  assert.deepEqual(closed, [], 'the panel stays open')
  view.unmount()
})

test('the Run button drafts the prompt of the workflow picked in the panel', async () => {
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
  const view = mount(LightflowView, { visible: true, onRun: text => prompts.push(text) })
  await settle()
  await settle()
  const run = buttonByText(view.tree, 'Run')
  assert.ok(run, 'the Lightflow bar shows a Run button')
  assert.equal(run.props['aria-label'], 'Run')
  assert.ok(!run.props.disabled, 'picking a workflow enables Run')
  run.props.onClick()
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
  view.unmount()
})

test('Lightflow guides setup, start and first workflow creation without sending or installing on load', async t => {
  const prompts = []
  const show = async summary => {
    responses = { '/lightflow/summary': summary }
    const view = mount(LightflowView, { visible: true, onRun: text => prompts.push(text) })
    t.after(() => view.unmount())
    await settle()
    assert.equal(classed(view.tree, 'bt-lf-pickers').length, 0)
    return view
  }
  const view = await show({ running: false, reason: 'missing', host: 'linux-x64', error: 'not found' })
  assert.equal(prompts.length, 0)
  const installer = nodes(view.tree, node => node.type?.name === 'InstallCommand')[0]
  assert.match(installer.props.command, /x86_64-unknown-linux-gnu/)
  const copy = mount(installer.type, installer.props)
  t.after(() => copy.unmount())
  await buttonByText(copy.tree, 'Copy install command').props.onClick()
  assert.ok(buttonByText(copy.tree, 'Copied command'))
  buttonByText(view.tree, 'Ask Bot to set up').props.onClick()
  assert.match(prompts.pop(), /0\.5\.0/)
  responses = { '/lightflow/summary': { running: false, reason: 'stopped', error: 'stopped' } }
  buttonByText(view.tree, 'Refresh').props.onClick()
  await settle()
  assert.equal(nodes(view.tree, node => node.type?.name === 'InstallCommand').length, 0)
  assert.ok(buttonByText(view.tree, 'Start Lightflow'))
  responses = { '/lightflow/summary': { running: true, workflows: [], runs: [] } }
  buttonByText(view.tree, 'Refresh').props.onClick()
  await settle()
  buttonByText(view.tree, 'Try an example').props.onClick()
  assert.match(prompts.pop(), /lightflow_workflow_define/)
  for (const failure of [null, { running: false, error: 'permission denied' }, { running: true, workflows: [], error: 'list failed' }]) {
    const failed = await show(failure)
    assert.ok(buttonByText(failed.tree, 'Refresh'))
    assert.equal(buttonByText(failed.tree, 'Try an example'), undefined)
    assert.equal(nodes(failed.tree, node => node.type?.name === 'InstallCommand').length, 0)
  }
})

test('setup reveals its draft on a narrow screen and skips draft actions in a read-only chat', async t => {
  responses = { 'chat-map-read': mapPayload, '/lightflow/summary': { running: false, reason: 'missing' } }
  const query = documentStub.querySelector
  t.after(() => { documentStub.querySelector = query })
  documentStub.querySelector = selector => selector === '.bt-panel[data-overlay]' ? {} : null
  for (const readOnly of [false, true]) {
    const inserts = []
    const closed = []
    const options = props()
    options.roster.readOnly = readOnly
    const chat = mount(ChatMapView, {
      ...options, actions: { draftInsert: (...args) => inserts.push(args), closeOverlay: () => closed.push(1) },
    })
    t.after(() => chat.unmount())
    buttonByText(chat.tree, 'Lightflow').props.onClick()
    const panel = mount(LightflowView, nodes(chat.tree, node => node.type === LightflowView)[0].props)
    t.after(() => panel.unmount())
    await settle()
    const setup = buttonByText(panel.tree, 'Ask Bot to set up')
    if (readOnly) {
      assert.equal(setup, undefined)
      assert.equal(inserts.length, 0)
    } else {
      setup.props.onClick()
      assert.equal(inserts[0][0], 's1')
      assert.match(inserts[0][1], /lightflow_workflow_list/)
      assert.deepEqual(closed, [1])
    }
  }
})

test('a pending Lightflow install survives reload and a failure opens the log and manual steps', async t => {
  const show = async setup => {
    responses = { '/lightflow/summary': { running: false, reason: 'missing', host: 'linux-x64', canInstall: true, setup } }
    const view = mount(LightflowView, { visible: true, onRun: () => assert.fail('no model required') })
    t.after(() => view.unmount())
    await settle()
    return view.tree
  }
  const initial = await show(undefined)
  assert.ok(buttonByText(initial, 'One-click install'))
  const busy = await show({ busy: true, step: 'download', percent: 34 })
  assert.equal(buttonByText(busy, 'One-click install'), undefined)
  assert.equal(nodes(busy, n => n.type === 'progress')[0].props.value, 34)
  assert.doesNotMatch(flatten(busy).join(''), /draft/)
  const failure = await show({ busy: false, step: 'verify', log: ['download', 'verify'], error: 'SHA-256 mismatch' })
  assert.ok(buttonByText(failure, 'Retry'))
  assert.match(flatten(failure).join(''), /SHA-256 mismatch/)
  assert.equal(nodes(failure, n => n.type === 'details')[0].props.open, true)
})
