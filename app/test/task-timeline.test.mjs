// Task timeline Side App: root requirement header, chronological subtask deliveries,
// root-thread comment composer, polling/error states, Agent Chat entry, and lazy placement.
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
const REPO = dirname(APP)
const nodeRequire = createRequire(import.meta.url)
const React = nodeRequire('react')
const ReactDOM = nodeRequire('react-dom')
const ReactDOMClient = nodeRequire('react-dom/client')

const markdownCalls = []
const { outputFiles } = await build({
  stdin: {
    contents: "export { TaskTimelineView, TASK_TIMELINE_POLL_MS, buildTaskTimeline } from '../ds-bot/src/client/task-timeline-app.js'\nexport { fetchBoardTaskTimeline, postBoardTaskComment } from '../ds-bot/src/client/board-tasks-fetch.js'\n",
    resolveDir: APP,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  nodePaths: [fileURLToPath(new URL('../node_modules', import.meta.url))],
  external: ['react', 'react-dom', 'react-dom/client'],
  plugins: [{
    name: 'task-timeline-stubs',
    setup(bundler) {
      bundler.onResolve({ filter: /dsh-primitives\.js$/ }, () => ({ path: 'dsh-primitives', namespace: 'task-timeline-stub' }))
      bundler.onLoad({ filter: /.*/, namespace: 'task-timeline-stub' }, () => ({
        contents: `import { createElement as h } from 'react'\nexport const writeClipboard = async () => true\nexport const MarkdownText = ({ text, labels }) => { globalThis.__markdownCalls?.push({ text, labels }); return h('div', { className: 'md_markdown bt-md', 'data-markdown-text': text }, text) }`,
        resolveDir: APP,
        loader: 'js',
      }))
    },
  }],
})

const dom = installMiniDom()
const { document, window } = dom
const storage = new Map()
const localStorageStub = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => { storage.set(key, String(value)) },
  removeItem: key => { storage.delete(key) },
}
window.localStorage = localStorageStub
window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
window.innerWidth = 1280
window.innerHeight = 800
window.requestAnimationFrame = cb => { cb(); return 1 }
window.cancelAnimationFrame = () => {}
document.hidden = false
globalThis.IS_REACT_ACT_ENVIRONMENT = true
globalThis.__markdownCalls = markdownCalls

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
const { TaskTimelineView, TASK_TIMELINE_POLL_MS } = sandbox.module.exports

const jsonResponse = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })
const resetHarness = () => {
  for (const host of Array.from(document.body.children)) host.remove()
  fetchImpl = async () => { throw new Error('fetch not configured') }
  fetchCalls = []
  intervals.length = 0
  nextIntervalId = 1
  document.hidden = false
  storage.clear()
  markdownCalls.length = 0
}
const settle = async (ms = 0) => {
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
}
const reactProps = (el) => {
  const key = Object.keys(el).find(name => name.startsWith('__reactProps$'))
  return key ? el[key] : {}
}
const click = async (el) => {
  assert.ok(el, 'expected element to click')
  await React.act(async () => {
    reactProps(el).onClick?.({ preventDefault() {}, stopPropagation() {}, currentTarget: el, target: el })
  })
}
const change = async (el, value) => {
  await React.act(async () => {
    reactProps(el).onChange?.({ target: { value } })
  })
}
const keydown = async (el, patch = {}) => {
  const event = {
    key: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false,
    isComposing: false, nativeEvent: {}, prevented: 0,
    preventDefault() { this.prevented += 1 },
    ...patch,
  }
  await React.act(async () => { reactProps(el).onKeyDown?.(event) })
  return event
}
const mount = async (props) => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = ReactDOMClient.createRoot(host)
  await React.act(async () => { root.render(React.createElement(TaskTimelineView, props)) })
  await settle()
  return {
    host,
    async rerender(next) {
      await React.act(async () => { root.render(React.createElement(TaskTimelineView, next)) })
      await settle()
    },
    async unmount() {
      await React.act(async () => { root.unmount() })
      host.remove()
    },
  }
}
const byClass = className => Array.from(document.body.querySelectorAll(`.${className}`))
const text = el => el?.textContent ?? ''
const plain = value => JSON.parse(JSON.stringify(value))

const rootMessage = {
  id: '100',
  channel: 'dsh/DS-Bot',
  text: '# Root requirement\n\nFull **root** body',
  createdAt: '2026-12-24T00:00:01.000Z',
  author: { name: 'lead', kind: 'person' },
  labels: { 'board.task': 'claimed' },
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
    { id: 'r2', text: 'Subtask **comment** at 04', createdAt: '2026-12-24T00:00:04.000Z', author: { name: 'Coder', kind: 'agent' }, taskId: '102', taskTitle: 'Child delivery task', taskState: 'completed', isSubtask: true },
    { id: 'r1', text: 'Root comment at 02', createdAt: '2026-12-24T00:00:02.000Z', author: { name: 'lead', kind: 'person' }, taskId: '100', taskTitle: 'Root requirement', taskState: 'claimed', isSubtask: false },
  ],
  events: [
    { type: 'task.created', cursor: '1', createdAt: '2026-12-24T00:00:01.000Z', message: rootMessage, payload: { task: 'claimed' } },
    { type: 'task.claimed', cursor: '3', createdAt: '2026-12-24T00:00:03.000Z', payload: { by: {} }, actor: { name: 'Chief', kind: 'agent' }, message: rootMessage, taskId: '100', taskTitle: 'Root requirement', taskState: 'claimed', isSubtask: false },
    { type: 'task.dispatched', cursor: '2', createdAt: '2026-12-24T00:00:02.500Z', payload: { member: 'Chief' }, actor: { name: 'lead', kind: 'person' }, message: { id: '102' }, taskId: '102', taskTitle: 'Child delivery task', taskState: 'completed', isSubtask: true },
    { type: 'message.posted', cursor: '5', createdAt: '2026-12-24T00:00:04.000Z', message: { id: 'r2', text: 'Subtask **comment** at 04', createdAt: '2026-12-24T00:00:04.000Z', author: { name: 'Coder', kind: 'agent' } }, taskId: '102', taskTitle: 'Child delivery task', taskState: 'completed', isSubtask: true },
    { type: 'task.subagent', cursor: '4', createdAt: '2026-12-24T00:00:03.500Z', payload: { sessionId: 'sub-1', label: 'Explorer', state: 'started' }, message: { id: '102' }, taskId: '102', taskTitle: 'Child delivery task', taskState: 'completed', isSubtask: true },
    { type: 'unknown.event', cursor: '6', createdAt: '2026-12-24T00:00:09.000Z', payload: { hidden: true } },
  ],
  subagentSessions: [
    { sessionId: 'sub-1', label: 'Explorer', state: 'ended', at: '2026-12-24T00:00:05.000Z', taskId: '102', taskTitle: 'Child delivery task', taskState: 'completed', isSubtask: true },
  ],
})

const rosterOf = (extra = {}) => ({
  byId: { 'bot-chief': { id: 'bot-chief', name: 'Chief' } },
  bots: [{ id: 'bot-chief', name: 'Chief' }],
  prefs: {},
  ...extra,
})

const routeFetch = ({ timeline = () => timelinePayload(), post = null } = {}) => async (url, init = {}) => {
  const target = String(url)
  if (target.startsWith('api/rs-board.read')) {
    assert.match(target, /\?view=task-timeline&id=/)
    const value = typeof timeline === 'function' ? timeline(target, init) : timeline
    if (value && value.__pending) return value.promise
    if (value && value.__error) return jsonResponse({ error: value.__error }, value.status ?? 500)
    return jsonResponse(value)
  }
  if (target === 'api/rs-board.post') {
    if (typeof post === 'function') return post(JSON.parse(init.body ?? '{}'), init)
    return jsonResponse({ ok: true, message: { id: 'm-new' } })
  }
  throw new Error(`unexpected fetch: ${target}`)
}

