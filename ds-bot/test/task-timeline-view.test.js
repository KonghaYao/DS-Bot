// Task timeline Side App model, same-origin Board reads/posts, and wiring checks.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const plain = value => JSON.parse(JSON.stringify(value))

const { outputFiles } = await build({
  stdin: {
    contents: "export { buildTaskTimeline, TASK_TIMELINE_POLL_MS } from './src/client/task-timeline-app.js'\nexport { fetchBoardTaskTimeline, postBoardTaskComment, BOARD_TASK_TIMELINE_VIEW, BOARD_TASK_POST_ROUTE } from './src/client/board-tasks-fetch.js'\n",
    resolveDir: PLUGIN,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

const reactStub = {
  Fragment: 'fragment',
  createElement: () => null,
  createContext: value => ({ Provider: 'Provider', value }),
  useContext: ctx => ctx.value,
  useState: initial => [initial, () => {}],
  useEffect() {}, useLayoutEffect() {}, useCallback: fn => fn, useMemo: make => make(),
  useRef: current => ({ current }), useId: () => 'id', useSyncExternalStore: (_sub, get) => get(),
}

let fetchImpl = async () => { throw new Error('fetch not configured') }
const sandbox = {
  console, setTimeout, clearTimeout, AbortController, URL, URLSearchParams,
  window: { matchMedia: () => ({ matches: false }) },
  document: { hidden: false, addEventListener() {}, removeEventListener() {} },
  localStorage: { getItem: () => null, setItem() {} },
  fetch: (...args) => fetchImpl(...args),
}
const module = { exports: {} }
runInNewContext(outputFiles[0].text, {
  ...sandbox,
  module, exports: module.exports,
  require: name => (name === 'react' ? reactStub : name === 'react-dom' ? { createPortal: node => node } : { MarkdownText: () => null }),
})
const {
  buildTaskTimeline,
  TASK_TIMELINE_POLL_MS,
  fetchBoardTaskTimeline,
  postBoardTaskComment,
  BOARD_TASK_TIMELINE_VIEW,
  BOARD_TASK_POST_ROUTE,
} = module.exports

const jsonResponse = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })

const rootMessage = {
  id: '100',
  channel: 'dsh/DS-Bot',
  text: '# Root requirement\n\nFull **root** body',
  createdAt: '2026-12-24T00:00:01.000Z',
  author: { name: 'lead', kind: 'person' },
  labels: { 'board.task': 'claimed', area: 'ui' },
  task: { title: 'Root requirement', state: 'claimed', needs: ['90'], for: 'local:user:konghayao+Chief' },
}

const timelinePayload = () => ({
  rootId: '100',
  requestedId: '102',
  message: rootMessage,
  root: { id: '100', title: 'Root requirement', state: 'claimed', needs: ['90'] },
  tasks: [
    { id: '100', title: 'Root requirement', state: 'claimed', needs: ['90'] },
    { id: '102', title: 'Child delivery task', state: 'completed', needs: ['100'] },
  ],
  replies: [
    {
      id: 'r2',
      text: 'Subtask **comment** at 04',
      createdAt: '2026-12-24T00:00:04.000Z',
      author: { name: 'Coder', kind: 'agent' },
      taskId: '102',
      taskTitle: 'Child delivery task',
      taskState: 'completed',
      isSubtask: true,
    },
    {
      id: 'r1',
      text: 'Root comment at 02',
      createdAt: '2026-12-24T00:00:02.000Z',
      author: { name: 'lead', kind: 'person' },
      taskId: '100',
      taskTitle: 'Root requirement',
      taskState: 'claimed',
      isSubtask: false,
    },
  ],
  events: [
    { type: 'task.created', cursor: '1', createdAt: '2026-12-24T00:00:01.000Z', message: rootMessage, payload: { task: 'claimed' } },
    { type: 'task.claimed', cursor: '3', createdAt: '2026-12-24T00:00:03.000Z', payload: { by: { actor: 'local:user:konghayao+Chief' } }, actor: { name: 'Chief', kind: 'agent' }, message: rootMessage, taskId: '100', taskTitle: 'Root requirement', taskState: 'claimed', isSubtask: false },
    { type: 'task.dispatched', cursor: '2', createdAt: '2026-12-24T00:00:02.500Z', payload: { member: 'Chief' }, actor: { name: 'lead', kind: 'person' }, message: { id: '102' }, taskId: '102', taskTitle: 'Child delivery task', taskState: 'completed', isSubtask: true },
    { type: 'task.subagent', cursor: '4', createdAt: '2026-12-24T00:00:03.500Z', payload: { sessionId: 'sub-1', label: 'Explorer', state: 'started' }, message: { id: '102' }, taskId: '102', taskTitle: 'Child delivery task', taskState: 'completed', isSubtask: true },
    { type: 'message.posted', cursor: '5', createdAt: '2026-12-24T00:00:04.000Z', message: { id: 'r2', text: 'Subtask **comment** at 04', createdAt: '2026-12-24T00:00:04.000Z', author: { name: 'Coder', kind: 'agent' } }, taskId: '102', taskTitle: 'Child delivery task', taskState: 'completed', isSubtask: true },
    { type: 'unknown.event', cursor: '6', createdAt: '2026-12-24T00:00:09.000Z', payload: { ignored: true } },
  ],
  subagentSessions: [
    { sessionId: 'sub-1', label: 'Explorer', state: 'ended', at: '2026-12-24T00:00:05.000Z', taskId: '102', taskTitle: 'Child delivery task', taskState: 'completed', isSubtask: true },
  ],
})

test('buildTaskTimeline renders the root requirement header and merges subtask deliveries in time order', () => {
  const timeline = plain(buildTaskTimeline(timelinePayload(), '102'))
  assert.equal(timeline.rootId, '100')
  assert.equal(timeline.requestedId, '102')
  assert.equal(timeline.fromSubtask, true)
  assert.equal(timeline.requestedTitle, 'Child delivery task')
  assert.equal(timeline.root.id, '100')
  assert.equal(timeline.root.title, 'Root requirement')
  assert.equal(timeline.root.text, '# Root requirement\n\nFull **root** body')
  assert.equal(timeline.root.state, 'claimed')
  assert.equal(timeline.root.stateKey, 'claimed')
  assert.equal(timeline.root.assignee, 'Chief')
  assert.deepEqual(timeline.root.needs, ['90'])
  assert.equal(timeline.root.author, 'lead')

  // Ascending merge: root comment (02), subtask dispatch (02.5), root claim (03),
  // subtask comment (04), subagent end session (05). task.created is the header and
  // duplicate message.posted/unknown events do not add nodes.
  assert.deepEqual(timeline.nodes.map(node => [node.kind, node.taskId, node.isSubtask, node.iso]), [
    ['comment', '100', false, '2026-12-24T00:00:02.000Z'],
    ['event', '102', true, '2026-12-24T00:00:02.500Z'],
    ['event', '100', false, '2026-12-24T00:00:03.000Z'],
    ['comment', '102', true, '2026-12-24T00:00:04.000Z'],
    ['subagent', '102', true, '2026-12-24T00:00:05.000Z'],
  ])
  assert.equal(timeline.nodes.filter(node => node.kind === 'comment').length, 2, 'subtask comment is not duplicated from message.posted')

  const [rootComment, dispatch, claim, subtaskComment, subagent] = timeline.nodes
  assert.equal(rootComment.author, 'lead')
  assert.equal(rootComment.taskTitle, 'Root requirement')
  assert.equal(rootComment.taskState, 'claimed')
  assert.equal(rootComment.text, 'Root comment at 02')

  assert.equal(dispatch.label, 'Dispatched')
  assert.equal(dispatch.detail, '@Chief')
  assert.equal(dispatch.taskTitle, 'Child delivery task')
  assert.equal(dispatch.taskState, 'completed')
  assert.equal(dispatch.author, 'lead')

  assert.equal(claim.label, 'Claimed')
  assert.equal(claim.author, 'Chief')
  assert.equal(claim.authorKind, 'agent')

  assert.equal(subtaskComment.author, 'Coder')
  assert.equal(subtaskComment.authorKind, 'agent')
  assert.equal(subtaskComment.taskTitle, 'Child delivery task')
  assert.equal(subtaskComment.taskState, 'completed')
  assert.equal(subtaskComment.text, 'Subtask **comment** at 04')

  assert.equal(subagent.label, 'Explorer')
  assert.equal(subagent.sessionId, 'sub-1')
  assert.equal(subagent.subState, 'ended')
  assert.equal(subagent.stateLabel, 'Ended')
  assert.equal(subagent.taskTitle, 'Child delivery task')
  assert.equal(subagent.isSubtask, true)
  assert.equal(timeline.nodes.filter(node => node.kind === 'subagent').length, 1, 'task.subagent event is deduped against subagentSessions')
})

test('buildTaskTimeline falls back to event-only subagent nodes and base thread payloads', () => {
  const payload = timelinePayload()
  payload.subagentSessions = []
  payload.requestedId = '100'
  const fromEvents = plain(buildTaskTimeline(payload, '100'))
  const subagent = fromEvents.nodes.find(node => node.kind === 'subagent')
  assert.equal(subagent.label, 'Explorer')
  assert.equal(subagent.sessionId, 'sub-1')
  assert.equal(subagent.stateLabel, 'Started')
  assert.equal(subagent.isSubtask, true)
  assert.equal(subagent.iso, '2026-12-24T00:00:03.500Z')
  assert.equal(fromEvents.fromSubtask, false)
  assert.equal(fromEvents.requestedTitle, 'Root requirement')

  // Base `thread` payload: message + replies only, no task metadata or events.
  const base = plain(buildTaskTimeline({
    message: { id: '159', text: 'Plain root requirement', createdAt: '2026-12-24T00:00:01.000Z', author: { name: 'lead' } },
    replies: [
      { id: 'r1', text: 'Older comment', createdAt: '2026-12-24T00:00:02.000Z', author: { name: 'lead', kind: 'person' } },
      { id: 'r2', text: 'Newer comment', createdAt: '2026-12-24T00:00:03.000Z', author: { name: 'Chief', kind: 'agent' } },
    ],
  }, '159'))
  assert.equal(base.rootId, '159')
  assert.equal(base.fromSubtask, false)
  assert.equal(base.root.title, 'Plain root requirement')
  assert.equal(base.nodes.length, 2)
  assert.deepEqual(base.nodes.map(node => [node.kind, node.taskId, node.isSubtask, node.author]), [
    ['comment', '159', false, 'lead'],
    ['comment', '159', false, 'Chief'],
  ])
  assert.equal(base.nodes[0].taskState, 'ready')

  // Events-only message.posted fallback when replies are absent.
  const eventsOnly = plain(buildTaskTimeline({
    rootId: '159',
    message: { id: '159', text: 'Root', task: { title: 'Root', state: 'claimed' } },
    events: [
      { type: 'message.posted', cursor: '1', createdAt: '2026-12-24T00:00:02.000Z', message: { id: 'm1', text: 'From event', createdAt: '2026-12-24T00:00:02.000Z', author: { name: 'Chief', kind: 'agent' } } },
    ],
  }, '159'))
  assert.equal(eventsOnly.nodes.length, 1)
  assert.equal(eventsOnly.nodes[0].kind, 'comment')
  assert.equal(eventsOnly.nodes[0].text, 'From event')
  assert.equal(TASK_TIMELINE_POLL_MS, 5000)
})

test('fetchBoardTaskTimeline reads view=task-timeline&id with same-origin no-store and validates errors', async () => {
  const calls = []
  fetchImpl = async (url, init) => {
    calls.push([String(url), init])
    return jsonResponse({ rootId: '100', requestedId: '102', message: rootMessage })
  }
  assert.equal(BOARD_TASK_TIMELINE_VIEW, 'task-timeline')
  const result = await fetchBoardTaskTimeline('102')
  assert.equal(result.rootId, '100')
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'api/rs-board.read?view=task-timeline&id=102')
  assert.equal(calls[0][1].credentials, 'same-origin')
  assert.equal(calls[0][1].cache, 'no-store')
  assert.equal(calls[0][1].headers.accept, 'application/json')

  await assert.rejects(() => fetchBoardTaskTimeline(''), /Missing task id/)
  await assert.rejects(() => fetchBoardTaskTimeline(null), /Missing task id/)

  fetchImpl = async () => jsonResponse({ error: 'boom' }, 500)
  await assert.rejects(() => fetchBoardTaskTimeline('102'), /HTTP 500/)
  fetchImpl = async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json') } })
  await assert.rejects(() => fetchBoardTaskTimeline('102'), /Invalid JSON/)
  fetchImpl = async () => jsonResponse(['not', 'an', 'object'])
  await assert.rejects(() => fetchBoardTaskTimeline('102'), /Invalid timeline payload/)
})

