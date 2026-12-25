// Task chain Side App agent grouping: the desktop build bundles the same client module,
// buckets roster Bots (including idle ones), unmatched assignees and unassigned tasks,
// derives each agent's progress state, and keeps the new view in the lazy panel chunk.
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
    contents: "export { BoardTasksView, groupTasksByAgent } from '../ds-bot/src/client/board-tasks-app.js'\n",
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
const { BoardTasksView, groupTasksByAgent } = sandbox.module.exports

const task = (id, state, assignee = '', createdAt = 0) => ({ id, title: `Task ${id}`, state, assignee, createdAt })

test('groupTasksByAgent groups roster agents, unmatched assignees and unassigned tasks with progress states', () => {
  const roster = {
    bots: [
      { id: 'chief', name: 'Chief', role: 'CEO', handle: 'chief' },
      { id: 'coder', name: 'Coder UI', role: 'Frontend' },
      { id: 'blocked', name: 'Blocked Bot', role: 'Ops', blocked: { reason: 'model' } },
      { id: 'idle', name: 'Idle Bot', role: '' },
    ],
  }
  const groups = groupTasksByAgent([
    task('1', 'claimed', 'Chief', 100),
    task('2', 'completed', 'chief', 200),
    task('3', 'waiting', 'Coder UI', 100),
    task('4', 'failed', 'Ghost', 100),
    task('5', 'ready', '', 100),
    task('6', 'completed', '', 200),
    task('7', 'claimed', 'Coder UI', 300),
  ], roster)
  assert.deepEqual(Array.from(groups, group => group.key), [
    'bot:chief', 'bot:coder', 'bot:blocked', 'bot:idle', 'assignee:ghost', 'unassigned',
  ])
  const byKey = key => groups.find(group => group.key === key)
  assert.deepEqual(Array.from(byKey('bot:chief').tasks, item => item.id), ['1', '2'])
  assert.equal(byKey('bot:chief').progress.key, 'working')
  assert.equal(byKey('bot:chief').currentTask.id, '1')
  assert.equal(byKey('bot:coder').progress.key, 'working')
  assert.equal(byKey('bot:coder').currentTask.id, '7')
  assert.equal(byKey('bot:blocked').progress.key, 'blocked')
  assert.equal(byKey('bot:blocked').tasks.length, 0)
  assert.equal(byKey('bot:idle').progress.key, 'idle')
  assert.equal(byKey('assignee:ghost').progress.key, 'failed')
  assert.equal(byKey('assignee:ghost').name, 'Ghost')
  assert.equal(byKey('unassigned').progress.key, 'waiting')
  assert.deepEqual(Array.from(byKey('unassigned').tasks, item => item.id), ['5', '6'])
  assert.deepEqual(Array.from(groupTasksByAgent([], null)), [])
})

