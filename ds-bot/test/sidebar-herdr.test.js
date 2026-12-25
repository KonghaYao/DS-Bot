import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const { outputFiles } = await build({
  stdin: { contents: "export { TeamSidebar, herdrSyncStatus, isHerdrBot, herdrMachineOf } from './src/client/sidebar.js'", resolveDir: PLUGIN },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

// A minimal React with stable hook slots for TeamSidebar's own hooks; expanded child
// components run without slots, as in sidebar-approval-status.test.js.
const slots = []
let slotIndex = 0
let collecting = false
let rerender = () => {}
const react = {
  createContext: (initial) => { const ctx = { value: initial }; ctx.Provider = ({ value, children }) => { ctx.value = value; return children }; return ctx },
  useContext: ctx => ctx.value,
  useCallback: fn => fn,
  useSyncExternalStore: (_sub, getSnapshot) => getSnapshot(),
  createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  Fragment: Symbol('Fragment'),
  useEffect() {}, useLayoutEffect() {},
  useState: (initial) => {
    if (!collecting) return [typeof initial === 'function' ? initial() : initial, () => {}]
    const i = slotIndex++
    if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
    return [slots[i], (next) => {
      const value = typeof next === 'function' ? next(slots[i]) : next
      if (Object.is(slots[i], value)) return
      slots[i] = value
      rerender()
    }]
  },
  useMemo: make => make(),
  useRef: (current) => {
    if (!collecting) return { current }
    const i = slotIndex++
    if (!(i in slots)) slots[i] = { current }
    return slots[i]
  },
  useId: () => 'id',
}
let fetchMock = async () => ({ ok: true, json: async () => ({ tasks: [] }) })
const module = { exports: {} }
runInNewContext(outputFiles[0].text, {
  module, exports: module.exports, console, setTimeout, clearTimeout,
  window: { innerWidth: 1280, addEventListener() {}, removeEventListener() {} },
  document: { body: {}, documentElement: { hasAttribute: () => false }, querySelector: () => null, addEventListener() {}, removeEventListener() {} },
  fetch: (...args) => fetchMock(...args),
  URLSearchParams, AbortController, navigator: { onLine: true },
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : {}),
})
const { TeamSidebar, herdrSyncStatus, isHerdrBot, herdrMachineOf } = module.exports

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
const textOf = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children)
}
const settle = () => new Promise(resolve => setImmediate(resolve))

function sidebar({
  bots = [],
  rooms = [],
  sections = [],
  rosterExtra = {},
  wide = true,
  readOnly = false,
  actions = {},
  statusMap = new Map(),
  completions = {},
  unread = {},
} = {}) {
  slots.length = 0
  slotIndex = 0
  const calls = []
  const record = name => (...args) => { calls.push([name, ...args]) }
  const allActions = {
    openSession: record('openSession'),
    openAgent: record('openAgent'),
    openAgentSession: record('openAgentSession'),
    newAgentSession: record('newAgentSession'),
    openMenu: record('openMenu'),
    openPalette: record('openPalette'),
    openNewChat: record('openNewChat'),
    toggleSidebar: record('toggleSidebar'),
    clearUnread: record('clearUnread'),
    saveSection: record('saveSection'),
    beginSectionRename: record('beginSectionRename'),
    endSectionRename: record('endSectionRename'),
    reportError: record('reportError'),
    toggleLeftHidden: record('toggleLeftHidden'),
    setLeftDrawer: record('setLeftDrawer'),
    openInbox: record('openInbox'),
    syncHerdr: record('syncHerdr'),
    ...actions,
  }
  const byId = Object.fromEntries(bots.flatMap(bot => [[bot.id, bot], ...(bot.sessionId ? [[bot.sessionId, bot]] : [])]))
  const roomsById = Object.fromEntries(rooms.flatMap(room => [[room.id, room], ...(room.sessionId ? [[room.sessionId, room]] : [])]))
  const roster = {
    bots, rooms, agents: [], sections, byId, roomsById, agentsById: {},
    exchangeTurns: {}, ready: true,
    ...(readOnly ? { readOnly: 'held by another window' } : {}),
    ...rosterExtra,
  }
  const props = {
    actions: allActions,
    useSidebarPref: () => (wide ? 'open' : 'rail'),
    useRoster: pick => pick(roster),
    useUi: pick => pick({ unread }),
    useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {} }),
    useBotCompletions: pick => pick(completions),
    useUpdate: () => ({}),
    useSessionStatus: pick => pick(statusMap),
    useSessionRetainInfo: (_id, pick) => pick({}),
    useActivity: pick => pick({}),
    useWork: pick => pick({ waiting: {}, rooms: {}, approvals: [] }),
  }
  let tree = null
  const render = () => {
    slotIndex = 0
    collecting = true
    let raw
    try {
      raw = TeamSidebar(props)
    } finally {
      collecting = false
    }
    tree = expand(raw)
  }
  rerender = render
  render()
  return {
    get tree() { return tree },
    actions: allActions,
    calls,
    roster,
    rerender: render,
  }
}

const herd = (id, extra = {}) => ({
  id,
  name: id,
  createdAt: 2,
  model: 'local-herdr-t4/default',
  herdr: { agent: 'peri', address: 't4', route: 'local-herdr-t4', cwd: '/w', where: '' },
  ...extra,
})
const groupHead = (tree, name) => walk(tree, node => node.type === 'button'
  && hasClass(node, 'bt-herdr-group-head') && textOf(node).startsWith(`${name} (`))[0]
const groupOf = (tree, name) => walk(tree, node => hasClass(node, 'bt-herdr-group')
  && walk(node, child => child.type === 'button' && hasClass(child, 'bt-herdr-group-head')
    && textOf(child).startsWith(`${name} (`)).length > 0)[0]
