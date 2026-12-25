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
    contents: "export { buildTaskTimeline, buildTaskLiveRows, TASK_TIMELINE_POLL_MS, REQUIREMENT_COLLAPSED_MAX_HEIGHT } from './src/client/task-timeline-app.js'\nexport { liveStatusOf, liveStatusForAssignee, isClaimedState } from './src/client/board-live-status.js'\nexport { fetchBoardTaskTimeline, postBoardTaskComment, BOARD_TASK_TIMELINE_VIEW, BOARD_TASK_POST_ROUTE } from './src/client/board-tasks-fetch.js'\n",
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
  buildTaskLiveRows,
  liveStatusOf,
  liveStatusForAssignee,
  isClaimedState,
  TASK_TIMELINE_POLL_MS,
  REQUIREMENT_COLLAPSED_MAX_HEIGHT,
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
  assert.match(panel, /render: \(\{ taskTimeline, roster, actions, visible, subject, useActivity, useWork \}\)/)
  assert.match(panel, /render: \(\{ visible, actions, roster, subject, useActivity, useWork \}\) => h\(BoardTasksView, \{ key: 'task-chain', visible, actions, roster, sessionId: subject, useActivity, useWork \}\)/)
  assert.match(panel, /customSideApp\.render\(\{[^)]*useSessions, useSessionStatus, useActivity, useWork \}\)/)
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

  const timelineApp = source('../src/client/task-timeline-app.js')
  assert.match(timelineApp, /import \{ EMPTY_LIVE_ACTIVITY, EMPTY_LIVE_BOTS, isClaimedState, liveElapsedNode, liveIndicatorNode, livePhraseNode, liveStatusForAssignee, useNoActivity, useNoWork \} from '\.\/board-live-status\.js'/)
  assert.match(timelineApp, /const useReadActivity = useActivity \?\? useNoActivity/)
  assert.match(timelineApp, /const useReadWork = useWork \?\? useNoWork/)
  assert.match(timelineApp, /const activityMap = useReadActivity\(map => map \?\? EMPTY_LIVE_ACTIVITY\)/)
  assert.match(timelineApp, /const workBots = useReadWork\(work => work\?\.bots \?\? EMPTY_LIVE_BOTS\)/)
  assert.match(timelineApp, /export function buildTaskLiveRows\(/)
  assert.match(timelineApp, /if \(!isClaimedState\(task\.state\)\) continue/)
  assert.match(timelineApp, /if \(subagent\.state !== 'started'\) continue/)
  assert.match(timelineApp, /className: 'bt-timeline-live'/)
  assert.match(timelineApp, /className: 'bt-timeline-live-row'/)
  assert.match(timelineApp, /liveIndicatorNode\(row\.status\)/, 'timeline live row renders the shared status indicator')
  assert.match(timelineApp, /if \(!isClaimedState\(taskState\)\) continue/)
  assert.match(timelineApp, /const openLiveChat = \(row\) => \{[\s\S]*?actions\.openAgentChat\(row\.bot\.id, sessionId\)[\s\S]*?\}/)
  assert.match(timelineApp, /const canChat = Boolean\(row\.bot && typeof actions\?\.openAgentChat === 'function'\)/)
  assert.match(timelineApp, /import \{ ArrowUpIcon, CheckIcon, RefreshIcon \} from '\.\/icons\.js'/)
  assert.match(timelineApp, /const agentCheck = \(\) => h\('span', \{ className: 'bt-name-check', title: t\('Completed'\), 'aria-hidden': true \}, h\(CheckIcon\)\)/)
  assert.match(timelineApp, /const rootAssigneeMark = rootStateKey === 'completed' \? agentCheck\(\) : agentAvatar\(root\.assignee, roster, assigneeBot\)/)
  assert.match(timelineApp, /h\('span', \{ className: 'bt-timeline-meta-val' \}, \.\.\.\(rootAssigneeMark \? \[rootAssigneeMark\] : \[\]\), `@\$\{root\.assignee\}`\)/, 'root assignee meta renders avatar/check before the name')
  assert.match(timelineApp, /const rowAvatar = agentAvatar\(row\.agent, roster, row\.kind === 'task' \? row\.bot : null\)/)
  assert.match(timelineApp, /h\('span', \{ key: 'agent', className: 'bt-timeline-live-agent', title: row\.agent \},\n              \.\.\.\(rowAvatar \? \[rowAvatar\] : \[\]\),\n              h\('span', \{ className: 'bt-timeline-live-agent-name' \}, row\.agent\)\)/, 'live rows render the avatar before the agent name')
  assert.doesNotMatch(timelineApp, /bt-timeline-meta-val' \}, `@\$\{root\.assignee\}`,|h\('span', \{ className: 'bt-timeline-live-agent-name' \}, row\.agent\),\n              agentAvatar\(/, 'no name-before-avatar render remains')

  const boardApp = source('../src/client/board-tasks-app.js')
  assert.match(boardApp, /typeof actions\?\.openTaskTimeline === 'function'/)
  assert.match(boardApp, /openTaskTimeline\(node\.id, sessionId\)/)
  assert.doesNotMatch(boardApp, /bt-tchain-chat|chatButtonFor|openAssigneeFor|groupTasksByAgent|Segmented\b/)
  assert.match(boardApp, /bt-tchain-sub/)
  assert.match(boardApp, /bt-tchain-live-phrase/)
  assert.match(boardApp, /liveIndicatorNode\(live\)/, 'task chain live row renders the shared status indicator')
  assert.match(boardApp, /const assigneeMark = assignee !== '' \? \(isCompleted \? agentCheck\(\) : agentAvatar\(assignee, roster\)\) : null/)
  assert.equal((boardApp.match(/\.\.\.\(assigneeMark \? \[assigneeMark\] : \[\]\), `@\$\{assignee\}`/g) ?? []).length, 2, 'root and subtask assignees render avatar/check before the name')
  assert.doesNotMatch(boardApp, /agentAvatar\(assignee, roster\), `@\$\{assignee\}`/, 'task chain avatar no longer renders after the name')
  assert.doesNotMatch(boardApp, /bt-tchain-live-node|bt-tchain-row-live|bt-tchain-replies|bt-tchain-state/)
  const dock = source('../src/client/task-chain-dock.js')
  assert.match(dock, /openTimelineFor/)
  assert.match(dock, /actions\.openTaskTimeline\(node\.id, sessionId\)/)
  assert.match(dock, /className: 'bt-tcd-chat'/)

  const cssSource = source('../src/client/browser-pane.js')
  const liveAgentRule = /\.bt-timeline-live-agent\{([^}]*)\}/.exec(cssSource)
  assert.ok(liveAgentRule, 'timeline live agent name rule exists')
  assert.match(liveAgentRule[1], /flex:none/, 'live agent names never shrink')
  assert.match(liveAgentRule[1], /white-space:nowrap/)
  assert.doesNotMatch(liveAgentRule[1], /max-width|overflow|text-overflow|ellipsis/, 'live agent names are never clipped or ellipsized')
  assert.match(cssSource, /\.bt-timeline-live-agent-name\{white-space:nowrap\}/)
  const liveTaskRule = /\.bt-timeline-live-task\{([^}]*)\}/.exec(cssSource)
  assert.ok(liveTaskRule)
  assert.match(liveTaskRule[1], /flex:0 1 auto/, 'task label after the agent name can shrink')
  assert.match(liveTaskRule[1], /text-overflow:ellipsis/)
  assert.match(cssSource, /\.bt-timeline-state\[data-state=claimed\][^{]*\{[^}]*var\(--bt-star\)/)
  assert.match(cssSource, /\.bt-timeline-state\[data-state=completed\][^{]*\{[^}]*var\(--bt-green\)/)
  assert.match(cssSource, /\.bt-timeline-node\[data-delivery=subtask\]\{/)
  assert.match(cssSource, /@media \(max-width:520px\)\{\.bt-timeline-scroll\{padding:12px 10px 16px\}/)
  assert.match(cssSource, /@media \(prefers-reduced-motion:reduce\)\{\.bt-timeline-state,\.bt-timeline-tag\{transition:none\}\}/)
  const timelineCss = cssSource.slice(cssSource.indexOf('.bt-timeline{'), cssSource.indexOf('@media (max-width:520px){.bt-timeline-scroll'))
  assert.doesNotMatch(timelineCss, /!important/, 'timeline CSS adds no !important')
  assert.doesNotMatch(timelineCss, /#[0-9a-f]{3,8}\b/i, 'timeline CSS uses --bt-* tokens instead of raw colors')
  assert.doesNotMatch(timelineCss, /rgba?\(/, 'timeline CSS uses no raw rgb/rgba colors')
  assert.match(timelineCss, /\.bt-timeline-md \.md_markdown\{font-size:13px;line-height:19px/)

  const sharedCss = source('../src/client/side-app-styles.js')
  const sharedSpin = /(?:^|\n)\.bt-live-spin\{([^}]*)\}/.exec(sharedCss)
  assert.ok(sharedSpin, 'shared live indicator rule exists for both task views')
  assert.match(sharedSpin[1], /width:10px;height:10px/)
  assert.match(sharedSpin[1], /border-radius:50%/)
  assert.match(sharedSpin[1], /border:1\.5px solid color-mix\(in srgb,var\(--bt-accent\) 28%,transparent\)/)
  assert.match(sharedSpin[1], /border-top-color:var\(--bt-accent\)/)
  assert.match(sharedSpin[1], /animation:bt-live-spin \.9s linear infinite/)
  assert.match(sharedCss, /@keyframes bt-live-spin\{to\{transform:rotate\(360deg\)\}\}/)
  assert.match(sharedCss, /@keyframes bt-live-pulse\{/)
  const alertSpin = /\.bt-live-spin\[data-live-state=alert\]\{([^}]*)\}/.exec(sharedCss)
  assert.ok(alertSpin)
  assert.match(alertSpin[1], /var\(--bt-warn\)/)
  assert.match(alertSpin[1], /animation:bt-live-pulse/)
  const waitingSpin = /\.bt-live-spin\[data-live-state=waiting\]\{([^}]*)\}/.exec(sharedCss)
  assert.ok(waitingSpin)
  assert.match(waitingSpin[1], /var\(--bt-accent\)/)
  assert.match(waitingSpin[1], /animation:bt-live-pulse/)
  assert.match(sharedCss, /\.bt-tchain-live\[data-live-state=working\] \.bt-tchain-live-phrase,\.bt-timeline-live-state\[data-status=working\] \.bt-timeline-live-phrase\{font-weight:500\}/)
  const timelineWorkingShimmer = /\.bt-timeline-live-state\[data-status=working\] \.bt-shimmer[,{]/
  assert.match(sharedCss, timelineWorkingShimmer, 'timeline working shimmer shares the accent sweep')
  const workingShimmer = /\.bt-tchain-live\[data-live-state=working\] \.bt-shimmer,[^{]*\{([^}]*)\}/.exec(sharedCss)
  assert.ok(workingShimmer)
  assert.match(workingShimmer[1], /--bt-shimmer-base:color-mix\(in srgb,var\(--bt-accent\) 45%,transparent\)/)
  assert.match(workingShimmer[1], /background-image:linear-gradient\(90deg,var\(--bt-shimmer-base\) 0%,[^}]*var\(--bt-accent\)/)
  assert.match(sharedCss, /\.bt-timeline-live-state\[data-status=waiting\] \.bt-shimmer[,{]/, 'timeline waiting keeps the accent shimmer')
  assert.match(sharedCss, /@media \(prefers-reduced-motion:reduce\)\{[\s\S]*?\.bt-live-spin,\.bt-live-spin\[data-live-state\]\{animation:none\}[\s\S]*?\.bt-timeline-live-state\[data-status=working\] \.bt-shimmer[^{]*\{animation:none;background:none;color:var\(--bt-accent\);will-change:auto\}/, 'reduced motion keeps a static indicator and readable accent phrase')
  assert.match(sharedCss, /body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-live-spin,body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-live-spin\[data-live-state\]\{animation:none\}/, 'effects=reduced/off disables the live indicator animation')
  assert.match(sharedCss, /body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-timeline-live-state\[data-status=working\] \.bt-shimmer[^{]*\{animation:none;background:none;color:var\(--bt-accent\);will-change:auto\}/, 'effects=reduced/off restores readable accent phrasing')
  assert.match(cssSource, /\.bt-timeline-live-time\{[^}]*color:var\(--bt-ink-3\)/, 'elapsed stays neutral')

  const ruleFor = (selector) => {
    const at = timelineCss.indexOf(selector)
    assert.ok(at >= 0, `missing timeline CSS rule for ${selector}`)
    const open = timelineCss.indexOf('{', at)
    const close = timelineCss.indexOf('}', open)
    return timelineCss.slice(at, close + 1)
  }
  const assertFlat = (selector, allowed = '') => {
    const rule = ruleFor(selector)
    const body = rule.slice(rule.indexOf('{') + 1)
    assert.doesNotMatch(body, /(?:^|;)border:(?!bottom)/, `${selector} has no card border`)
    assert.doesNotMatch(body, /background/, `${selector} has no card background`)
    assert.doesNotMatch(body, /border-radius/, `${selector} has no card radius`)
    assert.doesNotMatch(body, /box-shadow/, `${selector} has no card shadow`)
    if (allowed !== '') assert.match(body, new RegExp(allowed))
  }

  // The live status area hugs the root requirement without a card shell; each row is
  // one ellipsis line.
  assertFlat('.bt-timeline-live{')
  assert.match(ruleFor('.bt-timeline-live{'), /margin-top:-8px/)
  assert.match(ruleFor('.bt-timeline-live-row{'), /min-width:0/)
  assert.match(ruleFor('.bt-timeline-live-phrase{'), /overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)

  // Fully flattened cards: the root requirement keeps only a bottom hairline and
  // nodes/empty state have no card shell at all.
  const reqRule = ruleFor('.bt-timeline-req{')
  assert.doesNotMatch(reqRule, /(?:^|;)border:/)
  assert.doesNotMatch(reqRule, /background|border-radius|box-shadow/)
  assert.match(reqRule, /border-bottom:\.5px solid var\(--bt-line\)/)
  assertFlat('.bt-timeline-node{')
  assertFlat('.bt-timeline-node[data-kind=event]{')
  assertFlat('.bt-timeline-node[data-kind=subagent]{')
  assertFlat('.bt-timeline-node[data-delivery=subtask]{', '--bt-tl-mark-ring:')
  assertFlat('.bt-timeline-empty{')

  // Continuous rail plus per-node marker/connector pseudoelements.
  assert.match(timelineCss, /\.bt-timeline-list\{[^}]*position:relative[^}]*padding:0 0 0 30px/)
  const railRule = ruleFor('.bt-timeline-list::before{')
  assert.match(railRule, /left:9\.5px;top:9px;bottom:9px;width:1px/)
  assert.match(railRule, /background:linear-gradient\(to bottom,transparent,var\(--bt-line-2\) 12px,var\(--bt-line-2\) calc\(100% - 12px\),transparent\)/)
  const markerRule = ruleFor('.bt-timeline-node::before{')
  assert.match(markerRule, /border:var\(--bt-tl-mark-line,0\)/)
  assert.match(markerRule, /border-radius:var\(--bt-tl-mark-shape,50%\)/)
  assert.match(markerRule, /background:var\(--bt-tl-mark-fill,var\(--bt-ink-3\)\)/)
  assert.match(markerRule, /box-shadow:var\(--bt-tl-mark-ring,none\)/)
  assert.match(markerRule, /transform:var\(--bt-tl-mark-turn,none\)/)
  assert.match(ruleFor('.bt-timeline-node::after{'), /left:calc\(-20px \+ var\(--bt-tl-mark-size,10px\) \/ 2\)/)

  // Markers differ by content type on both color and shape/outline.
  const marker = selector => ruleFor(`.bt-timeline-node${selector}`)
  const commentHuman = marker('[data-kind=comment][data-author-kind=person]')
  const commentBot = marker('[data-kind=comment][data-author-kind=agent]')
  assert.match(commentHuman, /--bt-tl-mark-fill:var\(--bt-ink-3\)/)
  assert.match(commentBot, /--bt-tl-mark-fill:var\(--bt-accent\)/)
  assert.match(commentBot, /--bt-tl-mark-ring:/)
  assert.notEqual(commentHuman, commentBot, 'human and Bot comments use different markers')

  const claimed = marker('[data-kind=event][data-event-type="task.claimed"]')
  const completed = marker('[data-kind=event][data-event-type="task.completed"]')
  const dispatched = marker('[data-kind=event][data-event-type="task.dispatched"]')
  const ready = marker('[data-kind=event][data-event-type="task.ready"]')
  const blocked = marker('[data-kind=event][data-event-type="task.blocked"]')
  const failed = marker('[data-kind=event][data-event-type="task.failed"]')
  const canceled = marker('[data-kind=event][data-event-type="task.canceled"]')
  const archived = marker('[data-kind=event][data-event-type="task.archived"]')
  const released = marker('[data-kind=event][data-event-type="task.released"]')
  const needsChanged = marker('[data-kind=event][data-event-type="task.needs_changed"]')
  const expired = marker('[data-kind=event][data-event-type="task.expired"]')
  assert.match(claimed, /--bt-tl-mark-fill:var\(--bt-star\)/)
  assert.match(completed, /--bt-tl-mark-fill:var\(--bt-green\)/)
  assert.match(dispatched, /--bt-tl-mark-fill:var\(--bt-accent\)/)
  assert.match(ready, /--bt-tl-mark-fill:var\(--bt-main\);--bt-tl-mark-line:1\.5px solid var\(--bt-accent\)/)
  assert.match(blocked, /--bt-tl-mark-fill:var\(--bt-warn\)/)
  assert.match(failed, /--bt-tl-mark-fill:var\(--bt-danger\);--bt-tl-mark-shape:0;--bt-tl-mark-turn:rotate\(45deg\)/)
  assert.match(canceled, /--bt-tl-mark-line:1\.5px solid var\(--bt-ink-3\)/)
  assert.match(archived, /--bt-tl-mark-line:1\.5px solid var\(--bt-ink-3\);--bt-tl-mark-shape:0/)
  assert.match(released, /--bt-tl-mark-line:1\.5px solid var\(--bt-ink-2\)/)
  assert.match(needsChanged, /task\.needs_changed/)
  assert.match(expired, /--bt-tl-mark-line:1\.5px solid var\(--bt-ink-3\)/)
  assert.equal(new Set([claimed, completed, dispatched, ready, blocked, failed, canceled, archived, released, expired]).size, 10, 'every event type has its own marker rule')
  assert.notEqual(claimed, completed)
  assert.match(marker('[data-kind=subagent]'), /--bt-tl-mark-fill:var\(--bt-accent-soft\);--bt-tl-mark-line:1\.5px solid var\(--bt-accent\);--bt-tl-mark-shape:0;--bt-tl-mark-turn:rotate\(45deg\)/)
  assert.match(marker('[data-delivery=subtask]'), /--bt-tl-mark-ring:0 0 0 2px var\(--bt-main\),0 0 0 3\.5px var\(--bt-accent\)/)
  assert.match(marker('[data-delivery=subtask][data-kind]'), /--bt-tl-mark-size:12px/)

  // Root requirement and every node content share one ExpandableTimelineBlock
  // with real overflow detection and the translated Show more / Show less toggle.
  assert.equal(REQUIREMENT_COLLAPSED_MAX_HEIGHT, 150)
  const appSource = source('../src/client/task-timeline-app.js')
  assert.match(appSource, /export function ExpandableTimelineBlock\(/)
  assert.match(appSource, /REQUIREMENT_COLLAPSED_MAX_HEIGHT/)
  assert.match(appSource, /node\.scrollHeight/)
  assert.match(appSource, /t\('Show more'\)/)
  assert.match(appSource, /t\('Show less'\)/)
  assert.match(appSource, /'aria-expanded': expanded/)
  assert.match(appSource, /'aria-controls': id/)
  assert.match(appSource, /'data-collapsed':/)
  assert.match(appSource, /'data-expanded':/)
  assert.match(appSource, /'data-overflow':/)
  assert.match(appSource, /target\.closest\('a,button,input,textarea,select,\[role=link\],\[role=button\]'\)/)
  assert.match(appSource, /className: 'bt-timeline-md bt-timeline-node-md bt-timeline-block-content'/)
  assert.match(appSource, /className: 'bt-timeline-detail bt-timeline-block-content'/)
  assert.match(appSource, /className: 'bt-timeline-session bt-timeline-block-content'/)
  assert.match(appSource, /className: 'bt-timeline-md bt-timeline-req-md bt-timeline-block-content'/)
  assert.match(appSource, /expandedBlocks\.has\(node\.key\)/)
  assert.match(appSource, /'data-parent-task': node\.parent \|\| undefined/)
  assert.match(appSource, /'data-kind': 'state', 'data-state': 'canceled'/)
  assert.match(timelineCss, /\.bt-timeline-req-md\{position:relative;max-height:150px;overflow:hidden\}/)
  assert.match(timelineCss, /\.bt-timeline-req-body\[data-expanded=true\] \.bt-timeline-req-md\{max-height:none;overflow:visible\}/)
  assert.match(timelineCss, /\.bt-timeline-req-md\[data-collapsed=true\]::after\{[^}]*linear-gradient\(to bottom,transparent,var\(--bt-main\) 88%\)/)
  assert.match(timelineCss, /\.bt-timeline-req-toggle\{[^}]*border:0;border-radius:4px;background:none;color:var\(--bt-accent\)/)
  assert.match(timelineCss, /\.bt-timeline-block-content,\.bt-timeline-node-md,\.bt-timeline-detail,\.bt-timeline-session\{position:relative;max-height:150px;overflow:hidden\}/)
  assert.match(timelineCss, /\.bt-timeline-block\[data-expanded=true\] \.bt-timeline-block-content\{max-height:none;overflow:visible\}/)
  assert.match(timelineCss, /\.bt-timeline-tag\[data-kind=state\]\[data-state=canceled\]\{[^}]*var\(--bt-ink-3\)/)
  assert.match(timelineCss, /\.bt-timeline-node-md\[data-collapsed=true\]::after,\.bt-timeline-detail\[data-collapsed=true\]::after,\.bt-timeline-session\[data-collapsed=true\]::after,\.bt-timeline-block-content\[data-collapsed=true\]::after\{[^}]*linear-gradient\(to bottom,transparent,var\(--bt-main\) 88%\)/)
})


test('buildTaskTimeline keeps canceled and parent-only grandchild deliveries under the big-task root', () => {
  const payload = {
    rootId: '500',
    requestedId: '502',
    root: { id: '500', title: 'Big task', state: 'claimed', needs: [] },
    message: {
      id: '500',
      text: 'Big task requirement',
      createdAt: '2026-12-24T00:00:01.000Z',
      author: { name: 'lead', kind: 'person' },
      task: { title: 'Big task', state: 'claimed', needs: [] },
    },
    tasks: [
      { id: '500', title: 'Big task', state: 'claimed', needs: [], parent: null },
      { id: '501', title: 'Parent-only child', state: 'ready', needs: [], parent: '500' },
      { id: '502', title: 'Grandchild task', state: 'claimed', needs: [], parent: '501' },
      { id: '503', title: 'Canceled child', state: 'canceled', needs: [], parent: '500' },
    ],
    replies: [
      { id: 'r0', text: 'Root comment', createdAt: '2026-12-24T00:00:02.000Z', author: { name: 'lead', kind: 'person' }, taskId: '500', taskTitle: 'Big task', taskState: 'claimed', isSubtask: false },
      { id: 'r-cancel', text: 'Canceled child delivery', createdAt: '2026-12-24T00:00:04.000Z', author: { name: 'lead', kind: 'person' }, taskId: '503', taskTitle: 'Canceled child', taskState: 'canceled', parent: '500', isSubtask: true, depth: 1 },
      { id: 'r-grand', text: 'Grandchild delivery', createdAt: '2026-12-24T00:00:05.000Z', author: { name: 'Coder', kind: 'agent' }, taskId: '502', taskTitle: 'Grandchild task', taskState: 'claimed', parent: '501', isSubtask: true, depth: 2 },
    ],
    events: [
      { type: 'task.canceled', cursor: '3', createdAt: '2026-12-24T00:00:03.000Z', payload: { reason: 'Dropped' }, actor: { name: 'Chief', kind: 'agent' }, message: { id: '503' }, taskId: '503', taskTitle: 'Canceled child', taskState: 'canceled', parent: '500', isSubtask: true, depth: 1 },
    ],
    subagentSessions: [
      { sessionId: 'sub-grand', label: 'Explorer', state: 'ended', at: '2026-12-24T00:00:06.000Z', taskId: '502', taskTitle: 'Grandchild task', taskState: 'claimed', parent: '501', isSubtask: true, depth: 2 },
    ],
  }
  const timeline = plain(buildTaskTimeline(payload, '502'))
  assert.equal(timeline.rootId, '500')
  assert.equal(timeline.requestedId, '502')
  assert.equal(timeline.fromSubtask, true)
  assert.equal(timeline.requestedTitle, 'Grandchild task')
  assert.equal(timeline.root.title, 'Big task')
  assert.deepEqual(timeline.nodes.map(node => [node.kind, node.taskId, node.isSubtask, node.taskTitle, node.taskState, node.parent]), [
    ['comment', '500', false, 'Big task', 'claimed', ''],
    ['event', '503', true, 'Canceled child', 'canceled', '500'],
    ['comment', '503', true, 'Canceled child', 'canceled', '500'],
    ['comment', '502', true, 'Grandchild task', 'claimed', '501'],
    ['subagent', '502', true, 'Grandchild task', 'claimed', '501'],
  ])
  const canceled = timeline.nodes.filter(node => node.taskId === '503')
  assert.equal(canceled.length, 2, 'both canceled child comment and state delivery stay in the root timeline')
  assert.equal(canceled.every(node => node.isSubtask && node.taskState === 'canceled' && node.parent === '500'), true)
  assert.equal(canceled[0].label, 'Canceled')
  assert.equal(timeline.nodes.find(node => node.kind === 'subagent').parent, '501')
})

test('buildTaskTimeline keeps task assignees, claim times and active subagent metadata', () => {
  const payload = {
    rootId: '600',
    requestedId: '601',
    message: {
      id: '600',
      text: 'Big requirement',
      createdAt: '2026-12-24T00:00:01.000Z',
      author: { name: 'lead', kind: 'person' },
      task: { title: 'Big task', state: 'claimed', needs: [], for: 'local:user:k+Chief' },
    },
    root: { id: '600', title: 'Big task', state: 'claimed', needs: [] },
    tasks: [
      { id: '600', title: 'Big task', state: 'claimed', needs: [] },
      { id: '601', title: 'Child with direct assignee', state: 'claimed', needs: ['600'], assignee: 'Coder UI' },
      { id: '602', title: 'Child with task for', state: 'completed', needs: ['600'], task: { for: 'local:user:k+Writer' } },
    ],
    replies: [],
    events: [
      {
        type: 'task.claimed', cursor: '2', createdAt: '2026-12-24T00:00:07.000Z',
        taskId: '601', taskTitle: 'Child with direct assignee', taskState: 'claimed', isSubtask: true,
        message: { id: '601' },
      },
    ],
    subagentSessions: [
      {
        sessionId: 'sub-a', label: 'Explorer', name: 'Coder UI', state: 'started',
        startedAt: '2026-12-24T00:00:08.000Z', at: '2026-12-24T00:00:08.000Z',
        taskId: '601', taskTitle: 'Child with direct assignee', taskState: 'claimed', isSubtask: true,
      },
    ],
  }
  const timeline = plain(buildTaskTimeline(payload, '601'))
  assert.deepEqual(timeline.tasks.map(task => [task.id, task.state, task.assignee]), [
    ['600', 'claimed', 'Chief'],
    ['601', 'claimed', 'Coder UI'],
    ['602', 'completed', 'Writer'],
  ])
  assert.equal(timeline.tasks.find(task => task.id === '601').claimedAt, Date.parse('2026-12-24T00:00:07.000Z'))
  assert.equal(timeline.subagentSessions.length, 1)
  const subagent = timeline.subagentSessions[0]
  assert.equal(subagent.sessionId, 'sub-a')
  assert.equal(subagent.label, 'Explorer')
  assert.equal(subagent.name, 'Coder UI')
  assert.equal(subagent.state, 'started')
  assert.equal(subagent.taskId, '601')
  assert.equal(subagent.taskState, 'claimed')
  assert.equal(subagent.startedAt, Date.parse('2026-12-24T00:00:08.000Z'))
})

test('buildTaskLiveRows lists only claimed tasks and started subagents with tool phrases and fallbacks', () => {
  const payload = {
    rootId: '700',
    requestedId: '701',
    message: {
      id: '700',
      text: 'Root requirement',
      createdAt: '2026-12-24T00:00:01.000Z',
      author: { name: 'lead', kind: 'person' },
      task: { title: 'Root task', state: 'claimed', needs: [], for: 'local:user:k+Chief' },
    },
    root: { id: '700', title: 'Root task', state: 'claimed', needs: [] },
    tasks: [
      { id: '700', title: 'Root task', state: 'claimed', needs: [] },
      { id: '701', title: 'Implement UI', state: 'claimed', needs: ['700'], assignee: 'Coder UI' },
      { id: '702', title: 'Ready child', state: 'ready', needs: ['700'], assignee: 'Coder UI' },
      { id: '703', title: 'Blocked child', state: 'blocked', needs: ['700'], assignee: 'Chief' },
      { id: '704', title: 'Completed child', state: 'completed', needs: ['700'], assignee: 'Writer' },
    ],
    replies: [],
    events: [
      {
        type: 'task.claimed', cursor: '2', createdAt: '2026-12-24T00:00:10.000Z',
        taskId: '701', taskTitle: 'Implement UI', taskState: 'claimed', isSubtask: true,
        message: { id: '701' },
      },
    ],
    subagentSessions: [
      { sessionId: 'sub-a', label: 'Explorer', state: 'started', at: '2026-12-24T00:00:11.000Z', taskId: '701', taskTitle: 'Implement UI', taskState: 'claimed', isSubtask: true },
      { sessionId: 'sub-b', label: 'Hidden ready', state: 'started', at: '2026-12-24T00:00:12.000Z', taskId: '702', taskTitle: 'Ready child', taskState: 'ready', isSubtask: true },
      { sessionId: 'sub-c', label: 'Ended', state: 'ended', at: '2026-12-24T00:00:13.000Z', taskId: '701', taskTitle: 'Implement UI', taskState: 'claimed', isSubtask: true },
      { sessionId: 'sub-d', label: 'Root worker', state: 'started', at: '2026-12-24T00:00:14.000Z', taskId: '700', taskTitle: 'Root task', taskState: 'claimed', isSubtask: false },
    ],
  }
  const timeline = plain(buildTaskTimeline(payload, '701'))
  const roster = {
    bots: [
      { id: 'chief', name: 'Chief' },
      { id: 'coder', name: 'Coder UI' },
      { id: 'writer', name: 'Writer' },
    ],
  }
  const workBots = {
    chief: { since: 100000, tool: 'read', target: 'foo.ts' },
    coder: { since: 200000, tool: 'bash' },
  }
  const activityMap = { chief: 'working', coder: 'waiting' }
  const rows = plain(buildTaskLiveRows(timeline, { roster, workBots, activityMap }))

  assert.deepEqual(rows.map(row => row.key), ['task:700', 'task:701', 'subagent:sub-a', 'subagent:sub-d'])
  assert.deepEqual(rows.map(row => row.kind), ['task', 'task', 'subagent', 'subagent'])
  assert.deepEqual(rows.map(row => row.taskId), ['700', '701', '701', '700'])
  assert.equal(rows.some(row => ['702', '703', '704'].includes(row.taskId) && row.kind === 'task'), false, 'only claimed tasks render live rows')

  const rootRow = rows[0]
  assert.equal(rootRow.agent, 'Chief')
  assert.equal(rootRow.status.status, 'working')
  assert.match(rootRow.status.phrase, /Opening a file · foo\.ts/)
  assert.equal(rootRow.status.since, 100000)
  assert.equal(rootRow.bot.id, 'chief')

  const coderRow = rows[1]
  assert.equal(coderRow.agent, 'Coder UI')
  assert.equal(coderRow.status.status, 'waiting')
  assert.match(coderRow.status.phrase, /Waiting · Running shell commands/)
  assert.equal(coderRow.status.since, 200000)

  const subExplorer = rows[2]
  assert.equal(subExplorer.agent, 'Explorer')
  assert.equal(subExplorer.taskTitle, 'Implement UI')
  assert.equal(subExplorer.kind, 'subagent')
  assert.match(subExplorer.status.phrase, /Waiting · Running shell commands/)
  const subRoot = rows[3]
  assert.equal(subRoot.agent, 'Root worker')
  assert.equal(subRoot.kind, 'subagent')
  assert.match(subRoot.status.phrase, /Opening a file · foo\.ts/)

  // Missing doing falls back to the shimmering Working label; elapsed uses the claim time.
  const idleRows = plain(buildTaskLiveRows(timeline, { roster, workBots: {}, activityMap: {} }))
  assert.equal(idleRows[0].status.phrase, 'Working')
  assert.equal(idleRows[0].status.since, undefined)
  assert.equal(idleRows[1].status.phrase, 'Working')
  assert.equal(idleRows[1].status.since, Date.parse('2026-12-24T00:00:10.000Z'))

  // Work updates change the phrase; waiting/alert activity labels stay clear.
  const edited = plain(buildTaskLiveRows(timeline, {
    roster,
    workBots: { ...workBots, coder: { since: 200000, tool: 'edit', target: 'lib.js' } },
    activityMap: { chief: 'alert', coder: 'working' },
  }))
  assert.equal(edited[1].status.phrase, 'Writing changes · lib.js')
  assert.equal(edited[1].status.status, 'working')
  assert.equal(edited[0].status.status, 'alert')
  assert.match(edited[0].status.phrase, /^Needs your decision · Opening a file · foo\.ts/)

  // Subagents with no available doing still get a separate generic row.
  const genericSub = plain(buildTaskLiveRows(timeline, {
    roster,
    workBots: { chief: { since: 100000, tool: 'read', target: 'foo.ts' } },
    activityMap: { chief: 'working' },
  }))
  const generic = genericSub.find(row => row.key === 'subagent:sub-a')
  assert.equal(generic.status.phrase, 'Working')
  assert.equal(generic.kind, 'subagent')

  // No claimed task means no live rows at all.
  assert.deepEqual(plain(buildTaskLiveRows({
    ...timeline,
    tasks: timeline.tasks.map(task => ({ ...task, state: 'completed' })),
  }, { roster, workBots, activityMap })), [])
})

test('live status helpers map tools, fallbacks and assignees', () => {
  assert.equal(isClaimedState(' Claimed '), true)
  assert.equal(isClaimedState('ready'), false)
  assert.deepEqual(plain(liveStatusOf({ since: 5000, tool: 'read', target: 'foo.ts' }, 'working')), {
    status: 'working',
    phrase: 'Opening a file · foo.ts',
    doing: { since: 5000, tool: 'read', target: 'foo.ts' },
    since: 5000,
    activity: 'working',
  })
  assert.equal(liveStatusOf(undefined, undefined, 7000).phrase, 'Working')
  assert.equal(liveStatusOf(undefined, undefined, 7000).since, 7000)
  assert.equal(liveStatusOf({ since: 1, tool: 'bash' }, 'waiting').phrase, 'Waiting · Running shell commands')
  assert.equal(liveStatusOf({ since: 1, tool: 'edit', target: 'x.js' }, 'working').phrase, 'Writing changes · x.js')
  const roster = { bots: [{ id: 'coder', name: 'Coder UI' }] }
  const matched = liveStatusForAssignee({ assignee: 'Coder UI', roster, workBots: { coder: { since: 3, tool: 'read', target: 'a.js' } }, activityMap: { coder: 'working' } })
  assert.equal(matched.bot.id, 'coder')
  assert.equal(matched.agentName, 'Coder UI')
  assert.equal(matched.phrase, 'Opening a file · a.js')
  const fallback = liveStatusForAssignee({ assignee: '', roster })
  assert.equal(fallback.bot, null)
  assert.equal(fallback.agentName, 'Unassigned')
  assert.equal(fallback.phrase, 'Working')
})