test('TaskTimelineView shows the root requirement header and explicit chronological subtask deliveries', async () => {
  resetHarness()
  const pending = Promise.withResolvers()
  let mode = 'pending'
  fetchImpl = async (url, init = {}) => {
    if (String(url).startsWith('api/rs-board.read')) {
      if (mode === 'pending') return pending.promise
      return jsonResponse(timelinePayload())
    }
    throw new Error(`unexpected fetch: ${String(url)}`)
  }
  const chatCalls = []
  const actions = { openAgentChat: (botId, sessionId) => chatCalls.push([botId, sessionId]) }
  const view = await mount({
    taskId: '102', sessionId: 'sess-main',
    roster: rosterOf({ bots: [{ id: 'bot-chief', name: 'Chief', avatar: { image: 'data:image/png;base64,fenix' } }] }),
    actions,
  })
  await settle()
  assert.equal(text(document.body.querySelector('.bt-sapp-empty')), 'Loading…')
  assert.equal(fetchCalls.length, 1)
  assert.equal(String(fetchCalls[0][0]), 'api/rs-board.read?view=task-timeline&id=102')
  assert.equal(fetchCalls[0][1].credentials, 'same-origin')
  assert.equal(fetchCalls[0][1].cache, 'no-store')

  mode = 'payload'
  pending.resolve(jsonResponse(timelinePayload()))
  await settle(10)

  const req = document.body.querySelector('.bt-timeline-req')
  assert.ok(req)
  assert.equal(req.getAttribute('data-root-id'), '100')
  assert.equal(req.getAttribute('data-state'), 'claimed')
  assert.equal(text(req.querySelector('.bt-timeline-req-title')), 'Root requirement')
  assert.equal(req.querySelector('.md_markdown')?.getAttribute('data-markdown-text'), '# Root requirement\n\nFull **root** body')
  assert.ok(text(req.querySelector('.bt-timeline-meta')).includes('@Chief'))
  assert.ok(text(req.querySelector('.bt-timeline-meta')).includes('#90'))
  const metaVal = req.querySelector('.bt-timeline-meta-val')
  const rootAvatar = metaVal.querySelector('.bt-name-ava')
  assert.ok(rootAvatar, 'root assignee renders an inline Bot avatar')
  const metaKids = Array.from(metaVal.childNodes)
  const metaNameAt = metaKids.findIndex(node => node.nodeType === 3 && node.textContent.includes('@Chief'))
  const metaAvatarAt = metaKids.findIndex(node => node.nodeType === 1 && node.classList.contains('bt-name-ava'))
  assert.ok(metaAvatarAt >= 0 && metaNameAt > metaAvatarAt, 'root avatar renders before the assignee name')
  assert.equal(rootAvatar.getAttribute('aria-hidden'), 'true')
  assert.equal(rootAvatar.getAttribute('title'), 'Chief')
  assert.equal(rootAvatar.querySelector('.bt-badge'), null, 'inline avatar has no state badge')
  const rootMark = rootAvatar.querySelector('.bt-mark')
  assert.equal(rootMark.getAttribute('data-shape'), 'image')
  assert.equal(rootMark.style.width, '15px')
  const rootImg = rootAvatar.querySelector('.bt-mark-img')
  assert.equal(rootImg.localName, 'img')
  assert.equal(rootImg.getAttribute('src'), 'data:image/png;base64,fenix')
  assert.equal(rootImg.getAttribute('alt'), '')
  assert.equal(text(req.querySelector('.bt-timeline-state')), 'Claimed')
  assert.equal(req.querySelector('.bt-timeline-state')?.getAttribute('data-state'), 'claimed')
  const from = req.querySelector('.bt-timeline-from')
  assert.ok(text(from).includes('From subtask #102'))
  assert.ok(text(from).includes('Child delivery task'))

  const nodes = byClass('bt-timeline-node')
  assert.deepEqual(nodes.map(el => el.getAttribute('data-time')), [
    '2026-12-24T00:00:02.000Z',
    '2026-12-24T00:00:02.500Z',
    '2026-12-24T00:00:03.000Z',
    '2026-12-24T00:00:04.000Z',
    '2026-12-24T00:00:05.000Z',
  ])
  assert.deepEqual(nodes.map(el => el.getAttribute('data-kind')), ['comment', 'event', 'event', 'comment', 'subagent'])
  assert.deepEqual(nodes.map(el => el.getAttribute('data-delivery')), ['root', 'subtask', 'root', 'subtask', 'subtask'])
  assert.equal(document.body.textContent.includes('unknown.event'), false, 'unknown events are ignored')
  assert.equal(nodes.length, 5, 'task.created is the header and duplicate message.posted adds no node')

  const rootComment = nodes[0]
  assert.ok(text(rootComment).includes('Comment'))
  assert.ok(text(rootComment).includes('lead'))
  assert.ok(text(rootComment).includes('Root comment at 02'))
  assert.ok(rootComment.querySelector('.bt-timeline-time')?.textContent.length > 0)
  assert.equal(rootComment.getAttribute('data-author-kind'), 'person')
  assert.equal(rootComment.getAttribute('data-marker'), 'comment-human')
  assert.equal(rootComment.getAttribute('data-delivery-type'), 'comment')
  assert.equal(rootComment.getAttribute('data-event-type'), null)
  assert.equal(rootComment.querySelector('.bt-name-ava'), null, 'human comment authors stay plain text')

  const claimedNode = nodes.find(el => el.getAttribute('data-event-type') === 'task.claimed')
  assert.ok(claimedNode)
  assert.equal(claimedNode.getAttribute('data-kind'), 'event')
  assert.equal(claimedNode.getAttribute('data-delivery'), 'root')
  assert.equal(claimedNode.getAttribute('data-marker'), 'event-claimed')
  assert.equal(claimedNode.getAttribute('data-task-state'), 'claimed')
  assert.ok(text(claimedNode).includes('Claimed'))

  const subtaskNodes = nodes.filter(el => el.getAttribute('data-delivery') === 'subtask')
  for (const node of subtaskNodes) {
    assert.equal(node.getAttribute('data-task-id'), '102')
    assert.equal(node.getAttribute('data-task-title'), 'Child delivery task')
    assert.equal(node.getAttribute('data-is-subtask'), 'true')
    assert.ok(text(node).includes('Subtask delivery'))
    assert.ok(text(node).includes('#102 Child delivery task'))
    assert.ok(node.querySelector('.bt-timeline-time')?.textContent.length > 0, 'subtask delivery time stays visible')
  }
  const dispatchNode = subtaskNodes.find(el => el.getAttribute('data-kind') === 'event')
  assert.ok(text(dispatchNode).includes('Status change'))
  assert.ok(text(dispatchNode).includes('Dispatched'))
  assert.ok(text(dispatchNode).includes('@Chief'))
  assert.equal(dispatchNode.getAttribute('data-event-type'), 'task.dispatched')
  assert.equal(dispatchNode.getAttribute('data-marker'), 'event-dispatched')
  assert.equal(dispatchNode.getAttribute('data-delivery-type'), 'event')
  const subtaskComment = subtaskNodes.find(el => el.getAttribute('data-kind') === 'comment')
  assert.ok(text(subtaskComment).includes('Comment'))
  assert.ok(text(subtaskComment).includes('Coder'))
  assert.equal(subtaskComment.querySelector('.md_markdown')?.getAttribute('data-markdown-text'), 'Subtask **comment** at 04')
  assert.equal(subtaskComment.getAttribute('data-author-kind'), 'agent')
  assert.equal(subtaskComment.getAttribute('data-marker'), 'comment-bot')
  assert.equal(subtaskComment.getAttribute('data-delivery-type'), 'comment')
  const subagentNode = subtaskNodes.find(el => el.getAttribute('data-kind') === 'subagent')
  assert.ok(text(subagentNode).includes('Subagent session'))
  assert.ok(text(subagentNode).includes('Explorer'))
  assert.ok(text(subagentNode).includes('Ended'))
  assert.ok(text(subagentNode).includes('sub-1'))
  assert.ok(subagentNode.querySelector('.bt-timeline-node-icon')?.querySelector('svg'), 'subagent session node shows an icon')
  assert.ok(subagentNode.querySelector('.bt-timeline-time')?.textContent.length > 0)
  assert.equal(subagentNode.getAttribute('data-marker'), 'subagent')
  assert.equal(subagentNode.getAttribute('data-substate'), 'ended')
  assert.equal(subagentNode.getAttribute('data-event-type'), null)
  const markers = [...new Set(nodes.map(el => el.getAttribute('data-marker')))]
  assert.ok(markers.includes('comment-human'))
  assert.ok(markers.includes('comment-bot'))
  assert.ok(markers.includes('event-claimed'))
  assert.ok(markers.includes('event-dispatched'))
  assert.ok(markers.includes('subagent'))
  assert.equal(markers.length, 5, 'each marker kind/type is exposed on the node')
  assert.ok(subtaskComment.getAttribute('data-marker') !== rootComment.getAttribute('data-marker'), 'human and Bot comments differ by marker')

  const chat = document.body.querySelector('.bt-timeline-chat')
  assert.ok(chat)
  assert.equal(text(chat), 'Agent chat')
  await click(chat)
  assert.deepEqual(plain(chatCalls), [['bot-chief', 'sess-main']])

  await view.rerender({ taskId: '102', sessionId: 'sess-main', roster: { bots: [] }, actions })
  assert.equal(document.body.querySelector('.bt-timeline-chat'), null, 'no Agent Chat button when the root assignee matches no Bot')
  assert.equal(document.body.querySelector('.bt-name-ava'), null, 'unmatched root assignee renders no avatar')
  assert.ok(text(document.body.querySelector('.bt-timeline-meta')).includes('@Chief'), 'unmatched root assignee keeps its text')
  await view.unmount()
})