const groupNames = tree => walk(tree, node => node.type === 'button' && hasClass(node, 'bt-herdr-group-head'))
  .map(node => textOf(node).replace(/ \(\d+\)$/u, ''))
const herdrToggle = tree => walk(tree, node => node.type === 'button' && hasClass(node, 'bt-herdr-toggle'))[0]
const herdrBody = tree => walk(tree, node => hasClass(node, 'bt-herdr-body'))[0]
const openWideHerdr = view => { herdrToggle(view.tree).props.onClick(); return view.tree }

test('isHerdrBot reads the model or applied model route', () => {
  assert.equal(isHerdrBot({ model: 'local-herdr-t4/default' }), true)
  assert.equal(isHerdrBot({ appliedModel: 'local-herdr-pclab2-t1n/default' }), true)
  assert.equal(isHerdrBot({ model: 'ds/flash' }), false)
  assert.equal(isHerdrBot({}), false)
})

test('herdrSyncStatus turns host answers into readable status lines', () => {
  const ok = herdrSyncStatus({ ok: true, live: 2, created: ['a', 'b'], updated: ['c'], rebound: ['d'], unchanged: 1, failed: [] })
  assert.equal(ok.tone, 'ok')
  assert.equal(ok.text, 'Synced 2 new, 2 updated')
  assert.equal(ok.detail, '')
  const wrapped = herdrSyncStatus({ ok: true, value: { ok: true, live: 1, created: ['x'], updated: [], rebound: [], failed: [] } })
  assert.equal(wrapped.text, 'Synced 1 new, 0 updated')
  const partial = herdrSyncStatus({ ok: true, live: 2, created: ['a'], updated: [], rebound: [], failed: [{ address: 't4', error: 'no terminal' }] })
  assert.equal(partial.tone, 'warn')
  assert.equal(partial.text, 'Synced 1 new, 0 updated, 1 failed')
  assert.equal(partial.detail, 't4: no terminal')
  const failed = herdrSyncStatus({ ok: true, live: 1, created: [], updated: [], rebound: [], failed: [{ address: 't4', error: 'no terminal' }] })
  assert.equal(failed.tone, 'bad')
  assert.equal(failed.text, 'Server sync failed: t4: no terminal')
  const refused = herdrSyncStatus({ ok: false, error: { message: 'daemon offline' } })
  assert.equal(refused.tone, 'bad')
  assert.match(refused.text, /daemon offline/)
  const empty = herdrSyncStatus({ ok: true, live: 0, created: [], updated: [], rebound: [], failed: [] })
  assert.equal(empty.tone, 'idle')
  assert.equal(empty.text, 'No live server agents found')
})

test('the Herdr entry sits between the Main Bot and the ungrouped list, holding only herdr Bots', () => {
  const bots = [
    { id: 'chief', name: 'Chief', createdAt: 1 },
    { id: 'writer', name: 'Writer', createdAt: 2, model: 'ds/flash', sectionId: 'sec-1' },
    herd('peri', { sectionId: 'sec-1' }),
  ]
  const rosterExtra = { mainBotId: 'chief', mainBotIds: ['chief'] }
  const view = sidebar({ bots, sections: [{ id: 'sec-1', name: 'Review' }], rosterExtra })
  const [herdr] = walk(view.tree, node => hasClass(node, 'bt-herdr'))
  assert.ok(herdr, 'the Herdr entry renders')
  assert.equal(herdr.props['data-open'], undefined, 'wide Herdr starts collapsed as a single row')
  assert.equal(textOf(walk(herdr, node => hasClass(node, 'bt-herdr-count'))[0]), '1')
  const toggle = herdrToggle(view.tree)
  assert.equal(toggle.props['aria-label'], 'Servers')
  assert.equal(toggle.props['aria-expanded'], false)
  assert.equal(herdrBody(view.tree).props['aria-hidden'], true)
  assert.equal(herdrBody(view.tree).props.inert, true)
  const [sync] = walk(herdr, node => node.type === 'button' && hasClass(node, 'bt-herdr-sync'))
  assert.equal(sync.props['aria-label'], 'Sync Herdr')
  assert.equal(sync.props.disabled, false)
  assert.equal(textOf(sync), 'Sync Herdr')

  toggle.props.onClick()
  assert.equal(herdrToggle(view.tree).props['aria-expanded'], true)
  assert.equal(walk(view.tree, node => hasClass(node, 'bt-herdr'))[0].props['data-open'], true)
  assert.equal(herdrBody(view.tree).props['aria-hidden'], undefined)
  assert.equal(herdrBody(view.tree).props.inert, undefined)
  const entries = walk(view.tree, node => node.props?.['data-bot-id'] !== undefined)
  assert.deepEqual(entries.map(node => node.props['data-bot-id']).sort(), ['chief', 'peri', 'writer'])

  // The herdr Bot is under the Herdr entry only; the section keeps its own Bot and count.
  const openedHerdr = walk(view.tree, node => hasClass(node, 'bt-herdr'))[0]
  assert.equal(walk(openedHerdr, node => node.props?.['data-bot-id'] === 'peri').length, 1)
  const [section] = walk(view.tree, node => hasClass(node, 'bt-sec'))
  assert.equal(walk(section, node => node.props?.['data-bot-id'] === 'peri').length, 0)
  assert.equal(walk(section, node => node.props?.['data-bot-id'] === 'writer').length, 1)
  assert.equal(textOf(walk(section, node => hasClass(node, 'bt-sec-count'))[0]), '1')

  const periRow = walk(openedHerdr, node => node.props?.['data-bot-id'] === 'peri')[0]
  periRow.props.onClick()
  assert.deepEqual(view.calls, [['openSession', 'peri']])
})

