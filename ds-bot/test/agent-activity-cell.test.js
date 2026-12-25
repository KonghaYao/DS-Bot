import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { relayPreview } from '../src/client/text.js'

// The AssistantCell behavior of a local-agent turn: the aggregated actions row
// rides on thinking visibility, the live action feeds the activity row even
// while the transcript stays clean.
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const bundle = await build({
  stdin: {
    contents: "export { AssistantCell, AgentActivityRow } from './src/client/cells.js'",
    resolveDir: root,
  },
  bundle: true, format: 'cjs', platform: 'node', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
let effects = []
const module = { exports: {} }
runInNewContext(bundle.outputFiles[0].text, {
  module, exports: module.exports, AbortController, fetch,
  require: (name) => {
    const platform = {
      react: {
        createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
        useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
        useEffect: (effect) => { effects.push(effect) },
        useLayoutEffect: (effect) => { effects.push(effect) },
        useRef: current => ({ current }),
        useMemo: make => make(), useCallback: fn => fn, useId: () => 'act-id',
        useSyncExternalStore: (subscribe, getSnapshot) => getSnapshot(),
        createContext: (initial) => { const ctx = { value: initial }; ctx.Provider = ({ value, children }) => { ctx.value = value; return children }; return ctx },
        useContext: ctx => ctx.value, Fragment: 'fragment',
      },
      'react-dom': { createPortal: node => node },
      '@deepseek-ai/dsh-client-ui-primitives': { MarkdownText: () => null },
    }
    if (!(name in platform)) throw new Error('no platform module ' + name)
    return platform[name]
  },
})
const { AssistantCell, AgentActivityRow } = module.exports

const mount = () => {
  const cleanups = effects.map(effect => effect()).filter(cleanup => typeof cleanup === 'function')
  effects = []
  return () => { for (const cleanup of cleanups) cleanup() }
}
const findAll = (node, match) => {
  if (Array.isArray(node)) return node.flatMap(child => findAll(child, match))
  if (node === null || typeof node !== 'object') return []
  return [...(match(node) ? [node] : []), ...findAll(node.children ?? node.props?.children, match)]
}

const bot = { id: 'b', name: 'Writer' }
const roster = { bots: [bot], byId: { b: bot }, roomsById: {}, exchangeTurns: {} }
// A step of a local-agent turn: thinking prose, then the CLI's activity lines.
const thinkStep = (over = {}) => ({
  turn: 3, step: 1, seq: 10, status: 'settled', time: 1_700_000_000_000,
  blocks: [
    { kind: 'reasoning', text: 'Looking at the request\n▸ search_tool(query: x)\n▸ Read src/a.js' },
    { kind: 'text', text: 'Done.' },
  ],
  ...over,
})
const propsFor = (data, prefs) => ({
  node: { key: 'n10', location: { kind: 'step', turn: { turn: 3, status: 'closed' } }, data },
  sessionId: 'b',
  useRoster: select => select({ ...roster, prefs }),
  useUi: () => null,
  useTurnSteps: () => [],
  useTurnContext: () => [],
  actions: { noteLive() {} },
})

test('with thinking shown, the actions collapse into one row apart from the reasoning', () => {
  const cell = AssistantCell(propsFor(thinkStep(), { thinking: true }))
  const rows = findAll(cell, node => node.type === AgentActivityRow)
  assert.equal(rows.length, 1)
  assert.deepEqual(Array.from(rows[0].props.lines), ['search_tool(query: x)', 'Read src/a.js'])
  // The activity lines leave the thinking prose.
  const thinkRows = findAll(cell, node => typeof node.type === 'function' && node.type.name === 'ThinkingRow')
  assert.equal(thinkRows.length, 1)
  assert.equal(thinkRows[0].props.text, 'Looking at the request')
})

test('with thinking hidden, no actions row stays in the transcript', () => {
  for (const prefs of [undefined, {}, { thinking: false }]) {
    const cell = AssistantCell(propsFor(thinkStep(), prefs))
    assert.equal(findAll(cell, node => node.type === AgentActivityRow).length, 0, JSON.stringify(prefs))
  }
})

test('a running step feeds its latest action to the activity row, transcript clean or not', () => {
  for (const prefs of [{ thinking: false }, { thinking: true }]) {
    const notes = []
    const props = {
      ...propsFor(thinkStep({ status: 'running', blocks: [{ kind: 'reasoning', text: '▸ Read src/a.js\n▸ edit `src/b.js`' }] }), prefs),
      actions: { noteLive: (sessionId, id, entry) => notes.push({ sessionId, id, entry }) },
    }
    AssistantCell(props)
    const unmount = mount()
    const agentNotes = notes.filter(note => note.id.startsWith('agent:') && note.entry)
    assert.equal(agentNotes.length, 1, JSON.stringify(notes))
    assert.equal(agentNotes[0].entry.label, 'Writing changes')
    assert.equal(agentNotes[0].entry.state, 'working')
    // A meta action whispers as generic work, never with its raw name.
    const metaProps = {
      ...props,
      node: { key: 'n11', location: { kind: 'step', turn: { turn: 4, status: 'closed' } }, data: thinkStep({ turn: 4, status: 'running', blocks: [{ kind: 'reasoning', text: '▸ search_tool(query: schedule)' }] }) },
    }
    notes.length = 0
    AssistantCell(metaProps)
    mount()
    const meta = notes.filter(note => note.id.startsWith('agent:') && note.entry)[0]
    assert.equal(meta.entry.label, null, JSON.stringify(notes))
    assert.equal(meta.entry.state, 'working')
    unmount()
  }
})

test('a running step whose reply text started feeds no local action', () => {
  const notes = []
  const props = {
    ...propsFor(thinkStep({ status: 'running', blocks: [{ kind: 'reasoning', text: '▸ Read src/a.js' }, { kind: 'text', text: 'Answering' }] }), { thinking: false }),
    actions: { noteLive: (sessionId, id, entry) => notes.push({ sessionId, id, entry }) },
  }
  AssistantCell(props)
  mount()
  assert.equal(notes.filter(note => note.id.startsWith('agent:') && note.entry).length, 0, JSON.stringify(notes))
  effects = []
})

test('a running subagent step updates text live-note length in place without flashing null and clears on unmount', () => {
  const notes = []
  const stepData = thinkStep({
    status: 'running',
    blocks: [
      { kind: 'reasoning', text: '▸ Subagent (Probe Reader · research): Read hello.txt' },
      { kind: 'text', text: 'Launched subagent.' },
    ],
  })
  const props = {
    ...propsFor(stepData, { thinking: false }),
    actions: { noteLive: (sessionId, id, entry) => notes.push({ sessionId, id, entry }) },
  }
  AssistantCell(props)
  const unmount = mount()
  const textNotes = notes.filter(note => note.id.startsWith('text:'))
  assert.equal(textNotes.length, 1)
  assert.equal(textNotes[0].entry.text, true)
  assert.equal(textNotes[0].entry.len, 'Launched subagent.'.length)
  unmount()
  const afterUnmount = notes.filter(note => note.id.startsWith('text:'))
  assert.equal(afterUnmount.at(-1)?.entry, null)
})

test('mid-turn relay contexts show their content or text summary on the event line', () => {
  const contexts = [
    { seq: 4, time: 20, source: { kind: 'bot', role: 'request', senderSessionId: 'b', senderName: 'Writer' }, content: [{ type: 'text', text: '[Message from Writer]\nInvestigate deploy\n\nThen report back' }] },
    { seq: 5, time: 25, source: { kind: 'bot', role: 'reply', senderSessionId: 'b', senderName: 'Writer' }, text: '[Reply from Writer]\nReply body' },
    { seq: 6, time: 26, source: { kind: 'bot', role: 'reply', senderSessionId: 'b', senderName: 'Writer' }, content: [{ type: 'text', text: '[Reply from Writer]' }] },
  ]
  const step = { turn: 3, step: 1, seq: 10, status: 'settled', time: 30, blocks: [{ kind: 'text', text: 'Done.' }] }
  const props = {
    ...propsFor(step),
    useTurnSteps: () => [step],
    useTurnContext: () => contexts,
  }
  const cell = AssistantCell(props)
  const lines = findAll(cell, node => typeof node.type === 'function' && node.type.name === 'EventLine')
  assert.equal(lines.length, 3)
  const firstFull = 'Investigate deploy Then report back'
  const firstPreview = relayPreview('[Message from Writer]\nInvestigate deploy\n\nThen report back')
  assert.ok(firstPreview.endsWith('…'))
  assert.ok(firstPreview.length <= 25)
  assert.deepEqual(lines.map(line => line.props.preview), [firstPreview, 'Reply body', ''])
  assert.deepEqual(lines.map(line => line.props.full), [firstFull, 'Reply body', ''])
  assert.ok(lines[0].props.prefix, 'a request relay keeps its prefix')
  assert.equal(lines[1].props.prefix, '', 'a reply relay drops its prefix')
  assert.equal(lines[2].props.prefix, '')
  const drawn = lines.map(line => line.type({ ...line.props }))
  const buttonKids = drawn.map(node => node.children[0].children.filter(Boolean))
  assert.equal(buttonKids[0].length, 2, 'non-reply relay keeps prefix and name, without an avatar')
  assert.equal(buttonKids[0][0].type, 'span')
  assert.equal(buttonKids[0][1].props.className, 'bt-event-name')
  assert.equal(buttonKids[1].length, 1, 'reply relay drops prefix and avatar and keeps its name')
  assert.equal(buttonKids[1][0].type, 'span')
  assert.equal(buttonKids[1][0].props.className, 'bt-event-name')
  assert.equal(buttonKids[2].length, 1)
  assert.equal(findAll(drawn, node => String(node?.props?.className ?? '').split(/\s+/).includes('bt-mark')).length, 0, 'mid-turn relay rows render no BotMark avatars')
  const previews = drawn.map(node => node.children.find(child => child?.props?.className === 'bt-event-preview'))
  assert.deepEqual(previews[0].children, [firstPreview])
  assert.equal(previews[0].props.title, firstFull)
  assert.deepEqual(previews[1].children, ['Reply body'])
  assert.equal(previews[1].props.title, 'Reply body')
  assert.equal(previews[2], undefined)
})
