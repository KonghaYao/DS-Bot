import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { MAIN_BOT_LOGO, mapOpenTasksByBot, normalizeOpenTasks, renderSectionTasks } from '../src/client/sidebar-tasks.js'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const tick = () => new Promise(resolve => setImmediate(resolve))

const row = (id, state, { for: assignee, claim, labelBot, title, text, createdAt, blocked, blockedReason } = {}) => ({
  message: {
    id: String(id),
    ...(text === undefined ? {} : { text }),
    ...(title === undefined ? {} : { title }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(labelBot === undefined ? {} : { labels: { bot: labelBot } }),
    task: {
      state,
      ...(assignee === undefined ? {} : { for: assignee }),
      ...(claim === undefined ? {} : { claim: { actor: claim } }),
      ...(title === undefined ? {} : { title }),
      ...(blocked === undefined ? {} : { blocked }),
      ...(blockedReason === undefined ? {} : { blockedReason }),
    },
  },
})

const { outputFiles } = await build({
  stdin: { contents: "export { BotRow, TeamSidebar } from './src/client/sidebar.js'\nexport { SIDEBAR_CSS } from './src/client/sidebar.js'", resolveDir: PLUGIN },
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  write: false,
  logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

const react = {
  createContext: initial => { const ctx = { value: initial }; ctx.Provider = ({ value, children }) => { ctx.value = value; return children }; return ctx },
  useContext: ctx => ctx.value,
  useCallback: fn => fn,
  useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
  Fragment: Symbol('Fragment'),
  useEffect() {},
  useLayoutEffect() {},
  useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
  useMemo: make => make(),
  useRef: current => ({ current }),
  useId: () => 'sidebar-task-id',
}
let fetchMock = async () => ({ ok: true, json: async () => ({ tasks: [] }) })
const sidebarModule = { exports: {} }
runInNewContext(outputFiles[0].text, {
  module: sidebarModule,
  exports: sidebarModule.exports,
  console,
  window: { innerWidth: 1280 },
  document: { body: {}, documentElement: { hasAttribute: () => false }, querySelector: () => null },
  fetch: (...args) => fetchMock(...args),
  AbortController,
  URLSearchParams,
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: child => child } : {}),
})
const { BotRow, TeamSidebar, SIDEBAR_CSS } = sidebarModule.exports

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

function renderBotRow({
  bot = { id: 'writer', sessionId: 'writer', name: 'Writer', createdAt: 1 },
  rosterExtra = {},
  botTasks = {},
  herdrLive,
  mainBotLogo,
  wide = true,
  statusMap = new Map(),
  inbox = { count: 0, items: [] },
  activity = {},
  work = { waiting: {}, rooms: {}, approvals: [] },
  preview = 'Draft preview',
  onOpen = () => {},
  onMenu = () => {},
} = {}) {
  const roster = {
    bots: [bot],
    rooms: [],
    sections: [],
    byId: { [bot.id]: bot },
    roomsById: {},
    exchangeTurns: {},
    inbox,
    prefs: {},
    botTails: preview === undefined ? {} : { [bot.id]: { preview } },
    ...rosterExtra,
  }
  const row = BotRow({
    bot,
    roster,
    actions: { openSession: onOpen, openMenu: onMenu },
    useSessions: pick => pick({ ids: [], byId: {}, projectionsBySession: {} }),
    useBotCompletions: pick => pick({}),
    useSessionStatus: pick => pick(statusMap),
    useSessionRetainInfo: (_id, pick) => pick({}),
    useActivity: pick => pick(activity),
    useWork: pick => pick(work),
    wide,
    botTasks: mainBotLogo === undefined ? botTasks : { ...botTasks, __logo: mainBotLogo },
    herdrLive,
    marked: false,
    canDrag: true,
    dragging: false,
    dropPos: '',
    onDragStart: () => {},
    onDragOverRow: undefined,
    onDropRow: undefined,
    onKeyDownRow: undefined,
  })
  return expand(row)
}

const alertInbox = botId => ({ count: 1, items: [{ id: 'approval:a1', kind: 'approval', group: 'decide', ref: 'a1', botId }] })

test('wide worker rows and wide Herdr rows use an idle status dot while rail keeps its avatar', () => {
  const opened = []
  const idle = renderBotRow({ onOpen: id => opened.push(id) })
  assert.equal(hasClass(idle, 'bt-row'), true)
  assert.equal(walk(idle, node => hasClass(node, 'bt-mark')).length, 0, 'wide worker row has no Bot avatar')
  const dot = walk(idle, node => hasClass(node, 'bt-row-status'))
  assert.equal(dot.length, 1)
  assert.equal(dot[0].props['data-kind'], 'idle')
  assert.equal(dot[0].props['data-state'], 'idle')
  assert.equal(dot[0].props['aria-hidden'], true)
  const name = walk(idle, node => hasClass(node, 'bt-row-name'))[0]
  const nameKids = name.props.children.filter(Boolean)
  assert.equal(hasClass(nameKids[0], 'bt-row-status'), true, 'status dot leads the title line')
  assert.equal(hasClass(nameKids[1], 'bt-row-title'), true)
  assert.equal(walk(name, node => hasClass(node, 'bt-row-status')).length, 1)
  assert.equal(textOf(walk(idle, node => hasClass(node, 'bt-row-preview'))[0]), 'Draft preview')
  assert.doesNotMatch(idle.props['aria-label'], /Task #/)
  idle.props.onClick()
  assert.deepEqual(opened, ['writer'])
  assert.equal(idle.props.draggable, true)

  const rail = renderBotRow({ wide: false })
  assert.equal(walk(rail, node => hasClass(node, 'bt-row-status')).length, 0)
  const railMark = walk(rail, node => hasClass(node, 'bt-mark') && node.props?.style?.width !== undefined)
  assert.ok(railMark.length > 0, 'rail keeps its avatar')

  const herdrBot = { id: 'peri', name: 'Peri', createdAt: 1, model: 'local-herdr-t4/default' }
  const herdr = renderBotRow({ bot: herdrBot })
  assert.equal(walk(herdr, node => hasClass(node, 'bt-mark')).length, 0, 'wide Herdr row has no avatar')
  const herdrStatus = walk(herdr, node => hasClass(node, 'bt-row-status'))
  assert.equal(herdrStatus.length, 1, 'wide Herdr row shows a status dot')
  assert.equal(herdrStatus[0].props['data-kind'], 'idle')
  assert.equal(walk(walk(herdr, node => hasClass(node, 'bt-row-name'))[0], node => hasClass(node, 'bt-row-status')).length, 1, 'Herdr status dot sits on the title line')
  assert.equal(textOf(walk(herdr, node => hasClass(node, 'bt-row-preview'))[0]), 'Draft preview', 'Herdr row uses the unified preview line')

  const main = renderBotRow({ rosterExtra: { mainBotId: 'writer', mainBotIds: ['writer'] } })
  const mainTile = walk(main, node => hasClass(node, 'bt-tile'))
  assert.equal(mainTile.length, 1)
  assert.equal(walk(main, node => hasClass(node, 'bt-mark')).length, 0, 'Main Bot block renders no avatar')
  assert.equal(walk(mainTile[0], node => hasClass(node, 'bt-row')).length, 0, 'Main Bot block is not a worker row')
  assert.equal(textOf(walk(mainTile[0], node => hasClass(node, 'bt-tile-name'))[0]), 'Writer')
  assert.equal(walk(mainTile[0], node => hasClass(node, 'bt-row-status')).length, 1, 'Main Bot block shows its status dot')
  assert.match(mainTile[0].props['aria-label'], /Main Bot/)
})

test('Main Bot block hides a duplicate role chip and keeps a distinct one', () => {
  const rosterExtra = { mainBotId: 'writer', mainBotIds: ['writer'] }
  const same = renderBotRow({ bot: { id: 'writer', sessionId: 'writer', name: 'Chief', role: 'Chief', createdAt: 1 }, rosterExtra })
  assert.equal(walk(same, node => hasClass(node, 'bt-mark')).length, 0)
  assert.equal(walk(same, node => hasClass(node, 'bt-chip')).length, 0, 'role equal to the name is not repeated')
  const different = renderBotRow({ bot: { id: 'writer', sessionId: 'writer', name: 'Chief', role: 'Lead', createdAt: 1 }, rosterExtra })
  const [chip] = walk(different, node => hasClass(node, 'bt-chip'))
  assert.ok(chip)
  assert.equal(textOf(chip), 'Lead')
})

test('Main Bot block shows the lazy brand logo beside its name and role when available', () => {
  const rosterExtra = { mainBotId: 'writer', mainBotIds: ['writer'] }
  const bot = { id: 'writer', sessionId: 'writer', name: '首席执行官', role: '首席幕僚长', createdAt: 1 }
  const plain = renderBotRow({ bot, rosterExtra })
  const plainTile = walk(plain, node => hasClass(node, 'bt-tile'))[0]
  assert.ok(plainTile)
  assert.equal(walk(plainTile, node => hasClass(node, 'bt-tile-logo')).length, 0, 'no img is rendered without logo data')
  assert.equal(walk(plainTile, node => hasClass(node, 'bt-mark')).length, 0, 'the Main block still has no BotAvatar')

  const withLogo = renderBotRow({ bot, rosterExtra, mainBotLogo: MAIN_BOT_LOGO })
  const tile = walk(withLogo, node => hasClass(node, 'bt-tile'))[0]
  assert.ok(tile)
  assert.equal(walk(tile, node => hasClass(node, 'bt-mark')).length, 0)
  const logo = walk(tile, node => hasClass(node, 'bt-tile-logo'))[0]
  assert.ok(logo, 'logo image is rendered when data is available')
  assert.equal(logo.type, 'img')
  assert.equal(logo.props.src, MAIN_BOT_LOGO)
  assert.equal(logo.props.alt, '')
  assert.equal(logo.props['aria-hidden'], true)
  const body = walk(tile, node => hasClass(node, 'bt-tile-body'))[0]
  assert.ok(body, 'the name and role live in a right-hand text column')
  const kids = tile.props.children.filter(Boolean)
  assert.equal(kids.indexOf(logo) < kids.indexOf(body), true, 'the logo precedes the text column')
  const name = walk(body, node => hasClass(node, 'bt-tile-name'))[0]
  assert.equal(textOf(name), '首席执行官')
  assert.equal(walk(name, node => hasClass(node, 'bt-row-status')).length, 1)
  const chip = walk(body, node => hasClass(node, 'bt-chip'))[0]
  assert.ok(chip)
  assert.equal(textOf(chip), '首席幕僚长')
  assert.equal(tile.props['aria-label'].includes('首席执行官'), true)
  assert.equal(tile.props['data-bot-id'], 'writer')

  // Logo data is only used by the wide Main tile, never by rail/Herdr/worker rows.
  const rail = renderBotRow({ bot, rosterExtra, mainBotLogo: MAIN_BOT_LOGO, wide: false })
  assert.equal(walk(rail, node => hasClass(node, 'bt-tile-logo')).length, 0)
  assert.ok(walk(rail, node => hasClass(node, 'bt-mark')).length > 0, 'rail keeps its avatar')
  const worker = renderBotRow({ mainBotLogo: MAIN_BOT_LOGO })
  assert.equal(walk(worker, node => hasClass(node, 'bt-tile-logo')).length, 0)
  const herdr = renderBotRow({ bot: { id: 'peri', name: 'Peri', createdAt: 1, model: 'local-herdr-t4/default' }, mainBotLogo: MAIN_BOT_LOGO })
  assert.equal(walk(herdr, node => hasClass(node, 'bt-tile-logo')).length, 0)
})

test('the lazy Main Bot logo data URL is a valid WebP and rides the sidebar task snapshot', () => {
  assert.match(MAIN_BOT_LOGO, /^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/u)
  const raw = Buffer.from(MAIN_BOT_LOGO.slice('data:image/webp;base64,'.length), 'base64')
  assert.equal(raw.subarray(0, 4).toString(), 'RIFF')
  assert.equal(raw.subarray(8, 12).toString(), 'WEBP')
  const asset = readFileSync(new URL('../src/client/assets/main-bot-logo.webp', import.meta.url))
  assert.equal(raw.equals(asset), true)
  const src = readFileSync(new URL('../src/client/sidebar.js', import.meta.url), 'utf8')
  assert.match(src, /import\('\.\/sidebar-live\.js'\)/u)
  assert.match(src, /botTasks\?\.__logo \? h\('img', \{ className: 'bt-tile-logo', src: botTasks\.__logo, alt: '', 'aria-hidden': true \}\)/u)
  assert.doesNotMatch(src, /mainBotLogo/u, 'no separate eager logo store is needed')
  const lazy = readFileSync(new URL('../src/client/sidebar-tasks.js', import.meta.url), 'utf8')
  assert.match(lazy, /import \{ MAIN_BOT_LOGO \} from '\.\/main-bot-logo\.js'/u)
  assert.match(lazy, /export \{ MAIN_BOT_LOGO \}/u)
  assert.match(lazy, /const notify = tasks => listener\(\{ \.\.\.tasks, __logo: MAIN_BOT_LOGO \}\)/u)
  assert.match(lazy, /notify\(current\)\n  void refresh\(\)/u)
})

test('the Main Bot tile receives the lazy logo through the merged live snapshot before any task arrives', async () => {
  fetchMock = async (url) => {
    if (url === 'api/bot') return { ok: true, json: async () => ({ ok: true, value: { available: false, machines: [], terminals: [] } }) }
    return { ok: true, json: async () => ({ tasks: [] }) }
  }
  const original = react.useSyncExternalStore
  let unsubscribe = null
  react.useSyncExternalStore = (subscribe, getSnapshot) => {
    if (subscribe.name === 'subscribeBotTasks' && unsubscribe === null) unsubscribe = subscribe(() => {})
    return getSnapshot()
  }
  const chief = { id: 'chief', name: '首席执行官', role: '首席幕僚长', createdAt: 1 }
  const roster = {
    bots: [chief], rooms: [], agents: [], sections: [], byId: { chief }, roomsById: {}, agentsById: {}, exchangeTurns: {},
    questions: {}, views: {}, learning: {}, secretRequests: {}, connectorRequests: {}, mailRequests: {},
    prefs: {}, botTails: {}, ready: true, mainBotId: 'chief', mainBotIds: ['chief'],
  }
  const actions = {
    openSession() {}, openMenu() {}, openPalette() {}, openNewChat() {}, toggleLeftHidden() {}, syncHerdr() {},
    openInbox() {}, setLeftDrawer() {}, clearUnread() {}, saveSection() {}, reportError() {},
  }
  const props = {
    actions,
    useSidebarPref: pick => pick('open'),
    useRoster: pick => pick(roster),
    useUi: pick => pick({ unread: {} }),
    useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {}, projectionsBySession: {} }),
    useBotCompletions: pick => pick({}),
    useUpdate: () => ({}),
    useSessionStatus: pick => pick(new Map()),
    useSessionRetainInfo: (_id, pick) => pick({}),
    useActivity: pick => pick({}),
    useWork: pick => pick({ waiting: {}, rooms: {}, approvals: [] }),
  }
  try {
    expand(TeamSidebar(props))
    for (let i = 0; i < 5; i += 1) await tick()
    const tree = expand(TeamSidebar(props))
    const tile = walk(tree, node => hasClass(node, 'bt-tile'))[0]
    assert.ok(tile)
    const logo = walk(tile, node => hasClass(node, 'bt-tile-logo'))[0]
    assert.ok(logo, 'the Main tile gets the logo from the initial lazy live snapshot')
    assert.equal(logo.props.src, MAIN_BOT_LOGO)
    assert.equal(walk(tile, node => hasClass(node, 'bt-tile-body')).length, 1)
    assert.equal(walk(tile, node => hasClass(node, 'bt-mark')).length, 0)
  } finally {
    unsubscribe?.()
    react.useSyncExternalStore = original
  }
})