test('the Herdr entry folds and unfolds, and stays visible with no herdr Bots', () => {
  const view = sidebar({ bots: [{ id: 'chief', name: 'Chief', createdAt: 1 }], rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] } })
  const toggle = () => herdrToggle(view.tree)
  const body = () => herdrBody(view.tree)
  assert.equal(toggle().props['aria-expanded'], false)
  assert.equal(body().props['aria-hidden'], true)
  assert.equal(body().props.inert, true)
  toggle().props.onClick()
  assert.equal(toggle().props['aria-expanded'], true)
  assert.equal(body().props['aria-hidden'], undefined)
  assert.equal(body().props.inert, undefined)
  assert.match(textOf(view.tree), /No server bots yet/)
  toggle().props.onClick()
  assert.equal(toggle().props['aria-expanded'], false)
  assert.equal(body().props['aria-hidden'], true)
  assert.equal(body().props.inert, true)
})

test('Sync Herdr calls actions.syncHerdr, shows busy, and reports the answer', async () => {
  const pending = Promise.withResolvers()
  let syncCalls = 0
  const view = sidebar({
    bots: [{ id: 'chief', name: 'Chief', createdAt: 1 }],
    rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] },
    actions: { syncHerdr: () => { syncCalls += 1; return pending.promise } },
  })
  const sync = () => walk(view.tree, node => node.type === 'button' && hasClass(node, 'bt-herdr-sync'))[0]
  assert.equal(herdrToggle(view.tree).props['aria-expanded'], false)
  sync().props.onClick()
  assert.equal(herdrToggle(view.tree).props['aria-expanded'], true, 'Sync auto-expands the collapsed Herdr entry')
  assert.equal(sync().props.disabled, true)
  assert.equal(sync().props['aria-label'], 'Syncing…')
  assert.equal(textOf(sync()), 'Syncing…')
  await Promise.resolve()
  assert.equal(syncCalls, 1)
  // A second click while busy is ignored.
  sync().props.onClick()
  assert.equal(syncCalls, 1)

  pending.resolve({ ok: true, live: 2, created: ['a', 'b'], updated: ['c'], rebound: [], unchanged: 0, failed: [] })
  await settle()
  assert.equal(sync().props.disabled, false)
  assert.equal(textOf(sync()), 'Sync Herdr')
  const body = herdrBody(view.tree)
  assert.equal(walk(body, node => hasClass(node, 'bt-herdr-status')).length, 1, 'status line lives inside the collapsible body')
  const [status] = walk(view.tree, node => hasClass(node, 'bt-herdr-status'))
  assert.equal(status.props.role, 'status')
  assert.equal(textOf(status), 'Synced 2 new, 1 updated')
  herdrToggle(view.tree).props.onClick()
  assert.equal(herdrToggle(view.tree).props['aria-expanded'], false)
  assert.equal(herdrBody(view.tree).props['aria-hidden'], true)
  assert.equal(walk(herdrBody(view.tree), node => hasClass(node, 'bt-herdr-status')).length, 1)
})

test('Sync Herdr shows the empty scan, partial failure, refusal, and thrown errors', async () => {
  const results = [
    { result: { ok: true, live: 0, created: [], updated: [], rebound: [], failed: [] }, role: 'status', text: 'No live server agents found' },
    { result: { ok: true, live: 2, created: ['a'], updated: [], rebound: [], failed: [{ address: 't4', error: 'no terminal' }] }, role: 'alert', text: 'Synced 1 new, 0 updated, 1 failed', detail: 't4: no terminal' },
    { result: { ok: false, error: { message: 'sync refused' } }, role: 'alert', text: 'Server sync failed: sync refused' },
    { error: new Error('daemon offline'), role: 'alert', text: 'Server sync failed: daemon offline' },
  ]
  for (const item of results) {
    const view = sidebar({
      bots: [{ id: 'chief', name: 'Chief', createdAt: 1 }],
      rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] },
      actions: {
        syncHerdr: () => (item.error ? Promise.reject(item.error) : Promise.resolve(item.result)),
      },
    })
    const sync = walk(view.tree, node => node.type === 'button' && hasClass(node, 'bt-herdr-sync'))[0]
    sync.props.onClick()
    await settle()
    const [status] = walk(view.tree, node => hasClass(node, 'bt-herdr-status'))
    assert.ok(status, `a status line for ${item.text}`)
    assert.equal(status.props.role, item.role)
    assert.equal(textOf(walk(status, node => hasClass(node, 'bt-herdr-status-text'))[0]), item.text)
    if (item.detail) assert.equal(textOf(walk(status, node => hasClass(node, 'bt-herdr-status-detail'))[0]), item.detail)
  }
})

test('Herdr machine groups sort alert > working > idle with stable ties', () => {
  const h1 = herd('h1', { createdAt: 20 })
  const h2 = herd('h2', { createdAt: 10 })
  const h3 = herd('h3', { createdAt: 5 })
  const view = sidebar({
    bots: [{ id: 'chief', name: 'Chief', createdAt: 1 }, h1, h2, h3],
    rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] },
    statusMap: new Map([['h2', { running: true }]]),
  })
  openWideHerdr(view)
  const body = herdrBody(view.tree)
  const ids = walk(body, node => node.type === 'button' && node.props?.['data-bot-id'] !== undefined && hasClass(node, 'bt-row'))
    .map(node => node.props['data-bot-id'])
  assert.deepEqual(ids, ['h2', 'h1', 'h3'], 'a running Herdr Bot moves above idle ones and ties keep their order')
})

