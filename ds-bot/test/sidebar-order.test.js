import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const { outputFiles } = await build({
  stdin: { contents: "export { TeamSidebar } from './src/client/sidebar.js'", resolveDir: PLUGIN },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

const react = {
  createContext: initial => { const ctx = { value: initial }; ctx.Provider = ({ value, children }) => { ctx.value = value; return children }; return ctx },
  useContext: ctx => ctx.value,
  useCallback: fn => fn,
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  Fragment: Symbol('Fragment'),
  useEffect() {}, useLayoutEffect() {},
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useMemo: make => make(),
  useRef: current => ({ current }),
  useId: () => 'sidebar-order-id',
}
const module = { exports: {} }
runInNewContext(outputFiles[0].text, {
  module, exports: module.exports, console,
  window: { innerWidth: 1280, addEventListener() {}, removeEventListener() {} },
  document: { body: {}, documentElement: { hasAttribute: () => false }, querySelector: () => null, addEventListener() {}, removeEventListener() {} },
  AbortController, URLSearchParams,
  fetch: async () => ({ ok: true, json: async () => ({ tasks: [] }) }),
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: child => child } : {}),
})
const { TeamSidebar } = module.exports

const expand = (node) => {
  if (Array.isArray(node)) return node.map(expand)
  if (!node || typeof node !== 'object') return node
  if (typeof node.type === 'function') return expand(node.type(node.props ?? {}))
  return { ...node, props: { ...node.props, children: expand(node.props?.children) } }
}
const walk = (node, match, out = []) => {
  if (Array.isArray(node)) { node.forEach(child => walk(child, match, out)); return out }
  if (!node || typeof node !== 'object') return out
  if (match(node)) out.push(node)
  walk(node.props?.children, match, out)
  return out
}
const classes = node => String(node?.props?.className ?? '').split(/\s+/).filter(Boolean)
const hasClass = (node, name) => classes(node).includes(name)

const baseActions = () => ({
  openSession() {}, openMenu() {}, openPalette() {}, openNewChat() {}, toggleSidebar() {},
  toggleLeftHidden() {}, syncHerdr() {}, openInbox() {}, setLeftDrawer() {}, clearUnread() {},
  saveSection() {}, beginSectionRename() {}, endSectionRename() {}, reportError() {},
  openAgent() {}, openAgentSession() {}, newAgentSession() {}, reorderPinned() {}, reorderSections() {}, setFlags() {},
})

function renderSidebar({
  bots, rooms = [], agents = [], sections = [],
  statusMap = new Map(),
  work = { waiting: {}, rooms: {}, approvals: [] },
  inbox = { count: 0, items: [] },
  actions = {},
  wide = true,
} = {}) {
  const roster = {
    mainBotId: 'chief', mainBotIds: ['chief'],
    bots, rooms, agents, sections,
    byId: Object.fromEntries(bots.map(bot => [bot.id, bot])),
    roomsById: Object.fromEntries(rooms.map(room => [room.id, room])),
    agentsById: Object.fromEntries(agents.map(agent => [agent.id, agent])),
    exchangeTurns: {}, inbox, prefs: {}, ready: true,
  }
  const tree = TeamSidebar({
    wide,
    actions: { ...baseActions(), ...actions },
    useSidebarPref: pick => pick(wide ? 'open' : 'rail'),
    useRoster: pick => pick(roster),
    useUi: pick => pick({ unread: {} }),
    useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {} }),
    useBotCompletions: pick => pick({}),
    useUpdate: () => ({}),
    useSessionStatus: pick => pick(statusMap),
    useSessionRetainInfo: (_id, pick) => pick({}),
    useActivity: pick => pick({}),
    useWork: pick => pick(work),
  })
  return expand(tree)
}

const entryIds = tree => walk(tree, node => node.type === 'button' && hasClass(node, 'bt-row')
  && (node.props?.['data-bot-id'] !== undefined || node.props?.['data-room-id'] !== undefined || node.props?.['data-agent-id'] !== undefined))
  .map(node => node.props['data-bot-id'] ?? node.props['data-room-id'] ?? node.props['data-agent-id'])