test('TaskTimelineView composer posts to the root thread, handles Enter/Shift+Enter/IME, refreshes and keeps failures', async () => {
  resetHarness()
  let items = [{ id: 'r1', text: 'Existing comment', createdAt: '2026-12-24T00:00:02.000Z', author: { name: 'lead', kind: 'person' }, taskId: '100', taskTitle: 'Root requirement', taskState: 'claimed', isSubtask: false }]
  const timelineState = () => ({
    ...timelinePayload(),
    requestedId: '102',
    replies: items,
    events: [],
    subagentSessions: [],
    tasks: [{ id: '100', title: 'Root requirement', state: 'claimed', needs: ['90'] }, { id: '102', title: 'Child delivery task', state: 'completed', needs: ['100'] }],
  })
  const posts = []
  let mode = 'pending'
  const postPending = Promise.withResolvers()
  let postRefused = false
  fetchImpl = routeFetch({
    timeline: () => timelineState(),
    post: (body, init) => {
      posts.push([body, init])
      if (postRefused) return Promise.resolve(jsonResponse({ ok: false, error: 'Post refused' }, 400))
      const addComment = () => {
        items = [...items, { id: 'm-new', text: body.text, createdAt: '2026-12-24T00:00:06.000Z', author: { name: 'KonghaYao', kind: 'person' }, taskId: '100', taskTitle: 'Root requirement', taskState: 'claimed', isSubtask: false }]
        return jsonResponse({ ok: true, message: { id: 'm-new' } })
      }
      if (mode === 'pending') return postPending.promise.then(addComment)
      return Promise.resolve(addComment())
    },
  })
  const actions = { openAgentChat: () => {} }
  const view = await mount({ taskId: '102', sessionId: 'sess-main', roster: rosterOf(), actions })
  await settle(10)
  const textarea = () => document.body.querySelector('textarea')
  const send = () => document.body.querySelector('.bt-side-send')
  assert.equal(send().disabled, true, 'empty composer disables send')
  await change(textarea(), '  Nice **work**  ')
  assert.equal(send().disabled, false)

  const shiftEvent = await keydown(textarea(), { shiftKey: true })
  assert.equal(shiftEvent.prevented, 0, 'Shift+Enter keeps the newline')
  assert.equal(posts.length, 0)
  const composingEvent = await keydown(textarea(), { isComposing: true })
  assert.equal(composingEvent.prevented, 0, 'IME confirmation Enter does not send')
  assert.equal(posts.length, 0)

  const enterEvent = await keydown(textarea())
  assert.equal(enterEvent.prevented, 1)
  assert.equal(posts.length, 1)
  assert.equal(posts[0][0].text, 'Nice **work**')
  assert.equal(posts[0][0].replyTo, '100', 'comment posts to the root task thread, not the clicked subtask')
  assert.deepEqual(plain(posts[0][0]), { text: 'Nice **work**', replyTo: '100' })
  assert.equal(String(fetchCalls.find(([url]) => String(url) === 'api/rs-board.post')[0]), 'api/rs-board.post')
  const postInit = fetchCalls.find(([url]) => String(url) === 'api/rs-board.post')[1]
  assert.equal(postInit.method, 'POST')
  assert.equal(postInit.credentials, 'same-origin')
  assert.equal(postInit.cache, 'no-store')
  assert.equal(postInit.headers['content-type'], 'application/json')
  assert.equal(send().disabled, true, 'sending disables send')
  assert.equal(textarea().disabled, true, 'sending disables the textarea')
  await keydown(textarea())
  assert.equal(posts.length, 1, 'sending ignores repeated submits')

  const readsBeforeResolve = fetchCalls.filter(([url]) => String(url).startsWith('api/rs-board.read')).length
  postPending.resolve(jsonResponse({ ok: true, message: { id: 'm-new' } }))
  await settle(10)
  assert.equal(fetchCalls.filter(([url]) => String(url).startsWith('api/rs-board.read')).length, readsBeforeResolve + 1, 'success refreshes the timeline')
  assert.equal(textarea().value, '', 'success clears the draft')
  assert.equal(textarea().disabled, false)
  assert.equal(send().disabled, true)
  assert.ok(document.body.textContent.includes('Nice **work**'), 'refreshed timeline shows the new comment')

  postRefused = true
  await change(textarea(), 'keep this draft')
  const readsBeforeFailure = fetchCalls.filter(([url]) => String(url).startsWith('api/rs-board.read')).length
  await click(send())
  await settle(10)
  assert.equal(textarea().value, 'keep this draft', 'failure keeps the draft text')
  const failure = document.body.querySelector('.bt-side-fail')
  assert.ok(failure)
  assert.equal(failure.getAttribute('role'), 'alert')
  assert.ok(text(failure).includes('Could not post comment'))
  assert.ok(text(failure).includes('Post refused'))
  assert.equal(send().disabled, false, 'a failed draft can be retried')
  assert.equal(fetchCalls.filter(([url]) => String(url).startsWith('api/rs-board.read')).length, readsBeforeFailure, 'failure does not refresh')
  await view.unmount()
})

test('TaskTimelineView shows loading, error and empty states, recovers on Retry, and polls only while visible', async () => {
  resetHarness()
  let mode = 'error'
  let reads = 0
  let payload = { ...timelinePayload(), requestedId: '100', replies: [], events: [], subagentSessions: [], message: { ...rootMessage, task: { ...rootMessage.task, state: 'completed' } }, root: { id: '100', title: 'Root requirement', state: 'completed', needs: ['90'] } }
  fetchImpl = async (url) => {
    if (!String(url).startsWith('api/rs-board.read')) throw new Error(`unexpected fetch: ${String(url)}`)
    reads += 1
    if (mode === 'error') return jsonResponse({ error: 'offline' }, 500)
    return jsonResponse(payload)
  }
  const view = await mount({ taskId: '100', sessionId: 'sess-main', roster: rosterOf(), actions: {} })
  await settle()
  const emptyError = byClass('bt-sapp-empty').find(el => el.getAttribute('role') === 'alert')
  assert.ok(emptyError)
  assert.equal(text(emptyError.querySelector('.bt-sapp-empty-title')), 'Could not load timeline')
  assert.ok(text(emptyError.querySelector('.bt-sapp-empty-note')).includes('HTTP 500'))
  mode = 'empty'
  await click(emptyError.querySelector('button'))
  await settle(10)
  const req = document.body.querySelector('.bt-timeline-req')
  assert.ok(req, 'root requirement stays visible even without entries')
  assert.equal(req.getAttribute('data-root-id'), '100')
  assert.equal(req.querySelector('.bt-timeline-state')?.getAttribute('data-state'), 'completed')
  assert.equal(text(req.querySelector('.bt-timeline-state')), 'Completed')
  assert.equal(text(document.body.querySelector('.bt-timeline-empty')), 'No timeline entries yet')
  assert.equal(document.body.querySelector('.bt-side-send').disabled, true)

  assert.equal(intervals.length, 1)
  assert.equal(intervals[0].ms, TASK_TIMELINE_POLL_MS)
  assert.equal(TASK_TIMELINE_POLL_MS, 5000)
  payload = {
    ...payload,
    replies: [{ id: 'p1', text: 'Polled comment', createdAt: '2026-12-24T00:00:07.000Z', author: { name: 'Chief', kind: 'agent' }, taskId: '100', taskTitle: 'Root requirement', taskState: 'completed', isSubtask: false }],
  }
  const beforePoll = reads
  await React.act(async () => { intervals[0].fn() })
  await settle(10)
  assert.equal(reads, beforePoll + 1)
  assert.ok(document.body.textContent.includes('Polled comment'))
  document.hidden = true
  const hiddenReads = reads
  await React.act(async () => { intervals[0].fn() })
  await settle()
  assert.equal(reads, hiddenReads, 'hidden pages skip polling')
  document.hidden = false
  await React.act(async () => { document.dispatchEvent(new window.Event('visibilitychange')) })
  await settle(10)
  assert.equal(reads, hiddenReads + 1, 'becoming visible polls immediately')
  await view.unmount()
  assert.equal(intervals[0].cleared, true)

  resetHarness()
  fetchImpl = routeFetch()
  const hidden = await mount({ taskId: '102', sessionId: 'sess-main', roster: rosterOf(), actions: {}, visible: false })
  assert.equal(intervals.length, 0)
  await hidden.unmount()
})