test('wide worker rows without a second line render a compact single-line lite item', () => {
  const opened = []
  const bare = renderBotRow({ preview: '', onOpen: id => opened.push(id) })
  assert.equal(hasClass(bare, 'bt-row'), true)
  assert.equal(bare.props.draggable, true)
  assert.equal(bare.props['data-bot-id'], 'writer')
  assert.equal(walk(bare, node => hasClass(node, 'bt-mark')).length, 0)
  const name = walk(bare, node => hasClass(node, 'bt-row-name'))[0]
  assert.ok(name, 'the title line exists')
  const kids = name.props.children.filter(Boolean)
  assert.equal(hasClass(kids[0], 'bt-row-status'), true, 'status dot is on the title line')
  assert.equal(hasClass(kids[1], 'bt-row-title'), true)
  const body = walk(bare, node => hasClass(node, 'bt-row-body'))[0]
  assert.equal(body.props.children.filter(Boolean).length, 1, 'only the name line renders when the second line is empty')
  assert.equal(walk(bare, node => hasClass(node, 'bt-row-preview')).length, 0, 'no empty preview node is rendered')
  bare.props.onClick()
  assert.deepEqual(opened, ['writer'])

  const withPreview = renderBotRow({ preview: 'Now previewing' })
  assert.equal(textOf(walk(withPreview, node => hasClass(node, 'bt-row-preview'))[0]), 'Now previewing')

  const running = renderBotRow({ preview: '', statusMap: new Map([['writer', { running: true }]]) })
  assert.equal(walk(running, node => hasClass(node, 'bt-row-preview')).length, 1, 'a running line fills the second line')

  const taskMap = mapOpenTasksByBot([row(89, 'claimed', { for: 'principal+Writer', title: 'Task fills the second line' })])
  const withTask = renderBotRow({ botTasks: taskMap, preview: '' })
  assert.equal(walk(withTask, node => hasClass(node, 'bt-row-task')).length, 1)
})