test('herdr-live drives live Servers status dots and machine-group sorting', async () => {
  const originalSubscribe = react.useSyncExternalStore
  const originalFetch = fetchMock
  let unsubscribe = null
  react.useSyncExternalStore = (subscribe, getSnapshot) => {
    if (subscribe.name === 'subscribeBotTasks' && unsubscribe === null) unsubscribe = subscribe(() => {})
    return getSnapshot()
  }
  const live = {
    available: true,
    machines: [{ name: '', state: 'ready' }],
    terminals: [
      { route: 'local-herdr-t1', address: 't1', agent: 'peri', where: '', cwd: '/w', status: 'idle', turn: 1, name: 't1' },
      { route: 'local-herdr-t2', address: 't2', agent: 'peri', where: '', cwd: '/w', status: 'working', turn: 1, name: 't2' },
      { route: 'local-herdr-t3', address: 't3', agent: 'peri', where: '', cwd: '/w', status: 'blocked', turn: 1, name: 't3' },
    ],
  }
  const endpoints = []
  fetchMock = async (url, init) => {
    if (url === 'api/bot') {
      const body = JSON.parse(init?.body ?? '{}')
      endpoints.push(body.endpoint)
      if (body.endpoint === 'herdr-live') return { ok: true, json: async () => ({ ok: true, value: live }) }
    }
    return { ok: true, json: async () => ({ tasks: [] }) }
  }
  try {
    const bots = [
      { id: 'chief', name: 'Chief', createdAt: 1 },
      herd('t1-bot', { createdAt: 5, herdr: { agent: 'peri', address: 't1', route: 'local-herdr-t1', cwd: '/w', where: '' } }),
      herd('t2-bot', { createdAt: 4, herdr: { agent: 'peri', address: 't2', route: 'local-herdr-t2', cwd: '/w', where: '' } }),
      herd('t3-bot', { createdAt: 3, herdr: { agent: 'peri', address: 't3', route: 'local-herdr-t3', cwd: '/w', where: '' } }),
    ]
    const view = sidebar({ bots, rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] } })
    openWideHerdr(view)
    for (let i = 0; i < 8; i += 1) await settle()
    view.rerender()
    assert.ok(endpoints.includes('herdr-live'), 'the sidebar polls herdr-live')
    const body = herdrBody(view.tree)
    const rows = walk(body, node => node.type === 'button' && hasClass(node, 'bt-row') && node.props?.['data-bot-id'] !== undefined)
    assert.deepEqual(rows.map(node => node.props['data-bot-id']), ['t3-bot', 't2-bot', 't1-bot'])
    const kindOf = id => walk(rows.find(node => node.props['data-bot-id'] === id), node => hasClass(node, 'bt-row-status'))[0]?.props['data-kind']
    assert.equal(kindOf('t3-bot'), 'alert')
    assert.equal(kindOf('t2-bot'), 'working')
    assert.equal(kindOf('t1-bot'), 'idle')
    assert.equal(walk(rows.find(node => node.props['data-bot-id'] === 't2-bot'), node => hasClass(node, 'bt-mark')).length, 0, 'wide Herdr row keeps no avatar')
    assert.match(rows.find(node => node.props['data-bot-id'] === 't2-bot').props['aria-label'], /Working/)
  } finally {
    unsubscribe?.()
    unsubscribe = null
    react.useSyncExternalStore = originalSubscribe
    fetchMock = originalFetch
  }
})

test('herdr-live merges with Bot status, falls back to address, and degrades silently when absent', async () => {
  const originalSubscribe = react.useSyncExternalStore
  const originalFetch = fetchMock
  let unsubscribe = null
  react.useSyncExternalStore = (subscribe, getSnapshot) => {
    if (subscribe.name === 'subscribeBotTasks' && unsubscribe === null) unsubscribe = subscribe(() => {})
    return getSnapshot()
  }
  const bots = [
    { id: 'chief', name: 'Chief', createdAt: 1 },
    herd('by-address', { createdAt: 5, model: 'local-herdr-other/default', herdr: { agent: 'peri', address: 't1', route: 'local-herdr-t1', cwd: '/w', where: '' } }),
    herd('alerted', { createdAt: 4, model: 'local-herdr-t2/default', herdr: { agent: 'peri', address: 't2', route: 'local-herdr-t2', cwd: '/w', where: '' } }),
  ]
  const live = {
    available: true,
    machines: [],
    terminals: [
      { route: 'local-herdr-t1', address: 't1', status: 'working' },
      { route: 'local-herdr-t2', address: 't2', status: 'error' },
    ],
  }
  let mode = 'ok'
  fetchMock = async (url, init) => {
    if (url === 'api/bot') {
      const body = JSON.parse(init?.body ?? '{}')
      if (body.endpoint === 'herdr-live') {
        if (mode === 'missing') return { ok: true, json: async () => ({ ok: false, error: { code: 'bot/not-found', message: 'unknown endpoint' } }) }
        return { ok: true, json: async () => ({ ok: true, value: live }) }
      }
    }
    return { ok: true, json: async () => ({ tasks: [] }) }
  }
  try {
    let view = sidebar({
      bots,
      rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] },
      statusMap: new Map([['alerted', { running: true }]]),
    })
    openWideHerdr(view)
    for (let i = 0; i < 8; i += 1) await settle()
    view.rerender()
    const kindOf = (v, id) => walk(herdrBody(v.tree), node => node.type === 'button' && node.props?.['data-bot-id'] === id)
      .flatMap(row => walk(row, child => hasClass(child, 'bt-row-status')))[0]?.props['data-kind']
    assert.equal(kindOf(view, 'by-address'), 'working', 'address matching works when the model route differs')
    assert.equal(kindOf(view, 'alerted'), 'alert', 'a blocked terminal wins over a running DS-Bot session')

    // Unsubscribe resets the live snapshot, then a missing endpoint (host not restarted yet)
    // stays silent and falls back to the Bot's own DS-Bot status.
    unsubscribe?.()
    unsubscribe = null
    mode = 'missing'
    view = sidebar({
      bots,
      rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] },
      statusMap: new Map([['alerted', { running: true }]]),
    })
    openWideHerdr(view)
    for (let i = 0; i < 8; i += 1) await settle()
    view.rerender()
    assert.equal(kindOf(view, 'by-address'), 'idle', 'without herdr-live an idle Herdr Bot stays idle')
    assert.equal(kindOf(view, 'alerted'), 'working', 'DS-Bot running still shows when herdr-live is absent')
  } finally {
    unsubscribe?.()
    unsubscribe = null
    react.useSyncExternalStore = originalSubscribe
    fetchMock = originalFetch
  }
})