test('TaskTimelineView collapses long root requirements, expands from text/button, ignores links, and resets per task', async () => {
  resetHarness()
  const longText = '# Root requirement\n\n' + 'Long paragraph line.\n\n'.repeat(24)
  const payloadFor = (rootId, text) => ({
    rootId,
    requestedId: rootId,
    message: { ...rootMessage, id: rootId, text, task: { ...rootMessage.task, title: 'Root requirement' } },
    root: { id: rootId, title: 'Root requirement', state: 'claimed', needs: ['90'] },
    tasks: [{ id: rootId, title: 'Root requirement', state: 'claimed', needs: ['90'] }],
    replies: [],
    events: [],
    subagentSessions: [],
  })
  let rootId = '100'
  let rootText = longText
  fetchImpl = routeFetch({ timeline: () => payloadFor(rootId, rootText) })
  const view = await mount({ taskId: '100', sessionId: 'sess-main', roster: rosterOf(), actions: {} })
  await settle()
  const reqBody = () => document.body.querySelector('.bt-timeline-req-body')
  const reqMd = () => document.body.querySelector('.bt-timeline-req-md')
  const toggle = () => document.body.querySelector('.bt-timeline-req-toggle')
  assert.equal(toggle(), null, 'no control before overflow is measured')
  assert.equal(reqBody().getAttribute('data-overflow'), 'false')
  assert.equal(reqBody().getAttribute('data-expanded'), 'false')
  assert.equal(reqMd().getAttribute('data-collapsed'), null)

  reqMd().scrollHeight = 420
  await React.act(async () => { window.dispatchEvent(new window.Event('resize')) })
  await settle()
  assert.equal(reqBody().getAttribute('data-overflow'), 'true')
  assert.equal(reqBody().getAttribute('data-expanded'), 'false')
  assert.equal(reqMd().getAttribute('data-collapsed'), 'true')
  assert.ok(toggle(), 'overflowing root requirement shows the toggle')
  assert.equal(text(toggle()), 'Show more')
  assert.equal(toggle().getAttribute('aria-expanded'), 'false')
  assert.equal(toggle().getAttribute('aria-controls'), reqMd().id)
  assert.equal(reqMd().id, 'bt-timeline-req-100')
  assert.equal(text(document.body.querySelector('.bt-timeline-req-title')), 'Root requirement')
  assert.ok(text(document.body.querySelector('.bt-timeline-meta')).includes('@Chief'))

  // Clicking the collapsed requirement text expands it.
  await click(reqMd())
  await settle()
  assert.equal(reqBody().getAttribute('data-expanded'), 'true')
  assert.equal(reqMd().getAttribute('data-collapsed'), null)
  assert.equal(text(toggle()), 'Show less')
  assert.equal(toggle().getAttribute('aria-expanded'), 'true')

  // The button collapses it again.
  await click(toggle())
  await settle()
  assert.equal(reqBody().getAttribute('data-expanded'), 'false')
  assert.equal(reqMd().getAttribute('data-collapsed'), 'true')
  assert.equal(text(toggle()), 'Show more')
  assert.equal(toggle().getAttribute('aria-expanded'), 'false')

  // Clicking a link inside the collapsed body must not be hijacked into expanding.
  let linkPrevented = 0
  const linkTarget = { closest: selector => (selector.includes('a') ? { tagName: 'A' } : null) }
  reactProps(reqMd()).onClick({ target: linkTarget, preventDefault() { linkPrevented += 1 }, stopPropagation() {} })
  await settle()
  assert.equal(reqBody().getAttribute('data-expanded'), 'false')
  assert.equal(linkPrevented, 0)

  await click(reqMd())
  await settle()
  assert.equal(reqBody().getAttribute('data-expanded'), 'true')

  // Switching tasks resets expansion; the next long task starts collapsed.
  rootId = '103'
  rootText = longText
  await view.rerender({ taskId: '103', sessionId: 'sess-main', roster: rosterOf(), actions: {} })
  await settle(10)
  assert.equal(reqBody().getAttribute('data-expanded'), 'false', 'switching tasks resets expansion')
  assert.equal(toggle(), null, 'the new task has not measured overflow yet')
  reqMd().scrollHeight = 420
  await React.act(async () => { window.dispatchEvent(new window.Event('resize')) })
  await settle()
  assert.equal(text(toggle()), 'Show more')
  assert.equal(toggle().getAttribute('aria-expanded'), 'false')
  await view.unmount()

  // Short root text never gets a control or collapsed styling.
  resetHarness()
  fetchImpl = routeFetch({ timeline: () => payloadFor('104', 'Short requirement') })
  const shortView = await mount({ taskId: '104', sessionId: 'sess-main', roster: rosterOf(), actions: {} })
  await settle()
  const shortMd = () => document.body.querySelector('.bt-timeline-req-md')
  const shortBody = () => document.body.querySelector('.bt-timeline-req-body')
  shortMd().scrollHeight = 60
  await React.act(async () => { window.dispatchEvent(new window.Event('resize')) })
  await settle()
  assert.equal(document.body.querySelector('.bt-timeline-req-toggle'), null)
  assert.equal(shortBody().getAttribute('data-overflow'), 'false')
  assert.equal(shortMd().getAttribute('data-collapsed'), null)
  await click(shortMd())
  await settle()
  assert.equal(shortBody().getAttribute('data-expanded'), 'false')
  assert.equal(document.body.querySelector('.bt-timeline-req-toggle'), null)
  await shortView.unmount()
})