test('status dot priority: alert yellow > running/claimed green > idle gray', () => {
  const status = running => new Map([['writer', { running }]])
  const tone = options => walk(renderBotRow(options), node => hasClass(node, 'bt-row-status'))[0]?.props['data-kind']
  assert.equal(tone({}), 'idle')
  assert.equal(tone({ statusMap: status(true) }), 'working')
  assert.equal(tone({ work: { waiting: {}, rooms: { r1: [{ botId: 'writer', tool: 'bash', since: Date.now() - 1000 }] }, approvals: [] } }), 'working', 'group work also counts as working')
  assert.equal(tone({ statusMap: status(true), inbox: alertInbox('writer') }), 'alert', 'pending approval wins over running')
  assert.equal(tone({ inbox: alertInbox('writer') }), 'alert')

  const claimed = mapOpenTasksByBot([row(80, 'claimed', { for: 'principal+Writer', title: 'Write it' })])
  assert.equal(tone({ botTasks: claimed }), 'working', 'a claimed task marks the Bot working')
  assert.equal(tone({ botTasks: claimed, statusMap: status(true) }), 'working')

  const blocked = mapOpenTasksByBot([row(81, 'blocked', { for: 'principal+Writer', title: 'Blocked task' })])
  assert.equal(tone({ botTasks: blocked }), 'alert', 'a blocked task marks the Bot needing attention')
  assert.equal(tone({ botTasks: blocked, statusMap: status(true) }), 'alert', 'blocked task wins over running')
  const blockedClaimed = mapOpenTasksByBot([row(82, 'claimed', { for: 'principal+Writer', title: 'Needs review', blocked: { reason: 'Approve' } })])
  assert.equal(tone({ botTasks: blockedClaimed }), 'alert', 'a claimed task with a pending blocker needs attention')

  const ready = mapOpenTasksByBot([row(83, 'ready', { for: 'principal+Writer', title: 'Queued' })])
  assert.equal(tone({ botTasks: ready }), 'idle', 'ready tasks do not spin the dot')
  assert.equal(tone({ botTasks: ready, statusMap: status(true) }), 'working')
})