test('agent grouping uses a canonical Segmented switch and flat token-driven styles', () => {
  const boardApp = readFileSync(join(APP, '../ds-bot/src/client/board-tasks-app.js'), 'utf8')
  assert.match(boardApp, /import \{ Segmented \} from '\.\/ui\/controls\.js'/)
  assert.match(boardApp, /export function groupTasksByAgent\(/)
  assert.match(boardApp, /t\('Group tasks by'\)/)
  assert.match(boardApp, /t\('By status'\)/)
  assert.match(boardApp, /t\('By agent'\)/)
  assert.match(boardApp, /t\('Unassigned'\)/)
  assert.match(boardApp, /t\('Big task #\{id\}'/)
  assert.match(boardApp, /t\('Parent #\{id\}'/)
  assert.match(boardApp, /className: 'bt-tchain-agent-head'/)
  assert.match(boardApp, /'aria-expanded': expanded/)
  assert.match(boardApp, /'aria-controls': bodyId/)
  assert.match(boardApp, /'data-progress': progress\.key/)
  assert.match(boardApp, /className: 'bt-tchain-agent-body'/)
  assert.match(boardApp, /'data-agent-group': group\.key/)

  const css = readFileSync(join(APP, '../ds-bot/src/client/side-app-styles.js'), 'utf8')
  const start = css.indexOf('.bt-tchain-seg{')
  const end = css.indexOf('.bt-tchain-dialog .bt-ui-dialog-head', start)
  assert.ok(start > 0 && end > start)
  const agentCss = css.slice(start, end)
  assert.ok(agentCss.includes('.bt-tchain-agent-group{'))
  assert.ok(agentCss.includes('.bt-tchain-agent-head{'))
  assert.ok(agentCss.includes('.bt-tchain-agent-body[hidden]{display:none}'))
  for (const token of ['--bt-star', '--bt-accent', '--bt-warn', '--bt-danger', '--bt-green', '--bt-ink-3']) {
    assert.ok(agentCss.includes(token), `agent CSS uses ${token}`)
  }
  assert.doesNotMatch(agentCss, /#[0-9a-f]{3,8}\b|rgba?\(|!important/iu, 'agent CSS uses theme tokens only')
})

test('the desktop build keeps agent grouping in a lazy chunk and within the eager JS budget', () => {
  const distIndex = join(APP, 'ui/dist/index.html')
  if (!existsSync(distIndex)) return
  const html = readFileSync(distIndex, 'utf8')
  const eagerJs = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.js)"/g)].map(match => match[1])
  let total = 0
  for (const file of eagerJs) {
    total += statSync(join(APP, 'ui/dist', file)).size
    const source = readFileSync(join(APP, 'ui/dist', file), 'utf8')
    assert.doesNotMatch(source, /bt-tchain-agent|groupTasksByAgent/, `${file} must not bundle agent grouping eagerly`)
  }
  assert.ok(total < 1_382_400, `eager JS budget regression: ${total} B`)
  const assetDir = join(APP, 'ui/dist/assets')
  const jsAssets = readdirSync(assetDir).filter(file => file.endsWith('.js'))
  const boardChunk = jsAssets.find(file => file.startsWith('board-tasks-app-'))
  assert.ok(boardChunk, 'board-tasks-app lazy chunk must exist')
  const boardSource = readFileSync(join(assetDir, boardChunk), 'utf8')
  assert.match(boardSource, /bt-tchain-agent-head/)
  assert.match(boardSource, /bt-tchain-agent-group/)
  assert.match(boardSource, /Group tasks by/)
  assert.equal(eagerJs.includes(`assets/${boardChunk}`), false, 'agent grouping chunk is not eager')
})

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
const textOfEl = el => el?.textContent ?? ''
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

test('BoardTasksView shows one live status line under each claimed task in status and agent views', async () => {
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
  const activityStore = makeStore({ chief: 'working', coder: 'working' })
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
      boardRow('900', { state: 'claimed', title: 'Build chain', for: 'local:user:k+Chief' }),
      boardRow('901', { state: 'ready', title: 'Ready child', for: 'local:user:k+Coder UI', needs: ['900'] }),
      boardRow('902', { state: 'claimed', title: 'UI child', for: 'local:user:k+Coder UI', needs: ['900'] }),
      boardRow('903', { state: 'claimed', title: 'Second Chief task', for: 'local:user:k+Chief' }),
      boardRow('904', { state: 'completed', title: 'Done task', for: 'local:user:k+Chief' }),
    ],
    cursor: null,
  }
  fetchImpl = routeBoardFetch(() => board)
  const timelineCalls = []
  const actions = {
    openTaskTimeline: (taskId, sessionId) => timelineCalls.push([taskId, sessionId]),
    openAgentChat: () => {},
  }
  const view = await mountBoard({
    visible: true,
    actions,
    roster,
    sessionId: 'sess-live',
    useWork,
    useActivity,
  })

  const rows = () => Array.from(document.body.querySelectorAll('.bt-tchain-row'))
  const liveIn = id => {
    const row = rows().find(item => item.getAttribute('data-task-id') === id)
    return row ? Array.from(row.querySelectorAll('.bt-tchain-row-live')) : []
  }
  const liveFor = id => liveIn(id)[0]
  assert.equal(rows().length, 5)
  assert.deepEqual(['900', '901', '902', '903', '904'].map(id => liveIn(id).length), [1, 0, 1, 1, 0], 'only claimed tasks show a live line')
  assert.equal(document.body.querySelectorAll('.bt-tchain-row-live').length, 3)
  assert.ok(liveFor('900').textContent.includes('Opening a file · foo.ts'))
  assert.ok(liveFor('900').querySelector('.bt-shimmer'), 'live status shimmers while working')
  assert.ok(liveFor('900').querySelector('.bt-tchain-live-time'), 'live status shows elapsed')
  assert.ok(liveFor('903').textContent.includes('Opening a file · foo.ts'), 'a second claimed task for the same Bot gets its own line')
  assert.ok(liveFor('902').textContent.includes('Running shell commands'))
  const hit900 = rows().find(item => item.getAttribute('data-task-id') === '900').querySelector('.bt-tchain-row-hit')
  assert.equal(hit900.querySelector('.bt-tchain-row-live'), null, 'the live line is outside the clickable row hit')
  await clickEl(hit900)
  await settle()
  assert.deepEqual(plain(timelineCalls), [['900', 'sess-live']], 'row clicks still open the task timeline')

  // Store updates re-render the live line; waiting activity adds a clear label.
  await React.act(async () => {
    workStore.set({
      bots: {
        chief: { since: now - 8000, tool: 'edit', target: 'app.js' },
        coder: { since: now - 5000, tool: 'bash' },
      },
    })
    activityStore.set({ chief: 'working', coder: 'waiting' })
  })
  await settle()
  assert.ok(liveFor('900').textContent.includes('Writing changes · app.js'))
  assert.ok(liveFor('903').textContent.includes('Writing changes · app.js'))
  assert.ok(liveFor('902').textContent.includes('Waiting · Running shell commands'))
  assert.equal(liveFor('902').getAttribute('data-live-state'), 'waiting')

  // The By-agent view uses the same TaskRow live line for claimed rows.
  const seg = document.body.querySelector('.bt-tchain-seg')
  const agentButton = Array.from(seg.querySelectorAll('button')).find(button => textOfEl(button) === 'By agent')
  await clickEl(agentButton)
  await settle(10)
  assert.equal(document.body.querySelector('.bt-tchain').getAttribute('data-mode'), 'agent')
  const agentLive = rows().filter(row => row.querySelector('.bt-tchain-row-live')).map(row => row.getAttribute('data-task-id')).sort()
  assert.deepEqual(agentLive, ['900', '902', '903'])

  // When polling reports the tasks completed, their live lines disappear.
  board = {
    tasks: board.tasks.map(row => (['900', '902', '903', '904'].includes(row.message.id)
      ? { ...row, message: { ...row.message, task: { ...row.message.task, state: 'completed' } } }
      : row)),
    cursor: null,
  }
  await React.act(async () => { intervals[0].fn() })
  await settle(10)
  assert.equal(document.body.querySelectorAll('.bt-tchain-row-live').length, 0, 'completed tasks lose their live status')

  const css = readFileSync(join(APP, '../ds-bot/src/client/side-app-styles.js'), 'utf8')
  assert.match(css, /\.bt-tchain-row-live\{[^}]*grid-column:2\/-1/)
  assert.match(css, /\.bt-tchain-live-phrase\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)
  assert.doesNotMatch(/\.bt-tchain-row-live\{([^}]*)\}/.exec(css)[1], /border|background|box-shadow|border-radius/, 'live status stays flat without a card shell')
  await view.unmount()
})