test('each timeline node content block folds independently, keeps state across polling, and resets per task', async () => {
  resetHarness()
  const longText = (label) => `# ${label}\n\n` + `${label} line.\n\n`.repeat(20)
  const longResult = Array.from({ length: 18 }, (_, index) => `Result step ${index + 1}`).join('\n')
  const longSession = 'session-' + 'segment-'.repeat(28)
  const payloadFor = (rootId, extra = null) => ({
    rootId,
    requestedId: rootId,
    message: { ...rootMessage, id: rootId, text: 'Short requirement', task: { ...rootMessage.task, title: 'Short root', state: 'claimed', needs: [] } },
    root: { id: rootId, title: 'Short root', state: 'claimed', needs: [] },
    tasks: [{ id: rootId, title: 'Short root', state: 'claimed', needs: [] }],
    replies: [
      { id: 'c-long', text: longText('Long comment'), createdAt: '2026-12-24T00:00:02.000Z', author: { name: 'Coder', kind: 'agent' }, taskId: rootId, taskTitle: 'Short root', taskState: 'claimed', isSubtask: false },
      { id: 'c-short', text: 'Short comment', createdAt: '2026-12-24T00:00:03.000Z', author: { name: 'lead', kind: 'person' }, taskId: rootId, taskTitle: 'Short root', taskState: 'claimed', isSubtask: false },
      ...(extra ? [extra] : []),
    ],
    events: [
      { type: 'task.completed', cursor: '4', createdAt: '2026-12-24T00:00:04.000Z', payload: { result: longResult }, actor: { name: 'Chief', kind: 'agent' }, message: { id: rootId }, taskId: rootId, taskTitle: 'Short root', taskState: 'claimed', isSubtask: false },
    ],
    subagentSessions: [
      { sessionId: longSession, label: 'Explorer', state: 'started', at: '2026-12-24T00:00:05.000Z', taskId: rootId, taskTitle: 'Short root', taskState: 'claimed', isSubtask: false },
    ],
  })
  let payload = payloadFor('200')
  fetchImpl = routeFetch({ timeline: () => payload })
  const view = await mount({ taskId: '200', sessionId: 'sess-main', roster: rosterOf(), actions: {} })
  await settle()
  const nodeByMarker = marker => byClass('bt-timeline-node').find(el => el.getAttribute('data-marker') === marker)
  const commentLong = () => nodeByMarker('comment-bot')
  const commentShort = () => nodeByMarker('comment-human')
  const eventNode = () => nodeByMarker('event-completed')
  const subagentNode = () => nodeByMarker('subagent')
  const commentLongContent = () => commentLong().querySelector('.bt-timeline-node-md')
  const commentShortContent = () => commentShort().querySelector('.bt-timeline-node-md')
  const eventContent = () => eventNode().querySelector('.bt-timeline-detail')
  const subagentContent = () => subagentNode().querySelector('.bt-timeline-session')
  const blockOf = node => node.querySelector('.bt-timeline-node-block')
  const toggleOf = node => node.querySelector('.bt-timeline-block-toggle')

  // Before overflow is measured nothing changes and the root short text has no control.
  assert.equal(document.body.querySelector('.bt-timeline-req-toggle'), null)
  assert.equal(document.body.querySelector('.bt-timeline-block-toggle'), null)
  assert.equal(commentLongContent().getAttribute('data-collapsed'), null)
  assert.equal(eventContent().getAttribute('data-collapsed'), null)
  assert.equal(subagentContent().getAttribute('data-collapsed'), null)

  commentLongContent().scrollHeight = 420
  eventContent().scrollHeight = 420
  subagentContent().scrollHeight = 420
  commentShortContent().scrollHeight = 60
  await React.act(async () => { window.dispatchEvent(new window.Event('resize')) })
  await settle()

  // Long comment, long event detail, and long subagent session each fold on their own.
  for (const [node, content, label] of [
    [commentLong(), commentLongContent(), 'comment'],
    [eventNode(), eventContent(), 'event'],
    [subagentNode(), subagentContent(), 'subagent'],
  ]) {
    assert.equal(blockOf(node).getAttribute('data-overflow'), 'true', `${label} block overflow`)
    assert.equal(blockOf(node).getAttribute('data-expanded'), 'false', `${label} block starts collapsed`)
    assert.equal(content.getAttribute('data-collapsed'), 'true', `${label} content collapsed attribute`)
    assert.equal(content.getAttribute('data-overflow'), 'true')
    const toggle = toggleOf(node)
    assert.ok(toggle, `${label} block shows a toggle`)
    assert.ok(toggle.classList.contains('bt-timeline-req-toggle'), `${label} toggle shares the header toggle class`)
    assert.equal(text(toggle), 'Show more')
    assert.equal(toggle.getAttribute('aria-expanded'), 'false')
    assert.equal(toggle.getAttribute('aria-controls'), content.id)
    assert.ok(content.id.length > 0)
  }
  const ids = [commentLongContent().id, eventContent().id, subagentContent().id]
  assert.equal(new Set(ids).size, 3, 'each block gets its own aria-controls id')
  // Node head/time/meta stay outside the fold.
  assert.ok(commentLong().querySelector('.bt-timeline-time'))
  assert.ok(commentLong().querySelector('.bt-timeline-node-meta'))
  assert.equal(text(eventNode()).includes('Completed'), true)
  assert.ok(subagentNode().querySelector('.bt-timeline-node-icon')?.querySelector('svg'))

  // Short content gets no control or collapsed styling even when measured short.
  assert.equal(toggleOf(commentShort()), null)
  assert.equal(blockOf(commentShort()).getAttribute('data-overflow'), 'false')
  assert.equal(commentShortContent().getAttribute('data-collapsed'), null)
  assert.equal(document.body.querySelector('.bt-timeline-req-body').querySelector('.bt-timeline-req-toggle'), null, 'short root requirement keeps no control')

  // Clicking the collapsed long comment text expands only that node.
  await click(commentLongContent())
  await settle()
  assert.equal(blockOf(commentLong()).getAttribute('data-expanded'), 'true')
  assert.equal(commentLongContent().getAttribute('data-collapsed'), null)
  assert.equal(text(toggleOf(commentLong())), 'Show less')
  assert.equal(toggleOf(commentLong()).getAttribute('aria-expanded'), 'true')
  assert.equal(blockOf(eventNode()).getAttribute('data-expanded'), 'false')
  assert.equal(eventContent().getAttribute('data-collapsed'), 'true')
  assert.equal(blockOf(subagentNode()).getAttribute('data-expanded'), 'false')

  // Clicking a link inside collapsed content is ignored, not prevented.
  let linkPrevented = 0
  reactProps(eventContent()).onClick({
    target: { closest: selector => (selector.includes('a') ? { tagName: 'A' } : null) },
    preventDefault() { linkPrevented += 1 },
    stopPropagation() {},
  })
  await settle()
  assert.equal(blockOf(eventNode()).getAttribute('data-expanded'), 'false')
  assert.equal(eventContent().getAttribute('data-collapsed'), 'true')
  assert.equal(linkPrevented, 0)

  // Another node expands independently; the button collapses a node again.
  await click(eventContent())
  await settle()
  assert.equal(blockOf(eventNode()).getAttribute('data-expanded'), 'true')
  assert.equal(eventContent().getAttribute('data-collapsed'), null)
  assert.equal(text(toggleOf(eventNode())), 'Show less')
  await click(toggleOf(commentLong()))
  await settle()
  assert.equal(blockOf(commentLong()).getAttribute('data-expanded'), 'false')
  assert.equal(commentLongContent().getAttribute('data-collapsed'), 'true')
  assert.equal(text(toggleOf(commentLong())), 'Show more')
  await click(toggleOf(commentLong()))
  await settle()
  assert.equal(blockOf(commentLong()).getAttribute('data-expanded'), 'true')
  await click(subagentContent())
  await settle()
  assert.equal(blockOf(subagentNode()).getAttribute('data-expanded'), 'true')

  // A polling refresh keeps expanded keys and folds a newly arrived node by default.
  const newComment = {
    id: 'c-new',
    text: longText('New comment'),
    createdAt: '2026-12-24T00:00:06.000Z',
    author: { name: 'Coder', kind: 'agent' },
    taskId: '200',
    taskTitle: 'Short root',
    taskState: 'claimed',
    isSubtask: false,
  }
  payload = payloadFor('200', newComment)
  await React.act(async () => { intervals[0].fn() })
  await settle(10)
  assert.equal(blockOf(commentLong()).getAttribute('data-expanded'), 'true', 'polling keeps the expanded comment')
  assert.equal(text(toggleOf(commentLong())), 'Show less')
  assert.equal(blockOf(eventNode()).getAttribute('data-expanded'), 'true', 'polling keeps the expanded event')
  assert.equal(blockOf(subagentNode()).getAttribute('data-expanded'), 'true', 'polling keeps the expanded subagent')
  assert.ok(byClass('bt-timeline-node').length >= 5, 'the new node joins the existing nodes')
  const newContent = Array.from(document.body.querySelectorAll('.bt-timeline-node-md')).find(el => el.textContent.includes('New comment'))
  assert.ok(newContent, 'new node content renders after polling')
  assert.equal(newContent.getAttribute('data-collapsed'), null)
  assert.equal(newContent.parentNode.getAttribute('data-overflow'), 'false')
  newContent.scrollHeight = 420
  await React.act(async () => { window.dispatchEvent(new window.Event('resize')) })
  await settle()
  assert.equal(newContent.parentNode.getAttribute('data-overflow'), 'true')
  assert.equal(newContent.parentNode.getAttribute('data-expanded'), 'false', 'new node defaults collapsed')
  assert.equal(newContent.getAttribute('data-collapsed'), 'true')
  assert.equal(text(newContent.parentNode.querySelector('.bt-timeline-block-toggle')), 'Show more')

  // Switching tasks resets every node's expanded state, even for the same node keys.
  payload = payloadFor('300')
  await view.rerender({ taskId: '300', sessionId: 'sess-main', roster: rosterOf(), actions: {} })
  await settle(10)
  const freshLong = () => nodeByMarker('comment-bot').querySelector('.bt-timeline-node-md')
  const freshEvent = () => nodeByMarker('event-completed').querySelector('.bt-timeline-detail')
  const freshSubagent = () => nodeByMarker('subagent').querySelector('.bt-timeline-session')
  for (const element of [freshLong(), freshEvent(), freshSubagent()]) {
    assert.equal(element.parentNode.getAttribute('data-expanded'), 'false')
    assert.equal(element.getAttribute('data-collapsed'), null)
  }
  freshLong().scrollHeight = 420
  freshEvent().scrollHeight = 420
  freshSubagent().scrollHeight = 420
  await React.act(async () => { window.dispatchEvent(new window.Event('resize')) })
  await settle()
  for (const element of [freshLong(), freshEvent(), freshSubagent()]) {
    assert.equal(element.parentNode.getAttribute('data-expanded'), 'false', 'new task nodes start collapsed')
    assert.equal(element.parentNode.getAttribute('data-overflow'), 'true')
    assert.equal(element.getAttribute('data-collapsed'), 'true')
    assert.equal(text(element.parentNode.querySelector('.bt-timeline-block-toggle')), 'Show more')
  }
  await view.unmount()
})