test('postBoardTaskComment posts text to the root thread and rejects non-ok responses', async () => {
  const calls = []
  fetchImpl = async (url, init) => {
    calls.push([String(url), init])
    return jsonResponse({ ok: true, message: { id: 'm9' } })
  }
  assert.equal(BOARD_TASK_POST_ROUTE, 'api/rs-board.post')
  const result = await postBoardTaskComment('  Nice work  ', '100')
  assert.equal(result.ok, true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'api/rs-board.post')
  assert.equal(calls[0][1].method, 'POST')
  assert.equal(calls[0][1].credentials, 'same-origin')
  assert.equal(calls[0][1].cache, 'no-store')
  assert.equal(calls[0][1].headers.accept, 'application/json')
  assert.equal(calls[0][1].headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0][1].body), { text: 'Nice work', replyTo: '100' })

  await assert.rejects(() => postBoardTaskComment('', '100'), /Missing comment text/)
  await assert.rejects(() => postBoardTaskComment('hello', ''), /Missing task id/)

  fetchImpl = async () => jsonResponse({ ok: false, error: 'Post refused' }, 400)
  await assert.rejects(() => postBoardTaskComment('hello', '100'), /Post refused/)
  fetchImpl = async () => jsonResponse({ ok: true }, 500)
  await assert.rejects(() => postBoardTaskComment('hello', '100'), /HTTP 500/)
  fetchImpl = async () => jsonResponse({ ok: false })
  await assert.rejects(() => postBoardTaskComment('hello', '100'), /HTTP 200/)
})