test('the read-only sidebar disables Sync Herdr', () => {
  const view = sidebar({
    bots: [{ id: 'chief', name: 'Chief', createdAt: 1 }],
    rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] },
    readOnly: true,
  })
  const [sync] = walk(view.tree, node => node.type === 'button' && hasClass(node, 'bt-herdr-sync'))
  assert.equal(sync.props.disabled, true)
  assert.equal(sync.props.title, 'Read-only')
  sync.props.onClick()
  assert.equal(view.calls.length, 0)
  assert.equal(herdrToggle(view.tree).props['aria-expanded'], false, 'read-only Sync never expands Herdr')
})

test('the rail Herdr icon unfolds the herdr Bots and the Sync button', async () => {
  const view = sidebar({
    wide: false,
    bots: [
      { id: 'chief', name: 'Chief', createdAt: 1 },
      { id: 'writer', name: 'Writer', createdAt: 2, model: 'ds/flash' },
      herd('peri'),
    ],
    rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] },
    actions: { syncHerdr: () => Promise.resolve({ ok: true, live: 1, created: ['x'], updated: [], rebound: [], failed: [] }) },
  })
  const toggle = () => walk(view.tree, node => node.type === 'button' && hasClass(node, 'bt-rail-herdr-toggle'))[0]
  assert.equal(toggle().props['aria-label'], 'Servers')
  assert.equal(toggle().props['aria-expanded'], false)
  assert.equal(textOf(walk(view.tree, node => hasClass(node, 'bt-rail-herdr-count'))[0]), '1')
  // Folded: the herdr Bot is not in the regular rail list either.
  assert.equal(walk(view.tree, node => node.props?.['data-bot-id'] === 'peri').length, 0)

  toggle().props.onClick()
  assert.equal(toggle().props['aria-expanded'], true)
  const [body] = walk(view.tree, node => hasClass(node, 'bt-rail-herdr-body'))
  assert.ok(body)
  assert.equal(walk(body, node => node.props?.['data-bot-id'] === 'peri').length, 1)
  const railRow = walk(body, node => node.type === 'button' && node.props?.['data-bot-id'] === 'peri')[0]
  const railMarks = walk(railRow, node => hasClass(node, 'bt-mark') && node.props?.style?.width !== undefined)
  assert.ok(railMarks.length > 0)
  assert.ok(railMarks.every(node => node.props.style.width === 44 && node.props.style.height === 44), 'rail Herdr row keeps the 44px avatar')
  const sync = walk(body, node => node.type === 'button' && hasClass(node, 'bt-rail-herdr-sync'))[0]
  assert.ok(sync)
  assert.equal(sync.props['aria-label'], 'Sync Herdr')
  assert.equal(sync.props.disabled, false)

  sync.props.onClick()
  await settle()
  const [status] = walk(view.tree, node => hasClass(node, 'bt-rail-herdr-status'))
  assert.ok(status)
  assert.equal(textOf(status), 'Synced 1 new, 0 updated')
})

test('the read-only rail keeps its Sync button disabled too', () => {
  const view = sidebar({
    wide: false,
    bots: [herd('peri')],
    rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] },
    readOnly: true,
  })
  walk(view.tree, node => node.type === 'button' && hasClass(node, 'bt-rail-herdr-toggle'))[0].props.onClick()
  const [sync] = walk(view.tree, node => node.type === 'button' && hasClass(node, 'bt-rail-herdr-sync'))
  assert.equal(sync.props.disabled, true)
  assert.equal(sync.props.title, 'Read-only')
})

test('herdrMachineOf reads metadata, falls back to the route slug, and defaults to Local', () => {
  assert.equal(herdrMachineOf({ herdr: { address: 't4' } }), '')
  assert.equal(herdrMachineOf({ herdr: { address: 'pclab2/t1n' } }), 'pclab2')
  assert.equal(herdrMachineOf({ herdr: { address: 'kk/t1d' } }), 'kk')
  assert.equal(herdrMachineOf({ model: 'local-herdr-pclab2-t1n/default' }), 'pclab2')
  assert.equal(herdrMachineOf({ appliedModel: 'local-herdr-webots-t2d/default' }), 'webots')
  assert.equal(herdrMachineOf({ model: 'local-herdr-t4/default' }), '')
  assert.equal(herdrMachineOf({}), '')
})