test('TaskTimelineView shows the big-task root header and keeps canceled grandchild deliveries as subtask nodes', async () => {
  resetHarness()
  const payload = {
    rootId: '500',
    requestedId: '502',
    root: { id: '500', title: 'Big task', state: 'claimed', needs: [] },
    message: {
      id: '500',
      text: 'Big task full requirement',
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
      { id: 'r-cancel', text: 'Canceled child comment', createdAt: '2026-12-24T00:00:04.000Z', author: { name: 'Coder', kind: 'agent' }, taskId: '503', taskTitle: 'Canceled child', taskState: 'canceled', parent: '500', isSubtask: true, depth: 1 },
      { id: 'r-grand', text: 'Grandchild comment', createdAt: '2026-12-24T00:00:05.000Z', author: { name: 'Coder', kind: 'agent' }, taskId: '502', taskTitle: 'Grandchild task', taskState: 'claimed', parent: '501', isSubtask: true, depth: 2 },
    ],
    events: [
      { type: 'task.canceled', cursor: '3', createdAt: '2026-12-24T00:00:03.000Z', payload: { reason: 'Dropped' }, actor: { name: 'Chief', kind: 'agent' }, message: { id: '503' }, taskId: '503', taskTitle: 'Canceled child', taskState: 'canceled', parent: '500', isSubtask: true, depth: 1 },
    ],
    subagentSessions: [
      { sessionId: 'sub-grand', label: 'Explorer', state: 'ended', at: '2026-12-24T00:00:06.000Z', taskId: '502', taskTitle: 'Grandchild task', taskState: 'claimed', parent: '501', isSubtask: true, depth: 2 },
    ],
  }
  fetchImpl = routeFetch({ timeline: () => payload })
  const view = await mount({ taskId: '502', sessionId: 'sess-main', roster: rosterOf(), actions: { openAgentChat: () => {} } })
  await settle()
  const req = document.body.querySelector('.bt-timeline-req')
  assert.equal(req.getAttribute('data-root-id'), '500')
  assert.equal(text(req.querySelector('.bt-timeline-req-title')), 'Big task')
  assert.ok(text(req.querySelector('.bt-timeline-from')).includes('From subtask #502'))
  assert.ok(text(req.querySelector('.bt-timeline-from')).includes('Grandchild task'))

  const nodes = byClass('bt-timeline-node')
  assert.equal(nodes.length, 5)
  const subtaskNodes = nodes.filter(node => node.getAttribute('data-delivery') === 'subtask')
  assert.equal(subtaskNodes.length, 4)
  const canceledNodes = subtaskNodes.filter(node => node.getAttribute('data-task-id') === '503')
  assert.equal(canceledNodes.length, 2, 'canceled child comment and canceled event both render')
  for (const node of canceledNodes) {
    assert.equal(node.getAttribute('data-task-state'), 'canceled')
    assert.equal(node.getAttribute('data-parent-task'), '500')
    assert.ok(text(node).includes('Subtask delivery'))
    assert.ok(text(node).includes('#503 Canceled child'))
    assert.equal(text(node.querySelector('[data-kind="state"]')), 'Canceled')
    assert.ok(node.querySelector('.bt-timeline-time')?.textContent.length > 0)
  }
  const canceledEvent = canceledNodes.find(node => node.getAttribute('data-kind') === 'event')
  assert.ok(text(canceledEvent).includes('Status change'))
  assert.ok(text(canceledEvent).includes('Canceled'))
  assert.ok(text(canceledEvent).includes('Dropped'))
  const grandchildComment = subtaskNodes.find(node => node.getAttribute('data-kind') === 'comment' && node.getAttribute('data-task-id') === '502')
  assert.ok(grandchildComment)
  assert.equal(grandchildComment.getAttribute('data-parent-task'), '501')
  assert.ok(text(grandchildComment).includes('Subtask delivery'))
  assert.ok(text(grandchildComment).includes('#502 Grandchild task'))
  assert.ok(text(grandchildComment).includes('Comment'))
  assert.ok(text(grandchildComment).includes('Grandchild comment'))
  const subagent = subtaskNodes.find(node => node.getAttribute('data-kind') === 'subagent')
  assert.ok(subagent)
  assert.equal(subagent.getAttribute('data-task-id'), '502')
  assert.equal(subagent.getAttribute('data-parent-task'), '501')
  assert.ok(text(subagent).includes('Subagent session'))
  assert.ok(text(subagent).includes('Explorer'))
  await view.unmount()
})