test('a worker task line overrides the preview, truncates inline, and keeps the full tooltip and aria', () => {
  const long = 'Implement the sidebar task line with a long descriptive title that gets clipped inline'
  const rows = [row(90, 'claimed', { for: 'principal+Writer', title: long, createdAt: 10 })]
  const task = normalizeOpenTasks(rows)[0]
  const map = mapOpenTasksByBot(rows)
  const withTask = renderBotRow({ botTasks: map, preview: 'Old preview text' })
  const line = walk(withTask, node => hasClass(node, 'bt-row-preview'))
  assert.equal(line.length, 1)
  assert.equal(hasClass(line[0], 'bt-row-task'), true)
  assert.equal(line[0].props['data-task'], '90')
  const badge = walk(line[0], node => hasClass(node, 'bt-row-task-id'))
  const title = walk(line[0], node => hasClass(node, 'bt-row-task-title'))
  assert.equal(badge.length, 1)
  assert.equal(title.length, 1)
  assert.equal(badge[0].type, 'span')
  assert.equal(title[0].type, 'span')
  assert.equal(textOf(badge[0]), 'Task #90')
  assert.equal(textOf(title[0]), task.title)
  assert.ok(textOf(title[0]).endsWith('…'))
  assert.equal(textOf(line[0]), `Task #90 ${task.title}`)
  assert.equal(walk(line[0], node => node.type === 'button' || node.type === 'a').length, 0, 'the badge line has no nested interactive element')
  assert.equal(line[0].props.title, long)
  assert.match(withTask.props['aria-label'], /Task #90 · /)
  assert.equal(withTask.props['aria-label'].includes(task.title), true)
  assert.equal(textOf(withTask).includes('Old preview text'), false)

  const ready = renderBotRow({ botTasks: mapOpenTasksByBot([row(91, 'waiting', { for: 'principal+Writer', title: 'Waiting task' })]) })
  const readyLine = walk(ready, node => hasClass(node, 'bt-row-preview'))[0]
  assert.equal(textOf(walk(readyLine, node => hasClass(node, 'bt-row-task-id'))[0]), 'Task #91')
  assert.equal(textOf(walk(readyLine, node => hasClass(node, 'bt-row-task-title'))[0]), 'Waiting task')
  assert.equal(textOf(readyLine), 'Task #91 Waiting task')

  const noTask = renderBotRow({ preview: 'Still here' })
  assert.equal(textOf(walk(noTask, node => hasClass(node, 'bt-row-preview'))[0]), 'Still here')
  assert.equal(walk(noTask, node => hasClass(node, 'bt-row-task')).length, 0)
  assert.doesNotMatch(noTask.props['aria-label'], /Task #/)
})

test('status dot CSS uses theme tokens, blinks when working, and honors reduced motion', () => {
  assert.match(SIDEBAR_CSS, /\.bt-row:has\(\.bt-row-status\)\{min-height:34px;padding:6px 8px;gap:6px;border-radius:8px\}/)
  assert.doesNotMatch(SIDEBAR_CSS, /\.bt-row-status\{[^}]*margin:/, 'the status dot is inline on the title line, not a fixed column')
  assert.match(SIDEBAR_CSS, /\.bt-row-status\{[^}]*width:7px;height:7px/)
  assert.match(SIDEBAR_CSS, /\.bt-row-status\{[^}]*background:color-mix\(in srgb,var\(--bt-ink\) 17%,transparent\)/)
  assert.match(SIDEBAR_CSS, /\.bt-row-status\[data-kind=working\]\{[^}]*background:var\(--bt-green\)[^}]*animation:bt-row-status-blink/)
  assert.match(SIDEBAR_CSS, /\.bt-row-status\[data-kind=alert\]\{background:var\(--bt-star\)\}/)
  assert.match(SIDEBAR_CSS, /@keyframes bt-row-status-blink\{/)
  assert.match(SIDEBAR_CSS, /@media \(prefers-reduced-motion:reduce\)\{\.bt-row-status\[data-kind=working\]\{animation:none\}\}/)
  assert.doesNotMatch(SIDEBAR_CSS, /\.bt-row-status\[[^\]]+\]\{[^}]*#[0-9a-f]{3,8}/i)
})

test('task badge CSS uses theme tokens and keeps the title single-line ellipsized', () => {
  assert.match(SIDEBAR_CSS, /\.bt-row-task\{[^}]*display:flex;[^}]*align-items:center;[^}]*gap:4px;[^}]*min-width:0/)
  assert.match(SIDEBAR_CSS, /\.bt-row-task-id\{[^}]*flex:none;[^}]*background:var\(--bt-accent-soft\);[^}]*color:var\(--bt-accent\)/)
  assert.match(SIDEBAR_CSS, /\.bt-row-task-id\{[^}]*border-radius:(?:999px|4px)/)
  assert.match(SIDEBAR_CSS, /\.bt-row-task-title\{[^}]*min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)
  assert.doesNotMatch(SIDEBAR_CSS, /\.bt-row-task-(?:id|title)\{[^}]*#[0-9a-f]{3,8}/i)
  assert.match(SIDEBAR_CSS, /\.bt-sec-tasks\{[^}]*display:flex;[^}]*flex-direction:column/)
  assert.match(SIDEBAR_CSS, /\.bt-sec-task\{[^}]*display:flex;[^}]*cursor:pointer/)
  assert.match(SIDEBAR_CSS, /\.bt-sec-task-bot\{[^}]*color:var\(--bt-ink-3\)/)
  assert.doesNotMatch(SIDEBAR_CSS, /\.bt-sec-task[^{]*\{[^}]*#[0-9a-f]{3,8}/i)
})