test('the Herdr entry groups Bots by machine, Local first then remote names', () => {
  const bots = [
    { id: 'chief', name: 'Chief', createdAt: 1 },
    herd('local-a', { createdAt: 9, herdr: { agent: 'peri', address: 't4', route: 'local-herdr-t4', cwd: '/w', where: '' } }),
    herd('kk-b', { createdAt: 8, model: 'local-herdr-kk-t2d/default', herdr: { agent: 'peri', address: 'kk/t2d', route: 'local-herdr-kk-t2d', cwd: '/w', where: '' } }),
    herd('pclab-a', { createdAt: 7, model: 'local-herdr-pclab2-t1n/default', herdr: { agent: 'peri', address: 'pclab2/t1n', route: 'local-herdr-pclab2-t1n', cwd: '/w', where: '' } }),
    herd('local-b', { createdAt: 6, herdr: { agent: 'peri', address: 't9', route: 'local-herdr-t9', cwd: '/w', where: '' } }),
    herd('kk-a', { createdAt: 5, model: 'local-herdr-kk-t1d/default', herdr: { agent: 'peri', address: 'kk/t1d', route: 'local-herdr-kk-t1d', cwd: '/w', where: '' } }),
    herd('webots-a', { createdAt: 4, model: 'local-herdr-webots-t3/default', herdr: { agent: 'peri', address: 'webots/t3', route: 'local-herdr-webots-t3', cwd: '/w', where: '' } }),
  ]
  const view = sidebar({ bots, rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] } })
  openWideHerdr(view)
  const [herdr] = walk(view.tree, node => hasClass(node, 'bt-herdr'))
  assert.equal(textOf(walk(herdr, node => hasClass(node, 'bt-herdr-count'))[0]), '6')
  assert.deepEqual(groupNames(herdr), ['Local', 'kk', 'pclab2', 'webots'])
  assert.deepEqual(
    walk(groupOf(herdr, 'Local'), node => node.props?.['data-bot-id'] !== undefined).map(node => node.props['data-bot-id']),
    ['local-a', 'local-b'],
  )
  assert.deepEqual(
    walk(groupOf(herdr, 'kk'), node => node.props?.['data-bot-id'] !== undefined).map(node => node.props['data-bot-id']),
    ['kk-b', 'kk-a'],
  )
  assert.equal(textOf(groupHead(herdr, 'kk')), 'kk (2)')
  assert.equal(textOf(groupHead(herdr, 'pclab2')), 'pclab2 (1)')
  assert.equal(walk(groupOf(herdr, 'webots'), node => node.props?.['data-bot-id'] === 'webots-a').length, 1)
})

test('legacy herdr Bots without metadata group by their route slug', () => {
  const bots = [
    { id: 'chief', name: 'Chief', createdAt: 1 },
    { id: 'old-local', name: 'old-local', createdAt: 5, model: 'local-herdr-t4/default' },
    { id: 'old-remote', name: 'old-remote', createdAt: 4, model: 'local-herdr-pclab2-t1n/default' },
  ]
  const view = sidebar({ bots, rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] } })
  openWideHerdr(view)
  const [herdr] = walk(view.tree, node => hasClass(node, 'bt-herdr'))
  assert.deepEqual(groupNames(herdr), ['Local', 'pclab2'])
  assert.equal(walk(groupOf(herdr, 'Local'), node => node.props?.['data-bot-id'] === 'old-local').length, 1)
  assert.equal(walk(groupOf(herdr, 'pclab2'), node => node.props?.['data-bot-id'] === 'old-remote').length, 1)
})

test('machine groups fold and unfold independently, remembered on TeamSidebar', () => {
  const bots = [
    { id: 'chief', name: 'Chief', createdAt: 1 },
    herd('local-a', { createdAt: 4 }),
    herd('pclab-a', { createdAt: 3, model: 'local-herdr-pclab2-t1n/default', herdr: { agent: 'peri', address: 'pclab2/t1n', route: 'local-herdr-pclab2-t1n', cwd: '/w', where: '' } }),
    herd('kk-a', { createdAt: 2, model: 'local-herdr-kk-t1d/default', herdr: { agent: 'peri', address: 'kk/t1d', route: 'local-herdr-kk-t1d', cwd: '/w', where: '' } }),
  ]
  const view = sidebar({ bots, rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] } })
  openWideHerdr(view)
  const head = name => walk(groupOf(view.tree, name), node => node.type === 'button' && hasClass(node, 'bt-herdr-group-head'))[0]
  const botCount = name => walk(groupOf(view.tree, name), node => node.props?.['data-bot-id'] !== undefined).length
  assert.equal(head('pclab2').props['aria-expanded'], true)
  assert.equal(botCount('pclab2'), 1)
  head('pclab2').props.onClick()
  assert.equal(head('pclab2').props['aria-expanded'], false)
  assert.equal(botCount('pclab2'), 0)
  assert.equal(botCount('Local'), 1)
  assert.equal(botCount('kk'), 1)
  // Folding the whole Herdr entry and reopening keeps each machine's fold.
  const entryToggle = () => walk(view.tree, node => node.type === 'button' && hasClass(node, 'bt-herdr-toggle'))[0]
  entryToggle().props.onClick()
  entryToggle().props.onClick()
  assert.equal(head('pclab2').props['aria-expanded'], false)
  assert.equal(botCount('pclab2'), 0)
  head('pclab2').props.onClick()
  assert.equal(head('pclab2').props['aria-expanded'], true)
  assert.equal(botCount('pclab2'), 1)
})

test('the rail shows machine groups and lets each group fold', () => {
  const view = sidebar({
    wide: false,
    bots: [
      { id: 'chief', name: 'Chief', createdAt: 1 },
      herd('local-a', { createdAt: 5 }),
      herd('pclab-a', { createdAt: 4, model: 'local-herdr-pclab2-t1n/default', herdr: { agent: 'peri', address: 'pclab2/t1n', route: 'local-herdr-pclab2-t1n', cwd: '/w', where: '' } }),
      herd('kk-a', { createdAt: 3, model: 'local-herdr-kk-t1d/default', herdr: { agent: 'peri', address: 'kk/t1d', route: 'local-herdr-kk-t1d', cwd: '/w', where: '' } }),
    ],
    rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] },
  })
  walk(view.tree, node => node.type === 'button' && hasClass(node, 'bt-rail-herdr-toggle'))[0].props.onClick()
  const [body] = walk(view.tree, node => hasClass(node, 'bt-rail-herdr-body'))
  assert.deepEqual(groupNames(body), ['Local', 'kk', 'pclab2'])
  const head = name => walk(groupOf(view.tree, name), node => node.type === 'button' && hasClass(node, 'bt-herdr-group-head'))[0]
  assert.equal(head('kk').props['aria-expanded'], true)
  assert.equal(walk(body, node => node.props?.['data-bot-id'] === 'kk-a').length, 1)
  head('kk').props.onClick()
  assert.equal(head('kk').props['aria-expanded'], false)
  assert.equal(walk(view.tree, node => node.props?.['data-bot-id'] === 'kk-a').length, 0)
  assert.equal(walk(view.tree, node => node.props?.['data-bot-id'] === 'local-a').length, 1)
  assert.equal(walk(body, node => node.type === 'button' && hasClass(node, 'bt-rail-herdr-sync')).length, 1)
})

