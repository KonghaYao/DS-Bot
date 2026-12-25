// Task chain Side App status-only view: no status/agent toggle or Agent chat buttons,
// compact single-line task rows, and active claimed agents rendered as list items under
// each big-task root alongside subtasks.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { installMiniDom } from './mini-dom.mjs'

const APP = dirname(dirname(fileURLToPath(import.meta.url)))
const nodeRequire = createRequire(import.meta.url)
const React = nodeRequire('react')
const ReactDOM = nodeRequire('react-dom')
const ReactDOMClient = nodeRequire('react-dom/client')

const { outputFiles } = await build({
  stdin: {
    contents: "export { BoardTasksView } from '../ds-bot/src/client/board-tasks-app.js'\n",
    resolveDir: APP,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  nodePaths: [fileURLToPath(new URL('../node_modules', import.meta.url))],
  external: ['react', 'react-dom', 'react-dom/client'],
  plugins: [{
    name: 'agent-groups-stubs',
    setup(bundler) {
      bundler.onResolve({ filter: /dsh-primitives\.js$/ }, () => ({ path: 'dsh-primitives', namespace: 'agent-groups-stub' }))
      bundler.onLoad({ filter: /.*/, namespace: 'agent-groups-stub' }, () => ({
        contents: `import { createElement as h } from 'react'\nexport const writeClipboard = async () => true\nexport const MarkdownText = ({ text }) => h('div', { className: 'md_markdown bt-md', 'data-markdown-text': text }, text)`,
        resolveDir: APP,
        loader: 'js',
      }))
    },
  }],
})

const dom = installMiniDom()
const { document, window } = dom
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
window.innerWidth = 1280
window.innerHeight = 800
window.requestAnimationFrame = cb => { cb(); return 1 }
window.cancelAnimationFrame = () => {}
document.hidden = false
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const storage = new Map()
const localStorageStub = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => { storage.set(key, String(value)) },
  removeItem: key => { storage.delete(key) },
}
window.localStorage = localStorageStub
let fetchImpl = async () => { throw new Error('fetch not configured') }
let fetchCalls = []
const intervals = []
let nextIntervalId = 1
const sandbox = {
  module: { exports: {} },
  exports: {},
  require: (name) => {
    if (name === 'react') return React
    if (name === 'react-dom') return ReactDOM
    if (name === 'react-dom/client') return ReactDOMClient
    throw new Error(`unexpected require: ${name}`)
  },
  window,
  document,
  navigator: { onLine: true },
  localStorage: localStorageStub,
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
  AbortController, URL, URLSearchParams, console,
  Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
}
runInNewContext(outputFiles[0].text, sandbox)
const { BoardTasksView } = sandbox.module.exports