const dragEvent = (clientY, top = 0, height = 40) => {
  const data = {}
  return {
    clientY,
    data,
    dataTransfer: { setData(k, v) { data[k] = v }, effectAllowed: '', dropEffect: '' },
    currentTarget: { getBoundingClientRect: () => ({ top, height }) },
    preventDefault() {}, stopPropagation() {},
  }
}

const workerBots = () => [
  { id: 'chief', name: 'Chief', createdAt: 99 },
  { id: 'u1', name: 'U Idle One', createdAt: 50 },
  { id: 'u-alert', name: 'U Alert', createdAt: 40 },
  { id: 'u-work', name: 'U Work', createdAt: 30 },
  { id: 'u2', name: 'U Idle Two', createdAt: 20 },
  { id: 'a1', name: 'A Idle One', sectionId: 'sec-a', createdAt: 50 },
  { id: 'a-alert', name: 'A Alert', sectionId: 'sec-a', createdAt: 40 },
  { id: 'a-work', name: 'A Work', sectionId: 'sec-a', createdAt: 30 },
  { id: 'a2', name: 'A Idle Two', sectionId: 'sec-a', createdAt: 20 },
  { id: 'b1', name: 'B Idle One', sectionId: 'sec-b', createdAt: 50 },
  { id: 'b-run', name: 'B Running', sectionId: 'sec-b', createdAt: 40 },
  { id: 'b2', name: 'B Idle Two', sectionId: 'sec-b', createdAt: 20 },
]
const alertItems = [
  { id: 'apv-u', kind: 'approval', group: 'decide', ref: 'u-alert', botId: 'u-alert' },
  { id: 'apv-a', kind: 'approval', group: 'decide', ref: 'a-alert', botId: 'a-alert' },
]

test('active worker Bots sort first in ungrouped and each section, keeping idle order stable', () => {
  const bots = workerBots()
  const sections = [{ id: 'sec-a', name: 'A' }, { id: 'sec-b', name: 'B' }]
  const statusMap = new Map([['b-run', { running: true }]])
  const work = { waiting: {}, rooms: { 'room-1': [{ botId: 'u-work', tool: 'bash' }, { botId: 'a-work', tool: 'bash' }] }, approvals: [] }
  const inbox = { count: 2, items: alertItems }

  const tree = renderSidebar({ bots, sections, statusMap, work, inbox })
  assert.deepEqual(entryIds(tree), [
    'u-alert', 'u-work', 'u1', 'u2',
    'a-alert', 'a-work', 'a1', 'a2',
    'b-run', 'b1', 'b2',
  ])

  // Alert/blocked outranks working; running status and group work both count as working.
  let order = entryIds(renderSidebar({ bots, sections, statusMap: new Map([['u-alert', { running: true }]]), work: { waiting: {}, rooms: { r: [{ botId: 'u-work', tool: 'bash' }] }, approvals: [] }, inbox: { count: 1, items: [alertItems[0]] } }))
  assert.deepEqual(order.slice(0, 4), ['u-alert', 'u-work', 'u1', 'u2'])

  // Without status hooks/data the original saved order is kept.
  order = entryIds(renderSidebar({ bots, sections }))
  assert.deepEqual(order, [
    'u1', 'u-alert', 'u-work', 'u2',
    'a1', 'a-alert', 'a-work', 'a2',
    'b1', 'b-run', 'b2',
  ])
})