test('Herdr, grouped, and ungrouped Bot rows drag with the agent mention MIME payload', () => {
  const bots = [
    { id: 'chief', name: 'Chief', createdAt: 1 },
    { id: 'writer', name: 'Writer', createdAt: 2, model: 'ds/flash', sectionId: 'sec-1' },
    herd('peri', { sectionId: 'sec-1' }),
    herd('kk-bot', { createdAt: 3, model: 'local-herdr-kk-t2d/default', herdr: { agent: 'peri', address: 'kk/t2d', route: 'local-herdr-kk-t2d', cwd: '/w', where: '' } }),
  ]
  const view = sidebar({ bots, sections: [{ id: 'sec-1', name: 'Review' }], rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] } })
  openWideHerdr(view)
  const dragEvent = () => {
    const data = {}
    return {
      data,
      dataTransfer: { setData(k, v) { data[k] = v }, effectAllowed: '', dropEffect: '' },
      currentTarget: { getBoundingClientRect: () => ({ top: 0, height: 40 }) },
      preventDefault() {},
      stopPropagation() {},
    }
  }
  const row = id => walk(view.tree, node => node.props?.['data-bot-id'] === id && node.props?.onDragStart)[0]
  const [herdr] = walk(view.tree, node => hasClass(node, 'bt-herdr'))
  for (const id of ['peri', 'kk-bot']) {
    const node = walk(herdr, n => n.props?.['data-bot-id'] === id && n.props?.onDragStart)[0]
    assert.ok(node, `${id} row is draggable inside Herdr`)
    assert.equal(node.props.draggable, true)
    const event = dragEvent()
    node.props.onDragStart(event)
    assert.equal(event.dataTransfer.effectAllowed, 'copyMove')
    assert.equal(event.data['text/plain'], `@${id} `)
    assert.deepEqual(JSON.parse(event.data['application/x-dsb-agent-mention']), { id, name: id })
  }
  const tile = walk(view.tree, node => node.type === 'button' && hasClass(node, 'bt-tile'))[0]
  assert.ok(tile)
  assert.equal(walk(tile, node => hasClass(node, 'bt-mark')).length, 0, 'Main Bot block has no avatar')
  assert.equal(textOf(walk(tile, node => hasClass(node, 'bt-tile-name'))[0]), 'Chief')
  assert.equal(tile.props.draggable, true)
  const tileEvent = dragEvent()
  tile.props.onDragStart(tileEvent)
  assert.equal(tileEvent.data['text/plain'], '@Chief ')
  assert.deepEqual(JSON.parse(tileEvent.data['application/x-dsb-agent-mention']), { id: 'chief', name: 'Chief' })
  const writer = row('writer')
  assert.ok(writer, 'section Bot row is draggable')
  assert.equal(writer.props.draggable, true)
  const writerEvent = dragEvent()
  writer.props.onDragStart(writerEvent)
  assert.deepEqual(JSON.parse(writerEvent.data['application/x-dsb-agent-mention']), { id: 'writer', name: 'Writer' })
})

test('wide Herdr rows use the same lite status row as worker rows', () => {
  const bots = [
    { id: 'chief', name: 'Chief', createdAt: 1 },
    { id: 'writer', name: 'Writer', createdAt: 2, model: 'ds/flash', engine: 'local-codex-cli' },
    herd('peri', { name: 'code 2 · peri', engine: 'local-codex-cli' }),
  ]
  const view = sidebar({
    bots,
    rosterExtra: {
      mainBotId: 'chief',
      mainBotIds: ['chief'],
      botTails: { writer: { preview: 'Draft preview' }, peri: { preview: 'Herdr preview' } },
    },
    statusMap: new Map([['peri', { running: true }]]),
    unread: { peri: true },
  })
  openWideHerdr(view)
  const rowOf = id => walk(view.tree, node => node.type === 'button' && node.props?.['data-bot-id'] === id)[0]
  const marksOf = row => walk(row, node => hasClass(node, 'bt-mark') && node.props?.style?.width !== undefined)

  const herdrRow = rowOf('peri')
  assert.ok(herdrRow)
  assert.ok(hasClass(herdrRow, 'bt-row'))
  assert.equal(marksOf(herdrRow).length, 0, 'wide Herdr row has no Bot avatar')
  const herdrStatus = walk(herdrRow, node => hasClass(node, 'bt-row-status'))
  assert.equal(herdrStatus.length, 1)
  assert.equal(herdrStatus[0].props['data-kind'], 'working')
  assert.equal(walk(walk(herdrRow, node => hasClass(node, 'bt-row-name'))[0], node => hasClass(node, 'bt-row-status')).length, 1, 'status dot sits on the title line')
  assert.equal(walk(herdrRow, node => hasClass(node, 'bt-row-preview')).length, 1, 'Herdr rows keep the unified preview/status second line')
  assert.equal(walk(herdrRow, node => hasClass(node, 'bt-agent-badge')).length, 1, 'Herdr rows keep the engine badge like workers')
  assert.equal(walk(herdrRow, node => hasClass(node, 'bt-row-title')).length, 1)
  assert.equal(herdrRow.props['aria-label'], 'code 2 · peri, Working, Unread activity')
  assert.ok(herdrRow.props['data-status'])
  assert.equal(herdrRow.props.title, undefined, 'wide rows use hover nameIfCut like worker rows')
  assert.equal(typeof herdrRow.props.onMouseEnter, 'function')
  assert.equal(walk(herdrRow, node => hasClass(node, 'bt-badge-working')).length, 0, 'no avatar working badge on the lite row')
  assert.equal(walk(herdrRow, node => hasClass(node, 'bt-unread')).length, 1)

  // Click and drag-to-mention payload survive the unified row.
  herdrRow.props.onClick()
  assert.deepEqual(view.calls, [['openSession', 'peri']])
  assert.equal(herdrRow.props.draggable, true)
  const data = {}
  herdrRow.props.onDragStart({
    dataTransfer: { setData(k, v) { data[k] = v }, effectAllowed: '', dropEffect: '' },
    currentTarget: { getBoundingClientRect: () => ({ top: 0, height: 30 }) },
    preventDefault() {}, stopPropagation() {},
  })
  assert.equal(data['text/plain'], '@code 2 · peri ')
  assert.deepEqual(JSON.parse(data['application/x-dsb-agent-mention']), { id: 'peri', name: 'code 2 · peri' })

  // Normal worker rows keep the same lite structure.
  const writerRow = rowOf('writer')
  assert.ok(writerRow)
  assert.equal(marksOf(writerRow).length, 0, 'ordinary wide worker rows replace the Bot avatar with a status dot')
  const writerStatus = walk(writerRow, node => hasClass(node, 'bt-row-status'))
  assert.equal(writerStatus.length, 1)
  assert.equal(writerStatus[0].props['data-kind'], 'idle')
  assert.equal(walk(walk(writerRow, node => hasClass(node, 'bt-row-name'))[0], node => hasClass(node, 'bt-row-status')).length, 1, 'status dot sits on the title line')
  assert.equal(walk(writerRow, node => hasClass(node, 'bt-row-preview')).length, 1)
  assert.equal(walk(writerRow, node => hasClass(node, 'bt-agent-badge')).length, 1)
  assert.equal(writerRow.props.title, undefined)
  assert.equal(typeof writerRow.props.onMouseEnter, 'function')
})