const settle = async (ms = 0) => {
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
}
const reactProps = (el) => {
  const key = Object.keys(el).find(name => name.startsWith('__reactProps$'))
  return key ? el[key] : {}
}
const clickEl = async (el) => {
  assert.ok(el, 'expected element to click')
  await React.act(async () => {
    reactProps(el).onClick?.({ preventDefault() {}, stopPropagation() {}, currentTarget: el, target: el })
  })
}
const plain = value => JSON.parse(JSON.stringify(value))
const jsonResponse = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })
const routeBoardFetch = (board) => async (url, init = {}) => {
  if (String(url).startsWith('api/rs-board.read')) return jsonResponse(typeof board === 'function' ? board() : board)
  let body = null
  try { body = JSON.parse(init?.body ?? 'null') } catch { body = null }
  if (body?.endpoint === 'chat-map-board-todos') return jsonResponse({ ok: true, value: { todos: [] } })
  throw new Error(`unexpected fetch: ${String(url)}`)
}
const mountBoard = async (props) => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = ReactDOMClient.createRoot(host)
  await React.act(async () => { root.render(React.createElement(BoardTasksView, props)) })
  await settle(10)
  return {
    host,
    async rerender(next) {
      await React.act(async () => { root.render(React.createElement(BoardTasksView, next)) })
      await settle(10)
    },
    async unmount() {
      await React.act(async () => { root.unmount() })
      host.remove()
    },
  }
}
const makeStore = (initial) => {
  let value = initial
  const listeners = new Set()
  return {
    get: () => value,
    set(next) {
      value = next
      for (const fn of [...listeners]) fn()
    },
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}
const boardRow = (id, task, message = {}) => ({
  message: {
    id,
    text: `Task ${id} title\nBody for ${id}`,
    channel: 'dsh/DS-Bot',
    createdAt: '2026-12-24T02:00:00.000Z',
    author: { name: 'lead' },
    labels: { area: 'ui' },
    task,
    ...message,
  },
  replies: 0,
  last: null,
})


const sourceOf = relative => readFileSync(join(APP, relative), 'utf8')

test('task chain keeps only the status view and removes Agent chat and agent-view code/styles', () => {
  const boardApp = sourceOf('../ds-bot/src/client/board-tasks-app.js')
  assert.doesNotMatch(boardApp, /groupTasksByAgent|Segmented|By status|By agent|Group tasks by/)
  assert.doesNotMatch(boardApp, /chatButtonFor|openAssigneeFor|bt-tchain-chat|chatButton/)
  assert.doesNotMatch(boardApp, /renderAgentRow|agentSections|collapsedAgents|groupMode|bt-tchain-agent/)
  assert.doesNotMatch(boardApp, /bt-tchain-row-live|liveForNode/)
  assert.doesNotMatch(boardApp, /bigTask|parentTask/)
  assert.match(boardApp, /bt-tchain-live-node/)
  assert.match(boardApp, /role: 'listitem'/)
  assert.match(boardApp, /className: 'bt-tchain-live-item'/)
  assert.match(boardApp, /const activeAgentsFor = \(entry\) => \{/)
  assert.match(boardApp, /liveStatusForAssignee\(\{ assignee, roster, workBots, activityMap \}\)/)
  assert.match(boardApp, /if \(!status\.bot \|\| status\.botId === null\) continue/)
  assert.match(boardApp, /const hasWork = workEntry !== undefined && workEntry !== null/)
  assert.match(boardApp, /const hasActivity = typeof activityValue === 'string' && activityValue !== '' && activityValue !== 'idle'/)
  assert.match(boardApp, /if \(!hasWork && !hasActivity\) continue/)
  assert.match(boardApp, /if \(!isClaimedState\(task\.state\)\) continue/)
  assert.match(boardApp, /if \(assignee === ''\) continue/)

  const css = sourceOf('../ds-bot/src/client/side-app-styles.js')
  assert.doesNotMatch(css, /bt-tchain-chat|bt-tchain-seg|bt-tchain-agent|bt-tchain-bigtask|bt-tchain-parenttask|bt-tchain-row-live/)
  const hitRule = /\.bt-tchain-row \.bt-cmap-row-hit\{([^}]*)\}/.exec(css)
  assert.ok(hitRule, 'single-line row hit rule exists')
  assert.match(hitRule[1], /flex-direction:row/)
  assert.match(hitRule[1], /white-space:nowrap/)
  assert.match(hitRule[1], /overflow:hidden/)
  const titleRule = /(?:^|\n)\.bt-tchain-title\{([^}]*)\}/.exec(css)
  assert.ok(titleRule, 'single-line title rule exists')
  assert.match(titleRule[1], /font-weight:400/)
  assert.match(titleRule[1], /white-space:nowrap/)
  assert.match(titleRule[1], /text-overflow:ellipsis/)
  assert.match(titleRule[1], /display:block/)
  assert.match(titleRule[1], /-webkit-line-clamp:unset/)
  assert.match(css, /\.bt-tchain-row\[data-root-task=true\] \.bt-tchain-title\{font-weight:600\}/)
  assert.match(css, /\.bt-tchain-root\[data-has-children=true\]>\.bt-tchain-node-root>\.bt-tchain-root-body \.bt-tchain-title\{font-weight:600\}/)
  const metaRule = /\.bt-tchain-meta\{([^}]*)\}/.exec(css)
  assert.ok(metaRule)
  assert.match(metaRule[1], /flex-wrap:nowrap/)
  assert.doesNotMatch(metaRule[1], /flex-wrap:wrap/)
  const liveRule = /\.bt-tchain-live-item\{([^}]*)\}/.exec(css)
  assert.ok(liveRule)
  assert.match(liveRule[1], /white-space:nowrap/)
  assert.match(liveRule[1], /overflow:hidden/)
  assert.match(liveRule[1], /display:flex/)
  assert.match(css, /\.bt-tchain-live-phrase\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)
  const liveCss = css.slice(css.indexOf('.bt-tchain-live-node{'), css.indexOf('.bt-tchain-dialog .bt-ui-dialog-head'))
  assert.doesNotMatch(liveCss, /#[0-9a-f]{3,8}\b|rgba?\(|!important/iu, 'active list-item CSS uses --bt-* tokens only')
  assert.doesNotMatch(/\.bt-tchain-live-item\{([^}]*)\}/.exec(css)[1], /border|background|box-shadow|border-radius/, 'active list item adds no card shell')
  assert.match(css, /\.bt-tchain-row-actions \.bt-tchain-ack\{box-sizing:border-box;width:22px;height:22px;padding:0;border-radius:6px;flex:none\}/)
  assert.match(css, /\.bt-tchain-row-actions \.bt-tchain-ack svg\{width:14px;height:14px\}/)
  assert.match(boardApp, /className: 'bt-icon-btn bt-tchain-ack'/)
})