test('sorting keeps Room/Agent slots, Main tile and rail rows while Herdr rows stay under Servers', () => {
  const bots = [
    { id: 'chief', name: 'Chief', createdAt: 99 },
    { id: 'idle-bot', name: 'Idle Bot', sectionId: 'sec-a', createdAt: 30 },
    { id: 'active-bot', name: 'Active Bot', sectionId: 'sec-a', createdAt: 20 },
  ]
  const sectionRoom = { id: 'sec-room', name: 'Section Room', sectionId: 'sec-a', members: ['chief'], createdAt: 25 }
  const agent = { id: 'agent-1', name: 'DSH Agent', sessions: [], createdAt: 15 }
  const statusMap = new Map([['active-bot', { running: true }]])
  const tree = renderSidebar({ bots, rooms: [sectionRoom], agents: [agent], sections: [{ id: 'sec-a', name: 'A' }], statusMap })
  assert.deepEqual(entryIds(tree), ['agent-1', 'active-bot', 'sec-room', 'idle-bot'])
  const tiles = walk(tree, node => hasClass(node, 'bt-tile'))
  assert.equal(tiles.length, 1)
  assert.equal(tiles[0].props['data-bot-id'], 'chief')
  assert.equal(walk(tiles[0], node => hasClass(node, 'bt-mark')).length, 0, 'Main Bot block has no avatar')
  assert.deepEqual(walk(tiles[0], node => hasClass(node, 'bt-tile-title'))[0]?.props.children, ['Chief'])

  // Narrow rail rows do not render the wide-lite status dot and stay in their original order.
  const rail = renderSidebar({ bots, sections: [{ id: 'sec-a', name: 'A' }], statusMap, wide: false })
  assert.equal(walk(rail, node => hasClass(node, 'bt-row-status')).length, 0)

  const herdr = { id: 'herdr-bot', name: 'Herdr Bot', createdAt: 10, model: 'local-herdr-t4/default' }
  const withHerdr = expand(TeamSidebar({
    wide: true,
    actions: baseActions(),
    useSidebarPref: pick => pick('open'),
    useRoster: pick => pick({
      mainBotId: 'chief', mainBotIds: ['chief'],
      bots: [bots[0], bots[1], bots[2], herdr], rooms: [], agents: [], sections: [{ id: 'sec-a', name: 'A' }],
      byId: Object.fromEntries([bots[0], bots[1], bots[2], herdr].map(bot => [bot.id, bot])),
      roomsById: {}, agentsById: {}, exchangeTurns: {}, inbox: { count: 0, items: [] }, prefs: {}, ready: true,
    }),
    useUi: pick => pick({ unread: {} }),
    useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {} }),
    useBotCompletions: pick => pick({}),
    useUpdate: () => ({}),
    useSessionStatus: pick => pick(statusMap),
    useSessionRetainInfo: (_id, pick) => pick({}),
    useActivity: pick => pick({}),
    useWork: pick => pick({ waiting: {}, rooms: {}, approvals: [] }),
  }))
  assert.equal(entryIds(withHerdr).includes('herdr-bot'), true)
  const herdrRow = walk(withHerdr, node => node.props?.['data-bot-id'] === 'herdr-bot' && hasClass(node, 'bt-row'))[0]
  assert.ok(herdrRow)
  assert.equal(walk(herdrRow, node => hasClass(node, 'bt-row-status')).length, 1, 'wide Herdr rows use the lite status dot')
  assert.equal(walk(herdrRow, node => hasClass(node, 'bt-mark')).length, 0, 'wide Herdr rows have no avatar')
})

test('pinned drag reorder still uses the saved order rather than the active-first display order', () => {
  const pins = []
  const bots = [
    { id: 'chief', name: 'Chief', createdAt: 99 },
    { id: 'p-idle', name: 'Pinned Idle', pinned: true, pinOrder: 0, createdAt: 3 },
    { id: 'p-active', name: 'Pinned Active', pinned: true, pinOrder: 1, createdAt: 2 },
  ]
  const statusMap = new Map([['p-active', { running: true }]])
  const tree = renderSidebar({ bots, statusMap, actions: { reorderPinned: payload => pins.push(payload) } })
  assert.deepEqual(entryIds(tree), ['p-active', 'p-idle'])
  const rowOf = id => walk(tree, node => node.props?.['data-bot-id'] === id && hasClass(node, 'bt-row'))[0]
  // Drag p-idle after p-active: this is a valid move only against the saved order
  // [p-idle, p-active]; the active-first display order would treat it as a no-op.
  rowOf('p-idle').props.onDragStart(dragEvent(10))
  rowOf('p-active').props.onDragOver(dragEvent(35, 0, 40))
  rowOf('p-active').props.onDrop(dragEvent(35, 0, 40))
  assert.deepEqual(JSON.parse(JSON.stringify(pins)), [
    { moveId: 'p-idle', targetId: 'p-active', position: 'after', sectionId: null, baseOrder: ['p-idle', 'p-active'] },
  ])
})