test('read-only Herdr rows use lite CSS and the old Herdr overrides are gone', () => {
  const view = sidebar({
    bots: [
      { id: 'chief', name: 'Chief', createdAt: 1 },
      herd('peri', { name: 'code 2 · peri' }),
    ],
    rosterExtra: { mainBotId: 'chief', mainBotIds: ['chief'] },
    readOnly: true,
  })
  openWideHerdr(view)
  const herdrRow = walk(view.tree, node => node.type === 'button' && node.props?.['data-bot-id'] === 'peri')[0]
  assert.ok(herdrRow)
  assert.equal(herdrRow.props.draggable, undefined, 'read-only Herdr row is not draggable')
  assert.equal(walk(herdrRow, node => hasClass(node, 'bt-mark')).length, 0, 'read-only Herdr row also has no avatar')
  assert.equal(walk(herdrRow, node => hasClass(node, 'bt-row-status')).length, 1)
  assert.ok(herdrRow.props['aria-label'].startsWith('code 2 · peri'))

  const sidebarSrc = readFileSync(new URL('../src/client/sidebar.js', import.meta.url), 'utf8')
  assert.doesNotMatch(sidebarSrc, /\.bt-herdr \.bt-row\{/)
  assert.doesNotMatch(sidebarSrc, /\.bt-herdr \.bt-row-name\{/)
  assert.doesNotMatch(sidebarSrc, /\.bt-herdr \.bt-row-preview/)
  assert.doesNotMatch(sidebarSrc, /\.bt-herdr \.bt-unread\{/)
  assert.doesNotMatch(sidebarSrc, /\.bt-herdr \.bt-row \.bt-agent-badge/)
  assert.match(sidebarSrc, /\.bt-herdr-group\{/)
  assert.match(sidebarSrc, /\.bt-herdr-group-head\{/)
  assert.doesNotMatch(sidebarSrc, /\.bt-rail-herdr \.bt-row\{/)
  const stylesSrc = readFileSync(new URL('../src/client/styles.js', import.meta.url), 'utf8')
  assert.match(stylesSrc, /\.bt-rail \.bt-row\{[^}]*width:56px;height:56px/, 'rail rows keep the 56px box')
})


test('the New team entry renders in the wide and rail sidebars', () => {
  const bots = [{ id: 'chief', name: 'Chief', createdAt: 1 }]
  const rosterExtra = { mainBotId: 'chief', mainBotIds: ['chief'] }
  for (const wide of [true, false]) {
    const view = sidebar({ wide, bots, rosterExtra })
    const entry = walk(view.tree, node => node.type === 'button' && hasClass(node, 'bt-newteam'))[0]
    assert.ok(entry, `the ${wide ? 'wide' : 'rail'} sidebar has a New team entry`)
    assert.equal(entry.props['aria-label'], 'New team')
    assert.match(textOf(entry), /New team/)
    const list = walk(view.tree, node => hasClass(node, 'bt-list'))[0]
    const children = list.props.children.flat(Infinity).filter(child => child && typeof child === 'object')
    const newTeamIndex = children.findIndex(child => hasClass(child, 'bt-newteam'))
    assert.ok(newTeamIndex >= 0)
    if (wide) {
      const tileIndex = children.findIndex(child => hasClass(child, 'bt-tile-wrap'))
      assert.ok(tileIndex >= 0 && tileIndex < newTeamIndex, 'wide sidebar shows the Main Block above the New team entry')
      assert.equal(newTeamIndex, 1, 'the New team entry sits right below the Main Block and above the server list')
    } else {
      assert.equal(newTeamIndex, 0, 'the rail New team entry is the first item in the list')
    }
  }
})