test('the desktop build keeps the status-only task chain in a lazy chunk and within the eager JS budget', () => {
  const distIndex = join(APP, 'ui/dist/index.html')
  if (!existsSync(distIndex)) return
  const html = readFileSync(distIndex, 'utf8')
  const eagerJs = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.js)"/g)].map(match => match[1])
  let total = 0
  for (const file of eagerJs) {
    total += statSync(join(APP, 'ui/dist', file)).size
    const source = readFileSync(join(APP, 'ui/dist', file), 'utf8')
    assert.doesNotMatch(source, /bt-tchain-live|bt-tchain-agent|groupTasksByAgent|bt-tchain-row-live/, `${file} must not bundle the Task chain view eagerly`)
  }
  assert.ok(total < 1_382_400, `eager JS budget regression: ${total} B`)
  const assetDir = join(APP, 'ui/dist/assets')
  const jsAssets = readdirSync(assetDir).filter(file => file.endsWith('.js'))
  const boardChunk = jsAssets.find(file => {
    const source = readFileSync(join(assetDir, file), 'utf8')
    return source.includes('bt-tchain-live-item') && source.includes('bt-tchain-live-node') && source.includes('Task chain')
  })
  assert.ok(boardChunk, 'a lazy chunk must carry the Task chain status view')
  assert.equal(eagerJs.includes(`assets/${boardChunk}`), false, 'Task chain chunk is not eager')
  assert.doesNotMatch(readFileSync(join(assetDir, boardChunk), 'utf8'), /bt-tchain-agent-head|bt-tchain-seg|By agent/)
})