test('Task timeline is registered as a lazy menu:false Side App and wired through pane state', () => {
  const panel = source('../src/client/browser-pane.js')
  assert.match(panel, /import \{ TaskTimelineView \} from '\.\/task-timeline-app\.js'/)
  assert.match(panel, /id: 'task-timeline'/)
  assert.match(panel, /menu: false/)
  assert.match(panel, /render: \(\{ taskTimeline, roster, actions, visible, subject \}\)/)
  assert.match(panel, /taskId: taskTimeline/)
  assert.match(panel, /if \(actions\.openTaskTimeline\) next\.openTaskTimeline =/)
  assert.match(panel, /taskTimeline: pane\.taskTimeline/)

  const actions = source('../src/client/team-core/actions.js')
  assert.match(actions, /openTaskTimeline: \(taskId, sessionId\) =>/)
  assert.match(actions, /taskTimeline: target,\s*view: 'task-timeline'/)

  for (const file of ['../src/client/overlays.js', '../../app/ui/src/overlays-lazy.js']) {
    const text = source(file)
    assert.match(text, /taskTimeline: ui\.taskTimeline/, `${file} forwards taskTimeline`)
    assert.match(text, /ui\.taskTimeline, shown === null/, `${file} tracks taskTimeline in the panel keep effect`)
    assert.match(text, /\$\{pane\.taskTimeline \?\? ''\}/, `${file} resets the panel when the clicked task changes`)
  }

  const boardApp = source('../src/client/board-tasks-app.js')
  assert.match(boardApp, /typeof actions\?\.openTaskTimeline === 'function'/)
  assert.match(boardApp, /openTaskTimeline\(node\.id, sessionId\)/)
  assert.match(boardApp, /className: compact \? 'bt-tchain-chat bt-tchain-chat-compact' : 'bt-tchain-chat'/)
  const dock = source('../src/client/task-chain-dock.js')
  assert.match(dock, /openTimelineFor/)
  assert.match(dock, /actions\.openTaskTimeline\(node\.id, sessionId\)/)
  assert.match(dock, /className: 'bt-tcd-chat'/)

  const cssSource = source('../src/client/browser-pane.js')
  assert.match(cssSource, /\.bt-timeline-state\[data-state=claimed\][^{]*\{[^}]*var\(--bt-star\)/)
  assert.match(cssSource, /\.bt-timeline-state\[data-state=completed\][^{]*\{[^}]*var\(--bt-green\)/)
  assert.match(cssSource, /\.bt-timeline-node\[data-delivery=subtask\]\{/)
  const timelineCss = cssSource.slice(cssSource.indexOf('.bt-timeline{'), cssSource.indexOf('@media (max-width:520px){.bt-timeline-scroll'))
  assert.doesNotMatch(timelineCss, /!important/, 'timeline CSS adds no !important')
  assert.doesNotMatch(timelineCss, /#[0-9a-f]{3,8}\b/i, 'timeline CSS uses --bt-* tokens instead of raw colors')
})