test('a task badge shows on wide worker and Herdr rows, not rail or the Main tile', () => {
  const writerTasks = mapOpenTasksByBot([row(92, 'claimed', { for: 'principal+Writer', title: 'Scoped task' })])
  const wide = renderBotRow({ botTasks: writerTasks })
  assert.equal(walk(wide, node => hasClass(node, 'bt-row-task-id')).length, 1)
  const rail = renderBotRow({ botTasks: writerTasks, wide: false })
  assert.equal(walk(rail, node => hasClass(node, 'bt-row-task-id')).length, 0)
  const herdrBot = { id: 'peri', name: 'Peri', createdAt: 1, model: 'local-herdr-t4/default' }
  const herdr = renderBotRow({ bot: herdrBot, botTasks: mapOpenTasksByBot([row(93, 'claimed', { for: 'principal+Peri', title: 'Herdr task' })]) })
  assert.equal(walk(herdr, node => hasClass(node, 'bt-row-task-id')).length, 1)
  assert.equal(walk(herdr, node => hasClass(node, 'bt-row-task')).length, 1)
  const main = renderBotRow({ rosterExtra: { mainBotId: 'writer', mainBotIds: ['writer'] }, botTasks: writerTasks })
  assert.equal(walk(main, node => hasClass(node, 'bt-row-task-id')).length, 0)
})