test('BoardTasksView shows active claimed agents as list items under each big-task root beside subtasks', async () => {
  for (const host of Array.from(document.body.children)) host.remove()
  fetchCalls = []
  intervals.length = 0
  nextIntervalId = 1
  document.hidden = false
  storage.clear()
  const now = Date.now()
  const workStore = makeStore({
    bots: {
      chief: { since: now - 4000, tool: 'read', target: 'foo.ts' },
      coder: { since: now - 2000, tool: 'bash' },
    },
  })
  const activityStore = makeStore({ chief: 'working', coder: 'working', writer: 'working' })
  const useWork = selector => React.useSyncExternalStore(workStore.subscribe, () => selector(workStore.get()))
  const useActivity = selector => React.useSyncExternalStore(activityStore.subscribe, () => selector(activityStore.get()))
  const roster = {
    bots: [
      { id: 'chief', name: 'Chief', role: 'CEO' },
      { id: 'coder', name: 'Coder UI', role: 'Frontend' },
      { id: 'writer', name: 'Writer', role: 'Docs' },
    ],
  }
  let board = {
    tasks: [
      boardRow('1000', { state: 'claimed', title: 'Big task', for: 'local:user:k+Chief' }),
      boardRow('1001', { state: 'claimed', title: 'UI child', parent: '1000', for: 'local:user:k+Coder UI' }),
      boardRow('1002', { state: 'ready', title: 'Ready child', parent: '1000', for: 'local:user:k+Coder UI' }),
      boardRow('1003', { state: 'completed', title: 'Done child', parent: '1000', for: 'local:user:k+Writer' }),
      boardRow('1004', { state: 'blocked', title: 'Blocked child', parent: '1000', for: 'local:user:k+Chief' }),
      boardRow('1100', { state: 'claimed', title: 'Unassigned big' }),
      boardRow('1101', { state: 'ready', title: 'Unassigned child', parent: '1100' }),
      boardRow('1200', { state: 'claimed', title: 'Unmatched big', for: 'local:user:k+Ghost' }),
      boardRow('1300', { state: 'claimed', title: 'Idle big', for: 'local:user:k+Writer' }),
    ],
    cursor: null,
  }
  const archiveCalls = []
  fetchImpl = async (url, init = {}) => {
    if (String(url) === 'api/rs-board.archive') {
      archiveCalls.push(JSON.parse(init.body ?? '{}'))
      return jsonResponse({ ok: true })
    }
    return routeBoardFetch(() => board)(url, init)
  }
  const timelineCalls = []
  const chatCalls = []
  const actions = {
    openTaskTimeline: (taskId, sessionId) => timelineCalls.push([taskId, sessionId]),
    openAgentChat: (botId, sessionId) => chatCalls.push([botId, sessionId]),
  }
  const view = await mountBoard({
    visible: true,
    actions,
    roster,
    sessionId: 'sess-live',
    useWork,
    useActivity,
  })

  // Status grouping only: no mode switch and no agent view.
  assert.equal(document.querySelector('.bt-tchain-seg'), null)
  assert.equal(document.querySelector('.bt-tchain-agent-group'), null)
  assert.equal(document.body.textContent.includes('By agent'), false)
  assert.equal(document.body.textContent.includes('By status'), false)
  assert.equal(document.body.querySelectorAll('.bt-tchain-group').length > 0, true)

  // No Agent chat buttons anywhere in the Task chain rows.
  assert.equal(document.querySelectorAll('.bt-tchain-chat').length, 0)
  const rowButtons = Array.from(document.querySelectorAll('.bt-tchain-row')).flatMap(row => Array.from(row.querySelectorAll('button')))
  assert.equal(rowButtons.some(button => button.textContent.includes('Agent chat')), false)
  assert.equal(rowButtons.every(button => {
    const label = button.getAttribute('aria-label') ?? ''
    return label.startsWith('Task ') || ['Collapse task list', 'Expand task list', 'Acknowledge'].includes(label)
  }), true)

  const rows = () => Array.from(document.body.querySelectorAll('.bt-tchain-row'))
  const section = rootId => Array.from(document.body.querySelectorAll('.bt-tchain-chain')).find(el => el.getAttribute('data-root-id') === rootId)
  const itemsOf = rootId => section(rootId)?.querySelector('.bt-tchain-items')
  const liveItemsIn = rootId => Array.from(section(rootId)?.querySelectorAll('.bt-tchain-live-node') ?? [])
  const liveItemFor = taskId => Array.from(document.querySelectorAll('.bt-tchain-live-node')).find(el => el.getAttribute('data-live-for') === taskId)

  // Active agents are separate listitems under the big-task root, in the same
  // .bt-tchain-items list and tree indentation as the subtasks.
  const bigItems = itemsOf('1000')
  assert.ok(bigItems, 'big task keeps its subtask list container')
  assert.equal(bigItems.getAttribute('role'), 'list')
  assert.equal(bigItems.getAttribute('data-parent-id'), '1000')
  const bigLive = liveItemsIn('1000')
  assert.equal(bigLive.length, 2, 'claimed root Chief and claimed child Coder UI each get one active item')
  for (const item of bigLive) {
    assert.equal(item.getAttribute('role'), 'listitem')
    assert.equal(item.classList.contains('bt-tchain-node'), true, 'active item uses the same tree node class as subtasks')
    assert.equal(item.getAttribute('data-parent-task'), '1000')
    assert.equal(item.closest('.bt-tchain-row'), null, 'active item is not inside a subtask row')
    const inner = item.querySelector('.bt-tchain-live-item')
    assert.ok(inner)
    assert.equal(inner.querySelectorAll('.bt-shimmer').length, 1)
    assert.equal(inner.querySelectorAll('.bt-tchain-live-time').length, 1)
    assert.equal(Array.from(bigItems.children).includes(item), true, 'active item sits in the same list as subtask nodes')
  }
  const taskNodes = Array.from(bigItems.children).filter(el => el.classList.contains('bt-tchain-node') && !el.classList.contains('bt-tchain-live-node'))
  assert.ok(taskNodes.length >= 4, 'subtask nodes share the list with active items')

  const chiefItem = liveItemFor('1000')
  assert.ok(chiefItem.textContent.includes('Chief'))
  assert.ok(chiefItem.textContent.includes('#1000 Big task'))
  assert.ok(chiefItem.textContent.includes('Opening a file · foo.ts'))
  assert.ok(chiefItem.getAttribute('title').includes('Opening a file · foo.ts'))
  assert.ok(chiefItem.getAttribute('aria-label').includes('#1000 Big task'))
  const coderItem = liveItemFor('1001')
  assert.ok(coderItem.textContent.includes('Coder UI'))
  assert.ok(coderItem.textContent.includes('#1001 UI child'))
  assert.ok(coderItem.textContent.includes('Running shell commands'))

  // Claimed but unassigned or unmatched roots show no invalid "Working" row.
  assert.equal(liveItemsIn('1100').length, 0, 'claimed unassigned root has no active item')
  assert.equal(liveItemsIn('1200').length, 0, 'claimed unmatched assignee has no active item')
  assert.equal(document.querySelectorAll('.bt-tchain-live-node').length, 3)

  // Matched roster Bot without work falls back to shimmering Working; its root gets a list even without children.
  const idleItems = itemsOf('1300')
  assert.ok(idleItems, 'root with an active item gets a list container')
  const idleLive = liveItemsIn('1300')
  assert.equal(idleLive.length, 1)
  assert.ok(idleLive[0].textContent.includes('Writer'))
  assert.ok(idleLive[0].textContent.includes('#1300 Idle big'))
  assert.ok(idleLive[0].textContent.includes('Working'))
  assert.ok(idleLive[0].querySelector('.bt-shimmer'))
  assert.equal(idleLive[0].querySelector('.bt-tchain-live-time'), null)

  // Ready, completed and blocked tasks never get active items.
  assert.equal(liveItemFor('1002'), undefined)
  assert.equal(liveItemFor('1003'), undefined)
  assert.equal(liveItemFor('1004'), undefined)
  assert.equal(document.querySelectorAll('.bt-tchain-row-live').length, 0, 'no old second-line live layout remains')

  // Subtask rows are single-line structures: hit children are inline head/title/meta only,
  // and the live item is not nested inside any task row.
  const row1001 = rows().find(row => row.getAttribute('data-task-id') === '1001')
  assert.ok(row1001)
  const hit1001 = row1001.querySelector('.bt-tchain-row-hit')
  assert.ok(hit1001.querySelector('.bt-tchain-row-head'))
  assert.ok(hit1001.querySelector('.bt-tchain-title'))
  assert.equal(hit1001.querySelectorAll('.bt-tchain-row-live').length, 0)
  assert.equal(row1001.querySelectorAll('.bt-tchain-live-item').length, 0)
  assert.equal(row1001.querySelectorAll('button').length, 1, 'subtask row has only its row hit button')
  assert.equal(row1001.querySelector('.bt-tchain-title').textContent, 'UI child')
  assert.ok(row1001.querySelector('.bt-tchain-assignee').textContent.includes('@Coder UI'))
  const row1003 = rows().find(row => row.getAttribute('data-task-id') === '1003')
  const ack1003 = row1003.querySelector('.bt-tchain-ack')
  assert.ok(ack1003, 'completed subtask keeps the Acknowledge action')
  assert.equal(ack1003.textContent, '', 'row Acknowledge button shows no visible text')
  assert.equal(ack1003.getAttribute('aria-label'), 'Acknowledge')
  assert.equal(ack1003.getAttribute('title'), 'Acknowledge')
  assert.ok(ack1003.querySelector('svg'), 'row Acknowledge button shows its icon')
  assert.equal(ack1003.classList.contains('bt-icon-btn'), true)
  assert.equal(ack1003.classList.contains('bt-soft'), false)
  await clickEl(ack1003)
  await settle(20)
  assert.deepEqual(plain(archiveCalls), [{ id: '1003' }], 'icon-only Acknowledge button still archives the task')

  // Row click still opens the task timeline; Agent chat is never called.
  await clickEl(hit1001)
  await settle()
  assert.deepEqual(plain(timelineCalls), [['1001', 'sess-live']])
  assert.deepEqual(plain(chatCalls), [])
  assert.equal(document.querySelectorAll('.bt-timeline-live').length, 0)

  // Store updates re-render active items; waiting activity adds a clear label.
  await React.act(async () => {
    workStore.set({
      bots: {
        chief: { since: now - 8000, tool: 'edit', target: 'app.js' },
        coder: { since: now - 5000, tool: 'bash' },
      },
    })
    activityStore.set({ chief: 'working', coder: 'waiting', writer: 'working' })
  })
  await settle()
  assert.ok(liveItemFor('1000').textContent.includes('Writing changes · app.js'))
  assert.ok(liveItemFor('1001').textContent.includes('Waiting · Running shell commands'))
  assert.equal(liveItemFor('1001').getAttribute('data-live-state'), 'waiting')

  // Collapsing the big task hides its active items together with its subtasks.
  const rootChevron = rows().find(row => row.getAttribute('data-task-id') === '1000').querySelector('.bt-tchain-chevron')
  await clickEl(rootChevron)
  await settle()
  assert.equal(itemsOf('1000').hidden, true)
  assert.equal(rootChevron.getAttribute('aria-expanded'), 'false')
  await clickEl(rootChevron)
  await settle()
  assert.equal(itemsOf('1000').hidden, false)
  assert.equal(rootChevron.getAttribute('aria-expanded'), 'true')

  // When the agent ends (work/activity clears) its list item disappears even if the task stays claimed.
  await React.act(async () => { activityStore.set({ chief: 'working', coder: 'waiting' }) })
  await settle()
  assert.equal(liveItemFor('1300'), undefined, 'ended agent loses its active list item')
  assert.equal(document.querySelectorAll('.bt-tchain-live-node').length, 2)

  // When polling reports the claimed tasks completed, their active list items disappear.
  board = {
    tasks: board.tasks.map(row => (['1000', '1001'].includes(row.message.id)
      ? { ...row, message: { ...row.message, task: { ...row.message.task, state: 'completed' } } }
      : row)),
    cursor: null,
  }
  await React.act(async () => { intervals[0].fn() })
  await settle(10)
  assert.equal(liveItemFor('1000'), undefined)
  assert.equal(liveItemFor('1001'), undefined)
  assert.equal(document.querySelectorAll('.bt-tchain-live-node').length, 0, 'completed tasks and ended agents leave no active items')
  await view.unmount()
})