test('task timeline stays in the lazy BotPanel side app and keeps the eager bundle within budget', () => {
  const panel = readFileSync(join(REPO, 'ds-bot/src/client/browser-pane.js'), 'utf8')
  const liveAgentRule = /\.bt-timeline-live-agent\{([^}]*)\}/.exec(panel)
  assert.ok(liveAgentRule, 'timeline live agent name rule exists')
  assert.match(liveAgentRule[1], /flex:none/, 'live agent names never shrink')
  assert.match(liveAgentRule[1], /white-space:nowrap/)
  assert.doesNotMatch(liveAgentRule[1], /max-width|overflow|text-overflow|ellipsis/, 'live agent names are never clipped or ellipsized')
  assert.match(panel, /\.bt-timeline-live-agent-name\{white-space:nowrap\}/)
  const liveTaskRule = /\.bt-timeline-live-task\{([^}]*)\}/.exec(panel)
  assert.ok(liveTaskRule)
  assert.match(liveTaskRule[1], /flex:0 1 auto/, 'task label after the agent name can shrink')
  assert.match(liveTaskRule[1], /text-overflow:ellipsis/)
  assert.match(panel, /import \{ TaskTimelineView \} from '\.\/task-timeline-app\.js'/)
  assert.match(panel, /id: 'task-timeline'/)
  assert.match(panel, /menu: false/)
  assert.match(panel, /render: \(\{ taskTimeline, roster, actions, visible, subject, useActivity, useWork \}\)/)
  const overlaysLazy = readFileSync(join(APP, 'ui/src/overlays-lazy.js'), 'utf8')
  assert.match(overlaysLazy, /taskTimeline: ui\.taskTimeline/)
  assert.match(overlaysLazy, /import\('\.\.\/\.\.\/\.\.\/ds-bot\/src\/client\/browser-pane\.js'\)/)
  for (const eagerFile of ['ds-bot/src/client/index.js', 'app/ui/src/app.js', 'app/ui/src/main.js', 'app/ui/src/team.js', 'app/ui/src/overlays-lazy.js']) {
    const source = readFileSync(join(REPO, eagerFile), 'utf8')
    assert.doesNotMatch(source, /task-timeline-app\.js/, `${eagerFile} must not import the lazy Task timeline view`)
  }
  const boardApp = readFileSync(join(REPO, 'ds-bot/src/client/board-tasks-app.js'), 'utf8')
  assert.match(boardApp, /openTaskTimeline/)
  const sharedCss = readFileSync(join(REPO, 'ds-bot/src/client/side-app-styles.js'), 'utf8')
  const sharedSpin = /(?:^|\n)\.bt-live-spin\{([^}]*)\}/.exec(sharedCss)
  assert.ok(sharedSpin, 'shared live indicator rule exists for both task views')
  assert.match(sharedSpin[1], /width:10px;height:10px/)
  assert.match(sharedSpin[1], /border-radius:50%/)
  assert.match(sharedSpin[1], /animation:bt-live-spin \.9s linear infinite/)
  assert.match(sharedCss, /@keyframes bt-live-spin\{to\{transform:rotate\(360deg\)\}\}/)
  assert.match(sharedCss, /@keyframes bt-live-pulse\{/)
  assert.match(sharedCss, /\.bt-live-spin\[data-live-state=alert\]\{[^}]*var\(--bt-warn\)/)
  assert.match(sharedCss, /\.bt-live-spin\[data-live-state=waiting\]\{[^}]*var\(--bt-accent\)/)
  assert.match(sharedCss, /\.bt-timeline-live-state\[data-status=working\] \.bt-shimmer[,{]/, 'timeline working shimmer shares the accent sweep')
  const workingShimmer = /\.bt-tchain-live\[data-live-state=working\] \.bt-shimmer,[^{]*\{([^}]*)\}/.exec(sharedCss)
  assert.ok(workingShimmer)
  assert.match(workingShimmer[1], /--bt-shimmer-base:color-mix\(in srgb,var\(--bt-accent\) 45%,transparent\)/)
  assert.match(workingShimmer[1], /background-image:linear-gradient\(90deg,var\(--bt-shimmer-base\) 0%,[^}]*var\(--bt-accent\)/)
  assert.match(sharedCss, /@media \(prefers-reduced-motion:reduce\)\{[\s\S]*?\.bt-live-spin,\.bt-live-spin\[data-live-state\]\{animation:none\}[\s\S]*?\.bt-timeline-live-state\[data-status=working\] \.bt-shimmer[^{]*\{animation:none;background:none;color:var\(--bt-accent\);will-change:auto\}/, 'reduced motion keeps a static indicator and readable accent phrase')
  assert.match(sharedCss, /body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-live-spin,body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-live-spin\[data-live-state\]\{animation:none\}/, 'effects=reduced/off disables the live indicator animation')
  assert.match(sharedCss, /body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-timeline-live-state\[data-status=working\] \.bt-shimmer[^{]*\{animation:none;background:none;color:var\(--bt-accent\);will-change:auto\}/, 'effects=reduced/off restores readable accent phrasing')
  assert.match(panel, /\.bt-timeline-live-time\{[^}]*color:var\(--bt-ink-3\)/, 'elapsed stays neutral')
  const dock = readFileSync(join(REPO, 'ds-bot/src/client/task-chain-dock.js'), 'utf8')
  assert.match(dock, /openTaskTimeline/)
  assert.match(dock, /bt-tcd-chat/)

  const distIndex = join(APP, 'ui/dist/index.html')
  if (existsSync(distIndex)) {
    const html = readFileSync(distIndex, 'utf8')
    const eagerJs = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.js)"/g)].map(match => match[1])
    let total = 0
    for (const file of eagerJs) {
      const full = join(APP, 'ui/dist', file)
      total += statSync(full).size
      const source = readFileSync(full, 'utf8')
      assert.doesNotMatch(source, /bt-timeline/, `${file} must not hold Task timeline markup/styles`)
      assert.doesNotMatch(source, /task-timeline-app/, `${file} must not bundle the lazy Task timeline view`)
    }
    assert.ok(total < 1_382_400, `eager JS budget regression: ${total} B`)
    const assets = readdirSync(join(APP, 'ui/dist/assets'))
    const panelChunk = assets.find(file => file.startsWith('browser-pane-') && file.endsWith('.js'))
    assert.ok(panelChunk, 'browser-pane lazy chunk must exist')
    const panelSource = readFileSync(join(APP, 'ui/dist/assets', panelChunk), 'utf8')
    assert.match(panelSource, /bt-timeline/)
    assert.match(panelSource, /task-timeline/)
  }
})

test('TaskTimelineView renders claimed tasks and active subagents in a live area below the root header', async () => {
  resetHarness()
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
  const workStore = makeStore({ bots: {} })
  const activityStore = makeStore({})
  const useWork = selector => React.useSyncExternalStore(workStore.subscribe, () => selector(workStore.get()))
  const useActivity = selector => React.useSyncExternalStore(activityStore.subscribe, () => selector(activityStore.get()))
  const chiefBot = { id: 'bot-chief', name: 'Chief', avatar: { image: 'data:image/png;base64,fenix' } }
  const roster = {
    byId: {
      'bot-chief': chiefBot,
      'bot-coder': { id: 'bot-coder', name: 'Coder UI' },
      'bot-writer': { id: 'bot-writer', name: 'Writer' },
    },
    bots: [
      chiefBot,
      { id: 'bot-coder', name: 'Coder UI' },
      { id: 'bot-writer', name: 'Writer' },
    ],
    prefs: {},
  }
  const livePayload = () => ({
    rootId: '700',
    requestedId: '700',
    message: {
      ...rootMessage,
      id: '700',
      text: 'Big root requirement',
      task: { title: 'Big task', state: 'claimed', needs: [], for: 'local:user:k+Chief' },
    },
    root: { id: '700', title: 'Big task', state: 'claimed', needs: [] },
    tasks: [
      { id: '700', title: 'Big task', state: 'claimed', needs: [] },
      { id: '701', title: 'Claimed child', state: 'claimed', needs: ['700'], assignee: 'Coder UI' },
      { id: '702', title: 'Ready child', state: 'ready', needs: ['700'], assignee: 'Coder UI' },
      { id: '703', title: 'Done child', state: 'completed', needs: ['700'], assignee: 'Writer' },
    ],
    replies: [],
    events: [
      {
        type: 'task.claimed', cursor: '1', createdAt: '2026-12-24T00:00:05.000Z',
        taskId: '701', taskTitle: 'Claimed child', taskState: 'claimed', isSubtask: true,
        message: { id: '701' },
      },
    ],
    subagentSessions: [
      { sessionId: 'sub-1', label: 'Explorer', state: 'started', at: '2026-12-24T00:00:06.000Z', taskId: '701', taskTitle: 'Claimed child', taskState: 'claimed', isSubtask: true },
      { sessionId: 'sub-2', label: 'Done Worker', state: 'ended', at: '2026-12-24T00:00:07.000Z', taskId: '701', taskTitle: 'Claimed child', taskState: 'claimed', isSubtask: true },
      { sessionId: 'sub-3', label: 'Ready Worker', state: 'started', at: '2026-12-24T00:00:08.000Z', taskId: '702', taskTitle: 'Ready child', taskState: 'ready', isSubtask: true },
    ],
  })
  let payload = livePayload()
  fetchImpl = routeFetch({ timeline: () => payload })
  const now = Date.now()
  workStore.set({
    bots: {
      'bot-chief': { since: now - 4000, tool: 'read', target: 'foo.ts' },
      'bot-coder': { since: now - 2000, tool: 'bash' },
    },
  })
  activityStore.set({ 'bot-chief': 'working', 'bot-coder': 'working' })
  const chatCalls = []
  const actions = { openAgentChat: (botId, sessionId) => chatCalls.push([botId, sessionId]) }
  const view = await mount({
    taskId: '700',
    sessionId: 'sess-main',
    roster,
    actions,
    useWork,
    useActivity,
  })
  await settle(10)

  const live = () => document.body.querySelector('.bt-timeline-live')
  const rows = () => Array.from(document.body.querySelectorAll('.bt-timeline-live-row'))
  assert.ok(live(), 'live area renders when claimed tasks exist')
  const scroll = document.body.querySelector('.bt-timeline-scroll')
  const children = Array.from(scroll.children)
  const reqIndex = children.findIndex(el => el.classList.contains('bt-timeline-req'))
  const liveIndex = children.findIndex(el => el.classList.contains('bt-timeline-live'))
  const listIndex = children.findIndex(el => el.classList.contains('bt-timeline-list'))
  assert.ok(reqIndex >= 0 && liveIndex > reqIndex && listIndex > liveIndex, 'live area sits below the root requirement header and above the timeline list')

  assert.equal(rows().length, 3, 'claimed root, claimed child and active subagent each get one row')
  assert.deepEqual(rows().map(row => row.getAttribute('data-live-kind')), ['task', 'task', 'subagent'])
  assert.deepEqual(rows().map(row => row.getAttribute('data-task-id')), ['700', '701', '701'])
  for (const row of rows()) {
    assert.ok(row.querySelector('.bt-timeline-live-agent'), 'live row names the agent')
    assert.ok(row.querySelector('.bt-timeline-live-task'), 'live row names the task id and title')
    const stateEl = row.querySelector('.bt-timeline-live-state')
    assert.ok(stateEl, 'live row includes its status line')
    assert.ok(row.querySelector('.bt-shimmer'), 'live row shimmers while working')
    assert.ok(row.querySelector('.bt-timeline-live-time'), 'live row shows elapsed')
    const indicator = row.querySelector('.bt-live-spin')
    assert.ok(indicator, 'live row shows the compact animated indicator')
    assert.equal(indicator.getAttribute('aria-hidden'), 'true')
    assert.equal(indicator.getAttribute('data-live-state'), stateEl.getAttribute('data-status'))
    assert.equal(Array.from(stateEl.children)[0], indicator, 'indicator leads the status before the phrase')
  }
  assert.equal(document.querySelectorAll('.bt-live-spin').length, 3, 'only the three live rows render indicators')
  const [rootRow, childRow, subRow] = rows()
  const liveAvatar = row => row.querySelector('.bt-timeline-live-agent').querySelector('.bt-name-ava')
  const liveAgentKids = row => Array.from(row.querySelector('.bt-timeline-live-agent').children)
  assert.equal(liveAgentKids(rootRow)[0].classList.contains('bt-name-ava'), true, 'live task row renders the avatar before the agent name')
  assert.equal(liveAgentKids(rootRow)[1].classList.contains('bt-timeline-live-agent-name'), true, 'live task row agent name follows the avatar')
  assert.equal(liveAgentKids(childRow)[0].classList.contains('bt-name-ava'), true, 'matched live row keeps the avatar before the name')
  assert.equal(liveAgentKids(childRow)[1].classList.contains('bt-timeline-live-agent-name'), true)
  const rootLiveAvatar = liveAvatar(rootRow)
  assert.ok(rootLiveAvatar, 'live task row renders the agent avatar before the name')
  assert.equal(rootLiveAvatar.getAttribute('aria-hidden'), 'true')
  assert.equal(rootLiveAvatar.getAttribute('title'), 'Chief')
  assert.equal(rootLiveAvatar.querySelector('.bt-badge'), null, 'inline avatar has no state ring or badge')
  assert.equal(rootLiveAvatar.querySelector('.bt-mark').style.width, '15px')
  assert.equal(rootLiveAvatar.querySelector('.bt-mark').getAttribute('data-shape'), 'image')
  const liveImg = rootLiveAvatar.querySelector('.bt-mark-img')
  assert.equal(liveImg.localName, 'img')
  assert.equal(liveImg.getAttribute('src'), 'data:image/png;base64,fenix')
  assert.equal(liveImg.getAttribute('alt'), '')
  const childLiveAvatar = liveAvatar(childRow)
  assert.ok(childLiveAvatar, 'matched agent keeps its character avatar')
  assert.equal(childLiveAvatar.getAttribute('title'), 'Coder UI')
  assert.ok(childLiveAvatar.querySelector('svg'))
  assert.equal(liveAvatar(subRow), null, 'unmatched subagent label keeps plain text without an avatar')
  assert.ok(text(subRow).includes('Explorer'))
  assert.ok(text(rootRow).includes('Chief'))
  assert.ok(text(rootRow).includes('#700 Big task'))
  assert.ok(text(rootRow).includes('Opening a file · foo.ts'))
  assert.ok(text(childRow).includes('Coder UI'))
  assert.ok(text(childRow).includes('#701 Claimed child'))
  assert.ok(text(childRow).includes('Running shell commands'))
  assert.ok(text(subRow).includes('Explorer'))
  assert.ok(text(subRow).includes('#701 Claimed child'))
  assert.ok(text(subRow).includes('Running shell commands'))
  assert.equal(live().textContent.includes('Ready Worker'), false, 'subagents of ready tasks stay hidden')
  assert.equal(live().textContent.includes('Done Worker'), false, 'ended subagents stay hidden')
  assert.equal(rows().some(row => row.getAttribute('data-task-id') === '702'), false, 'ready tasks are not shown')
  assert.equal(rows().some(row => row.getAttribute('data-task-id') === '703'), false, 'completed tasks are not shown')

  // Each live row opens its Bot's Agent chat, using assigneeBotOf.
  await click(childRow)
  assert.deepEqual(plain(chatCalls), [['bot-coder', 'sess-main']])
  await click(rootRow)
  assert.deepEqual(plain(chatCalls), [['bot-coder', 'sess-main'], ['bot-chief', 'sess-main']])

  // Alert activity keeps the warn indicator and readable warn phrase.
  await React.act(async () => { activityStore.set({ 'bot-chief': 'alert', 'bot-coder': 'working' }) })
  await settle()
  assert.equal(rows()[0].querySelector('.bt-timeline-live-state').getAttribute('data-status'), 'alert')
  assert.equal(rows()[0].querySelector('.bt-live-spin').getAttribute('data-live-state'), 'alert')
  assert.equal(rows()[0].querySelector('.bt-shimmer'), null, 'alert phrase stays plain readable warn text')

  // With no work entry the row falls back to the shimmering Working label.
  await React.act(async () => {
    workStore.set({ bots: {} })
    activityStore.set({})
  })
  await settle()
  assert.ok(text(rows()[0]).includes('Working'))
  assert.ok(rows()[0].querySelector('.bt-shimmer'))
  assert.equal(rows()[0].querySelector('.bt-live-spin').getAttribute('data-live-state'), 'working')
  assert.equal(rows()[0].querySelector('.bt-timeline-live-time'), null, 'no elapsed without a work timestamp')

  // Store updates re-render live rows immediately: changed tool/activity.
  await React.act(async () => {
    workStore.set({
      bots: {
        'bot-chief': { since: now - 8000, tool: 'edit', target: 'app.js' },
        'bot-coder': { since: now - 5000, tool: 'bash' },
      },
    })
    activityStore.set({ 'bot-chief': 'working', 'bot-coder': 'waiting' })
  })
  await settle()
  assert.ok(text(rows()[0]).includes('Writing changes · app.js'))
  assert.ok(text(rows()[1]).includes('Waiting · Running shell commands'))
  assert.equal(rows()[1].getAttribute('data-live-state'), 'waiting')
  assert.equal(rows()[1].querySelector('.bt-live-spin').getAttribute('data-live-state'), 'waiting', 'waiting live row keeps the shared indicator')

  // When polling reports the task completed, its row and its subagent row disappear.
  payload = {
    ...payload,
    tasks: payload.tasks.map(task => (task.id === '701' ? { ...task, state: 'completed' } : task)),
    subagentSessions: payload.subagentSessions.map(sub => (sub.taskId === '701' ? { ...sub, taskState: 'completed' } : sub)),
  }
  await React.act(async () => { intervals[0].fn() })
  await settle(10)
  assert.equal(rows().length, 1, 'completed task and its subagent rows disappear')
  assert.equal(rows()[0].getAttribute('data-task-id'), '700')
  assert.equal(document.querySelectorAll('.bt-live-spin').length, 1, 'completed/removed live rows render no indicator')
  assert.equal(live().textContent.includes('Claimed child'), false)

  // Once no claimed task remains the whole live area is gone.
  payload = {
    ...payload,
    message: { ...payload.message, task: { ...payload.message.task, state: 'completed' } },
    root: { ...payload.root, state: 'completed' },
    tasks: payload.tasks.map(task => ({ ...task, state: 'completed' })),
  }
  await React.act(async () => { intervals[0].fn() })
  await settle(10)
  assert.equal(live(), null, 'no claimed tasks means no live area')
  assert.equal(document.querySelectorAll('.bt-live-spin').length, 0, 'no live indicator remains after completion')
  await view.unmount()
})

test('TaskTimelineView shows a bare green check icon instead of the root avatar when the root task is completed', async () => {
  resetHarness()
  const completed = timelinePayload()
  completed.message = { ...completed.message, task: { ...completed.message.task, state: 'completed', for: 'local:user:konghayao+Chief' } }
  completed.root = { ...completed.root, state: 'completed' }
  completed.tasks = completed.tasks.map(task => (task.id === '100' ? { ...task, state: 'completed', assignee: 'Chief' } : task))
  fetchImpl = routeFetch({ timeline: () => completed })
  const roster = rosterOf({
    bots: [{ id: 'bot-chief', name: 'Chief', avatar: { image: 'data:image/png;base64,fenix' } }],
  })
  const view = await mount({ taskId: '102', sessionId: 'sess-main', roster })
  await settle(10)
  const req = document.body.querySelector('.bt-timeline-req')
  assert.ok(req)
  assert.equal(req.getAttribute('data-state'), 'completed')
  const metaVal = req.querySelector('.bt-timeline-meta-val')
  assert.ok(text(req.querySelector('.bt-timeline-meta')).includes('@Chief'), 'completed root keeps its @assignee text')
  const check = metaVal.querySelector('.bt-name-check')
  assert.ok(check, 'completed root shows a check icon')
  assert.equal(check.classList.contains('bt-name-ava'), false, 'completed check has no circular avatar shell')
  assert.equal(check.getAttribute('aria-hidden'), 'true')
  assert.equal(check.getAttribute('title'), 'Completed')
  assert.ok(check.querySelector('svg'), 'check icon renders the CheckIcon')
  assert.equal(metaVal.querySelector('.bt-mark'), null, 'completed root hides its Bot avatar')
  const kids = Array.from(metaVal.childNodes)
  assert.equal(kids.findIndex(node => node.nodeType === 1 && node.classList.contains('bt-name-check')) < kids.findIndex(node => node.nodeType === 3 && node.textContent.includes('@Chief')), true, 'check icon renders before the root assignee name')

  // The completed check icon still renders when no roster Bot matches the assignee.
  await view.rerender({ taskId: '102', sessionId: 'sess-main', roster: { bots: [] } })
  await settle()
  const unmatchedMeta = document.body.querySelector('.bt-timeline-req').querySelector('.bt-timeline-meta-val')
  assert.ok(text(unmatchedMeta).includes('@Chief'), 'unmatched completed root keeps its @assignee text')
  assert.ok(unmatchedMeta.querySelector('.bt-name-check'), 'completed check icon shows even when roster does not match')
  assert.equal(unmatchedMeta.querySelector('.bt-mark'), null, 'unmatched completed root renders no avatar')
  await view.unmount()
})