test('collapsed section task rows list only members with open tasks in member order', () => {
  const h = (type, props, ...children) => ({ type, props: { ...props, children } })
  const t = key => (key === 'Task' ? 'Task' : key)
  const opened = []
  const actions = { openSession: id => opened.push(id) }
  const ana = { id: 'ana', name: 'Ana' }
  const ben = { id: 'ben', name: 'Ben' }
  const main = { id: 'chief', name: 'Chief' }
  const cy = { id: 'cy', name: 'Cy' }
  const roster = { mainBotIds: ['chief'] }
  const botTasks = {
    ana: { id: '11', title: 'First task title', full: 'First task title and full body' },
    cy: { id: '22', title: 'Second task', full: 'Second task' },
  }
  const list = expand(renderSectionTasks(h, [ana, ben, main, cy], roster, botTasks, t, actions))
  assert.equal(hasClass(list, 'bt-sec-tasks'), true)
  const rows = walk(list, node => hasClass(node, 'bt-sec-task'))
  assert.equal(rows.length, 2, 'members without a task and the Main Bot are skipped')
  assert.deepEqual(rows.map(row => row.props['data-task']), ['11', '22'], 'rows keep section member order')
  assert.equal(rows.every(row => row.type === 'button' && row.props.type === 'button'), true)
  const first = expand(rows[0])
  assert.equal(textOf(first), 'Task #11 First task titleAna')
  assert.equal(walk(first, node => hasClass(node, 'bt-row-task-id'))[0]?.type, 'span')
  assert.equal(walk(first, node => hasClass(node, 'bt-row-task-title'))[0]?.type, 'span')
  assert.equal(walk(first, node => node.type === 'button' || node.type === 'a').length, 1, 'no nested interactive element')
  assert.match(first.props.title, /Ana/)
  assert.match(first.props.title, /Task #11/)
  assert.equal(first.props.title.includes('First task title and full body'), true, 'tooltip carries the full title')
  assert.equal(first.props['aria-label'], first.props.title, 'aria-label carries member and full task info')
  let stopped = 0
  first.props.onClick({ stopPropagation: () => { stopped += 1 } })
  assert.equal(stopped, 1, 'the task click stops propagating to the section')
  assert.deepEqual(opened, ['ana'])
  let keyStopped = 0
  first.props.onKeyDown({ stopPropagation: () => { keyStopped += 1 } })
  assert.equal(keyStopped, 1, 'keyboard activation does not bubble into section shortcuts')
  assert.equal(renderSectionTasks(h, [ana, ben], { mainBotIds: [] }, {}, t, actions), null, 'no tasks renders nothing')
  assert.equal(renderSectionTasks(h, [main], { mainBotIds: ['chief'] }, { chief: botTasks.ana }, t, actions), null, 'Main Bot tasks are not listed')
})

test('a collapsed section shows its members tasks outside the body and opens the member chat on click', async () => {
  const opened = []
  const saved = []
  const tasks = [
    row(120, 'claimed', { for: 'principal+Writer', title: 'Collapsed task title', createdAt: 10 }),
    row(121, 'claimed', { for: 'principal+Reviewer', title: 'Review task', createdAt: 5 }),
  ]
  fetchMock = async (url) => {
    if (url === 'api/bot') return { ok: true, json: async () => ({ ok: true, value: { available: false, machines: [], terminals: [] } }) }
    return { ok: true, json: async () => ({ tasks }) }
  }
  const original = react.useSyncExternalStore
  let unsubscribe = null
  react.useSyncExternalStore = (subscribe, getSnapshot) => {
    if (subscribe.name === 'subscribeBotTasks' && unsubscribe === null) {
      unsubscribe = subscribe(() => {})
    }
    return getSnapshot()
  }
  const writer = { id: 'writer', name: 'Writer', sectionId: 'sec-1', createdAt: 1 }
  const reviewer = { id: 'reviewer', name: 'Reviewer', sectionId: 'sec-1', createdAt: 2 }
  const idle = { id: 'idle', name: 'Idle', sectionId: 'sec-1', createdAt: 3 }
  const roster = {
    bots: [writer, reviewer, idle], rooms: [], agents: [], sections: [{ id: 'sec-1', name: 'Ops', collapsed: true }],
    byId: { writer, reviewer, idle }, roomsById: {}, agentsById: {}, exchangeTurns: {},
    questions: {}, views: {}, learning: {}, secretRequests: {}, connectorRequests: {}, mailRequests: {},
    prefs: {}, botTails: {}, ready: true,
  }
  const actions = {
    openSession: id => opened.push(id),
    saveSection: payload => { saved.push(payload) },
    openMenu() {}, openPalette() {}, openNewChat() {}, toggleLeftHidden() {}, syncHerdr() {},
    openInbox() {}, setLeftDrawer() {}, clearUnread() {}, reportError() {},
  }
  const props = {
    actions,
    useSidebarPref: pick => pick('open'),
    useRoster: pick => pick(roster),
    useUi: pick => pick({ unread: {} }),
    useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {}, projectionsBySession: {} }),
    useBotCompletions: pick => pick({}),
    useUpdate: () => ({}),
    useSessionStatus: pick => pick(new Map()),
    useSessionRetainInfo: (_id, pick) => pick({}),
    useActivity: pick => pick({}),
    useWork: pick => pick({ waiting: {}, rooms: {}, approvals: [] }),
  }
  try {
    expand(TeamSidebar(props))
    for (let i = 0; i < 5; i += 1) await tick()
    const tree = expand(TeamSidebar(props))
    const section = walk(tree, node => hasClass(node, 'bt-sec'))[0]
    assert.ok(section)
    const body = walk(section, node => hasClass(node, 'bt-sec-body'))[0]
    assert.equal(body.props['aria-hidden'], true, 'collapsed body stays hidden')
    assert.equal(walk(body, node => hasClass(node, 'bt-sec-task')).length, 0, 'task list is not inside the lazily unmounted body')
    const list = walk(section, node => hasClass(node, 'bt-sec-tasks'))[0]
    assert.ok(list, 'collapsed section keeps the member task list outside the body')
    const rows = walk(list, node => hasClass(node, 'bt-sec-task'))
    assert.equal(rows.length, 2, 'only members with a task are listed')
    const byTitle = new Map(rows.map((row) => [textOf(walk(row, node => hasClass(node, 'bt-row-task-title'))[0]), row]))
    assert.ok(byTitle.has('Collapsed task title'))
    assert.ok(byTitle.has('Review task'))
    const writerRow = byTitle.get('Collapsed task title')
    assert.equal(textOf(walk(writerRow, node => hasClass(node, 'bt-row-task-id'))[0]), 'Task #120')
    assert.equal(textOf(walk(writerRow, node => hasClass(node, 'bt-sec-task-bot'))[0]), 'Writer')
    assert.match(writerRow.props.title, /Writer/)
    assert.match(writerRow.props.title, /Task #120/)
    assert.match(writerRow.props.title, /Collapsed task title/)
    assert.match(writerRow.props['aria-label'], /Writer.*Task #120/)
    let stopped = 0
    writerRow.props.onClick({ stopPropagation: () => { stopped += 1 } })
    assert.equal(stopped, 1, 'task click does not reach the section head or drag handlers')
    assert.deepEqual(opened, ['writer'], 'clicking a task opens that member chat')
    assert.deepEqual(saved, [], 'clicking a task does not collapse or expand the section')
    const reviewerRow = byTitle.get('Review task')
    reviewerRow.props.onClick({ stopPropagation: () => {} })
    assert.deepEqual(opened, ['writer', 'reviewer'])
    assert.equal(saved.length, 0)

    // Expanding the section hides the collapsed list; the member rows carry the task line.
    const expandedRoster = { ...roster, sections: [{ id: 'sec-1', name: 'Ops', collapsed: false }] }
    const expanded = expand(TeamSidebar({ ...props, useRoster: pick => pick(expandedRoster) }))
    assert.equal(walk(expanded, node => hasClass(node, 'bt-sec-tasks')).length, 0, 'expanded section has no duplicate task list')
    assert.ok(walk(expanded, node => hasClass(node, 'bt-row-task')).length >= 2, 'expanded member rows already show task lines')
  } finally {
    unsubscribe?.()
    react.useSyncExternalStore = original
  }
})

test('wide Herdr rows merge live terminal status with the Bot status', () => {
  const herdrBot = {
    id: 'peri', name: 'Peri', createdAt: 1, model: 'local-herdr-t4/default',
    herdr: { agent: 'peri', address: 't4', route: 'local-herdr-t4', cwd: '/w', where: '' },
  }
  const kindOf = options => walk(renderBotRow(options), node => hasClass(node, 'bt-row-status'))[0]?.props['data-kind']
  assert.equal(kindOf({ bot: herdrBot, herdrLive: { 'local-herdr-t4': 0, t4: 0 } }), 'alert')
  assert.equal(kindOf({ bot: herdrBot, herdrLive: { 'local-herdr-t4': 1, t4: 1 } }), 'working')
  assert.equal(kindOf({ bot: herdrBot, herdrLive: { 'local-herdr-t4': 2, t4: 2 } }), 'idle')
  // A recorded address still matches when the model route differs.
  const byAddress = { ...herdrBot, model: 'local-herdr-other/default' }
  assert.equal(kindOf({ bot: byAddress, herdrLive: { 'local-herdr-t4': 1, t4: 1 } }), 'working')
  // alert wins over a running/claimed Bot; working merges with running status.
  assert.equal(kindOf({ bot: herdrBot, statusMap: new Map([['peri', { running: true }]]), herdrLive: { 'local-herdr-t4': 0, t4: 0 } }), 'alert')
  assert.equal(kindOf({ bot: herdrBot, statusMap: new Map([['peri', { running: true }]]), herdrLive: { 'local-herdr-t4': 2, t4: 2 } }), 'working')
  assert.equal(kindOf({ bot: herdrBot, herdrLive: { 'local-herdr-t4': 1, t4: 1 } }), 'working')
  assert.equal(kindOf({ herdrLive: { 'local-herdr-t4': 0, t4: 0 } }), 'idle', 'ordinary Bots ignore Herdr live status')
})

test('TeamSidebar loads open tasks through the lazy poller, shows the task row, and clears it on unsubscribe', async () => {
  const calls = []
  const endpoints = []
  fetchMock = async (url, init) => {
    calls.push(url)
    if (url === 'api/bot') {
      const body = JSON.parse(init?.body ?? '{}')
      endpoints.push(body.endpoint)
      return { ok: true, json: async () => ({ ok: true, value: { available: false, machines: [], terminals: [] } }) }
    }
    return {
      ok: true,
      json: async () => ({
        tasks: [row(99, 'claimed', { for: 'principal+Writer', title: 'Board task for Writer', createdAt: 10 })],
      }),
    }
  }
  const original = react.useSyncExternalStore
  let unsubscribe = null
  let subscribeCalls = 0
  react.useSyncExternalStore = (subscribe, getSnapshot) => {
    if (subscribe.name === 'subscribeBotTasks' && unsubscribe === null) {
      subscribeCalls += 1
      unsubscribe = subscribe(() => {})
    }
    return getSnapshot()
  }
  const bot = { id: 'writer', name: 'Writer', createdAt: 1 }
  const idle = { id: 'idle', name: 'Idle', createdAt: 2 }
  const roster = {
    bots: [idle, bot], rooms: [], agents: [], sections: [],
    byId: { writer: bot, idle }, roomsById: {}, agentsById: {}, exchangeTurns: {},
    questions: {}, views: {}, learning: {}, secretRequests: {}, connectorRequests: {}, mailRequests: {},
    prefs: {}, botTails: {}, ready: true,
  }
  const actions = {
    openSession() {}, openMenu() {}, openPalette() {}, openNewChat() {}, toggleLeftHidden() {}, syncHerdr() {},
    openInbox() {}, setLeftDrawer() {}, clearUnread() {}, saveSection() {}, reportError() {},
  }
  const props = {
    actions,
    useSidebarPref: pick => pick('open'),
    useRoster: pick => pick(roster),
    useUi: pick => pick({ unread: {} }),
    useRegistry: pick => pick({}),
    useSessions: pick => pick({ ids: [], byId: {}, projectionsBySession: {} }),
    useBotCompletions: pick => pick({}),
    useUpdate: () => ({}),
    useSessionStatus: pick => pick(new Map()),
    useSessionRetainInfo: (_id, pick) => pick({}),
    useActivity: pick => pick({}),
    useWork: pick => pick({ waiting: {}, rooms: {}, approvals: [] }),
  }
  try {
    expand(TeamSidebar(props))
    for (let i = 0; i < 5; i += 1) await tick()
    assert.equal(subscribeCalls, 1)
    assert.deepEqual(calls.filter(url => url !== 'api/bot'), ['api/rs-board.read?view=tasks&state=open&limit=200'])
    assert.ok(endpoints.includes('herdr-live'), 'the same lazy live poller also polls herdr-live')
    const tree = expand(TeamSidebar(props))
    const line = walk(tree, node => hasClass(node, 'bt-row-preview') && hasClass(node, 'bt-row-task'))
    assert.equal(line.length, 1)
    assert.equal(textOf(walk(line[0], node => hasClass(node, 'bt-row-task-id'))[0]), 'Task #99')
    assert.equal(textOf(walk(line[0], node => hasClass(node, 'bt-row-task-title'))[0]), 'Board task for Writer')
    assert.equal(textOf(line[0]), 'Task #99 Board task for Writer')
    assert.equal(line[0].props['data-task'], '99')
    const rowIds = node => walk(node, child => child.type === 'button' && hasClass(child, 'bt-row') && child.props?.['data-bot-id'] !== undefined).map(child => child.props['data-bot-id'])
    assert.deepEqual(rowIds(tree), ['writer', 'idle'], 'a claimed task moves the working Bot above the idle Bot')
    const writerRow = walk(tree, node => node.props?.['data-bot-id'] === 'writer')[0]
    assert.equal(walk(writerRow, node => hasClass(node, 'bt-row-status'))[0]?.props['data-kind'], 'working')
    assert.match(writerRow.props['aria-label'], /Task #99 · Board task for Writer/)

    unsubscribe()
    unsubscribe = null
    for (let i = 0; i < 3; i += 1) await tick()
    const cleared = expand(TeamSidebar(props))
    assert.equal(walk(cleared, node => hasClass(node, 'bt-row-task')).length, 0, 'unsubscribing clears the task row')
    assert.deepEqual(rowIds(cleared), ['idle', 'writer'], 'without an active task the saved order returns')
    assert.equal(walk(cleared, node => hasClass(node, 'bt-row-status'))[0]?.props['data-kind'], 'idle')
  } finally {
    unsubscribe?.()
    react.useSyncExternalStore = original
  }
})
