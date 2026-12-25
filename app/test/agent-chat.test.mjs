// Agent Chat Side App: history loading, earlier pages, sending through the shared
// action, read-only/running rules, polling, target switching and lazy placement.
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

const { outputFiles } = await build({
  stdin: {
    contents: `export { AgentChatView, AGENT_CHAT_POLL_MS, mergeChatItems } from '../ds-bot/src/client/agent-chat-app.js'\nexport { assigneeKey, assigneeBotOf } from '../ds-bot/src/client/board-assignee.js'\n`,
    resolveDir: APP,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  nodePaths: [fileURLToPath(new URL('../node_modules', import.meta.url))],
  external: ['react', 'react-dom', 'react-dom/client'],
  plugins: [{
    name: 'agent-chat-stubs',
    setup(bundler) {
      bundler.onResolve({ filter: /dsh-primitives\.js$/ }, () => ({ path: 'dsh-primitives', namespace: 'agent-chat-stub' }))
      bundler.onResolve({ filter: /mark\.js$/ }, () => ({ path: 'mark', namespace: 'agent-chat-stub' }))
      bundler.onLoad({ filter: /.*/, namespace: 'agent-chat-stub' }, (args) => ({
        contents: args.path === 'mark'
          ? `import { createElement as h } from 'react'\nexport const BotMark = ({ bot, size }) => h('span', { className: 'bt-mark', 'data-bot': bot?.id ?? '', 'data-size': size })`
          : `import { createElement as h } from 'react'\nexport const writeClipboard = async () => true\nexport const MarkdownText = ({ text, labels }) => { globalThis.__markdownCalls?.push({ text, labels }); return h('div', { className: 'md_markdown bt-md', 'data-markdown-text': text }, text) }`,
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
const { AgentChatView, AGENT_CHAT_POLL_MS, mergeChatItems, assigneeKey, assigneeBotOf } = sandbox.module.exports

const jsonResponse = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })
const resetHarness = () => {
  for (const host of Array.from(document.body.children)) host.remove()
  fetchImpl = async () => { throw new Error('fetch not configured') }
  fetchCalls = []
  intervals.length = 0
  nextIntervalId = 1
  document.hidden = false
  storage.clear()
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
const chatRoute = (handler) => async (url, init = {}) => {
  const body = JSON.parse(init.body ?? '{}')
  if (String(url) !== 'api/bot' || body.endpoint !== 'chat') throw new Error(`unexpected fetch: ${String(url)} ${body.endpoint}`)
  const result = handler(body.payload ?? {}, init)
  if (result && result.__throw) throw result.__throw
  if (result && result.__error) return jsonResponse({ ok: false, error: { code: 'bot/unavailable', message: result.__error } })
  return jsonResponse({ ok: true, value: result })
}
const chatPayloads = () => fetchCalls.map(([, init]) => JSON.parse(init?.body ?? '{}')).filter(body => body.endpoint === 'chat').map(body => body.payload)

const rosterOf = (extra = {}) => ({
  byId: {
    'bot-chief': { id: 'bot-chief', name: 'Chief', sessionId: 'part-chief' },
    'bot-deploy': { id: 'bot-deploy', name: 'Deploy', sessionId: 'part-deploy' },
  },
  bots: [
    { id: 'bot-chief', name: 'Chief', sessionId: 'part-chief' },
    { id: 'bot-deploy', name: 'Deploy', sessionId: 'part-deploy' },
  ],
  prefs: {},
  ...extra,
})

const mount = async (props) => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = ReactDOMClient.createRoot(host)
  await React.act(async () => { root.render(React.createElement(AgentChatView, props)) })
  await settle()
  return {
    host,
    async rerender(next) {
      await React.act(async () => { root.render(React.createElement(AgentChatView, next)) })
      await settle()
    },
    async unmount() {
      await React.act(async () => { root.unmount() })
      host.remove()
    },
  }
}
const byClass = className => Array.from(document.body.querySelectorAll(`.${className}`))
const plain = value => JSON.parse(JSON.stringify(value))
const text = el => el?.textContent ?? ''

test('assignee matching normalizes case, whitespace and leading @ across name, id and handle', () => {
  const roster = { bots: [{ id: 'bot-coder', name: 'Coder UI' }, { id: 'bot-deploy', name: 'Deploy', handle: 'ops-lead' }] }
  assert.equal(assigneeKey('  @Coder   UI '), 'coder ui')
  assert.equal(assigneeBotOf(' coder ui ', roster)?.id, 'bot-coder')
  assert.equal(assigneeBotOf('@DEPLOY', roster)?.id, 'bot-deploy')
  assert.equal(assigneeBotOf('OPS-LEAD', roster)?.id, 'bot-deploy')
  assert.equal(assigneeBotOf('bot-coder', roster)?.id, 'bot-coder')
  assert.equal(assigneeBotOf('nobody', roster), null)
  assert.equal(assigneeBotOf('', roster), null)
})

test('AgentChatView shows loading, renders user and Bot Markdown history, and loads earlier pages', async () => {
  resetHarness()
  const pending = Promise.withResolvers()
  fetchImpl = (url, init = {}) => {
    const body = JSON.parse(init.body ?? '{}')
    if (String(url) !== 'api/bot' || body.endpoint !== 'chat') throw new Error(`unexpected fetch: ${String(url)}`)
    if (body.payload?.cursor) {
      return Promise.resolve(jsonResponse({ ok: true, value: { items: [{ kind: 'user', text: 'Older question', time: 10, seq: 1 }], cursor: null } }))
    }
    return pending.promise
  }
  const actions = { send: async () => true }
  const view = await mount({ botId: 'bot-chief', roster: rosterOf(), actions })
  await settle()
  assert.equal(text(document.body.querySelector('.bt-sapp-empty')), 'Loading…')
  assert.equal(chatPayloads()[0].botId, 'bot-chief')
  assert.equal(document.body.querySelector('.bt-agentchat-name').textContent, 'Chief')
  assert.equal(document.body.querySelector('.bt-agentchat-bar').querySelector('.bt-mark')?.getAttribute('data-bot'), 'bot-chief')

  pending.resolve(jsonResponse({
    ok: true,
    value: {
      sessionId: 'part-chief',
      items: [
        { kind: 'divider', time: 1 },
        { kind: 'user', text: 'Hello **there**', time: 2, seq: 1 },
        { kind: 'bot', text: 'Hi `back`', time: 3, seq: 2 },
        { kind: 'view', title: 'Ignored view', time: 4, callId: 'v1' },
        { kind: 'bot', text: '', time: 5, seq: 3 },
      ],
      cursor: { part: 0, beforeSeq: 2 },
    },
  }))
  await settle(10)
  const user = byClass('bt-agentchat-row').find(el => el.getAttribute('data-role') === 'user')?.querySelector('.md_markdown')
  const bot = byClass('bt-agentchat-row').find(el => el.getAttribute('data-role') === 'bot')?.querySelector('.md_markdown')
  assert.equal(user?.getAttribute('data-markdown-text'), 'Hello **there**')
  assert.equal(bot?.getAttribute('data-markdown-text'), 'Hi `back`')
  assert.equal(byClass('bt-agentchat-divider').length, 1)
  assert.equal(document.body.textContent.includes('Ignored view'), false)
  assert.equal(byClass('bt-agentchat-row').filter(el => el.getAttribute('data-role') === 'bot').length, 1)

  const earlier = document.body.querySelector('.bt-agentchat-more')
  assert.equal(text(earlier), 'Load earlier')
  await click(earlier)
  await settle()
  assert.deepEqual(plain(chatPayloads().at(-1)), { botId: 'bot-chief', cursor: { part: 0, beforeSeq: 2 } })
  const rows = Array.from(document.body.querySelectorAll('.bt-agentchat-row'))
  assert.equal(rows[0]?.querySelector('.md_markdown')?.getAttribute('data-markdown-text'), 'Older question')
  assert.equal(rows[1]?.querySelector('.md_markdown')?.getAttribute('data-markdown-text'), 'Hello **there**')
  assert.equal(document.body.querySelector('.bt-agentchat-more'), null, 'no earlier button when the cursor is exhausted')

  assert.deepEqual(
    plain(Array.from(mergeChatItems([{ kind: 'user', text: 'a', seq: 1, time: 1 }], [{ kind: 'user', text: 'b', seq: 2, time: 2 }]), item => item.text)),
    ['a', 'b'],
  )
  assert.deepEqual(
    plain(Array.from(mergeChatItems([{ kind: 'user', text: 'a', seq: 1, time: 1 }], [{ kind: 'user', text: 'a+', seq: 1, time: 1 }]), item => item.text)),
    ['a+'],
  )
  await view.unmount()
})

test('AgentChatView renders empty and error states and Retry recovers', async () => {
  resetHarness()
  let mode = 'empty'
  fetchImpl = chatRoute(() => {
    if (mode === 'empty') return { items: [], cursor: null }
    if (mode === 'error') return { __error: 'boom' }
    return { items: [{ kind: 'user', text: 'Recovered', time: 1, seq: 1 }], cursor: null }
  })
  const empty = await mount({ botId: 'bot-chief', roster: rosterOf(), actions: { send: async () => true } })
  await settle()
  assert.equal(text(document.body.querySelector('.bt-sapp-empty-title')), 'No messages yet')
  await empty.unmount()

  mode = 'error'
  const failed = await mount({ botId: 'bot-chief', roster: rosterOf(), actions: { send: async () => true } })
  await settle()
  const emptyState = byClass('bt-sapp-empty').find(el => el.getAttribute('role') === 'alert')
  assert.ok(emptyState)
  assert.equal(text(emptyState.querySelector('.bt-sapp-empty-title')), 'Could not load chat')
  assert.ok(text(emptyState.querySelector('.bt-sapp-empty-note')).includes('boom'))
  mode = 'recovered'
  await click(emptyState.querySelector('button'))
  await settle()
  assert.equal(document.body.querySelector('.bt-sapp-empty'), null)
  assert.ok(document.body.textContent.includes('Recovered'))
  await failed.unmount()
})

test('AgentChatView sends with Enter, keeps Shift+Enter for a newline, refreshes and keeps failed drafts', async () => {
  resetHarness()
  let page = { items: [{ kind: 'user', text: 'Start', time: 1, seq: 1 }], cursor: null }
  fetchImpl = chatRoute(() => page)
  const sends = []
  const pendingSend = Promise.withResolvers()
  let failNext = false
  const actions = {
    send: (...args) => {
      sends.push(args)
      if (failNext) return Promise.reject(new Error('nope'))
      return pendingSend.promise
    },
  }
  const view = await mount({ botId: 'bot-chief', roster: rosterOf(), actions })
  await settle()
  const textarea = () => document.body.querySelector('textarea')
  await change(textarea(), '  hello there  ')

  const shiftEvent = await keydown(textarea(), { shiftKey: true })
  assert.equal(shiftEvent.prevented, 0, 'Shift+Enter lets the textarea insert a newline')
  assert.equal(sends.length, 0)

  const composingEvent = await keydown(textarea(), { isComposing: true })
  assert.equal(composingEvent.prevented, 0, 'IME confirmation Enter does not send')
  assert.equal(sends.length, 0)

  const enterEvent = await keydown(textarea())
  assert.equal(enterEvent.prevented, 1)
  assert.deepEqual(plain(sends), [['bot-chief', 'hello there']])
  assert.equal(textarea().value, '  hello there  ', 'draft stays until the host accepts it')
  const chatCallsBeforeResolve = fetchCalls.length
  page = { items: [{ kind: 'user', text: 'Start', time: 1, seq: 1 }, { kind: 'bot', text: 'Reply arrived', time: 2, seq: 2 }], cursor: null }
  pendingSend.resolve(true)
  await settle(10)
  assert.equal(fetchCalls.length, chatCallsBeforeResolve + 1, 'a successful send refreshes the chat')
  assert.equal(textarea().value, '')
  assert.ok(document.body.textContent.includes('Reply arrived'))

  failNext = true
  await change(textarea(), 'retry me')
  await keydown(textarea())
  await settle()
  assert.deepEqual(plain(sends.at(-1)), ['bot-chief', 'retry me'])
  assert.equal(textarea().value, 'retry me', 'a failed send keeps the draft')
  assert.ok(text(document.body.querySelector('.bt-side-fail')).includes('Failed to send'))
  assert.ok(text(document.body.querySelector('.bt-side-fail')).includes('nope'))
  await view.unmount()
})

test('AgentChatView follows read-only and running rules without dropping the draft', async () => {
  resetHarness()
  fetchImpl = chatRoute(() => ({ items: [{ kind: 'user', text: 'Start', time: 1, seq: 1 }], cursor: null }))
  const sends = []
  const actions = { send: (...args) => { sends.push(args); return Promise.resolve(true) } }
  const base = { botId: 'bot-chief', roster: rosterOf(), actions }
  const view = await mount(base)
  await settle()
  const textarea = () => document.body.querySelector('textarea')
  await change(textarea(), 'keep me')
  await view.rerender({ ...base, roster: rosterOf({ readOnly: true }) })
  assert.equal(textarea().disabled, true)
  assert.equal(document.body.querySelector('.bt-agentchat-tag')?.textContent, 'Read-only')
  assert.equal(document.body.querySelector('.bt-side-send').disabled, true)
  const readOnlyKey = await keydown(textarea())
  assert.equal(readOnlyKey.prevented, 0)
  await click(document.body.querySelector('.bt-side-send'))
  assert.equal(sends.length, 0)
  assert.equal(textarea().value, 'keep me', 'read-only keeps the existing draft visible')
  await view.unmount()

  resetHarness()
  fetchImpl = chatRoute(() => ({ items: [{ kind: 'user', text: 'Start', time: 1, seq: 1 }], cursor: null }))
  const steerSends = []
  const steerActions = { send: (...args) => { steerSends.push(args); return Promise.resolve(true) } }
  const running = await mount({
    botId: 'bot-chief',
    roster: rosterOf({ prefs: { runningEnter: 'steer' } }),
    actions: steerActions,
    useSessionStatus: selector => selector(new Map([['part-chief', { running: true }]])),
  })
  await settle()
  const runTextarea = document.body.querySelector('textarea')
  await change(runTextarea, 'steer it')
  await keydown(runTextarea)
  await settle()
  assert.deepEqual(plain(steerSends), [['bot-chief', 'steer it', { mode: 'steer' }]])
  await running.unmount()

  resetHarness()
  fetchImpl = chatRoute(() => ({ items: [{ kind: 'user', text: 'Start', time: 1, seq: 1 }], cursor: null }))
  const queueSends = []
  const queueActions = { send: (...args) => { queueSends.push(args); return Promise.resolve(true) } }
  const queued = await mount({
    botId: 'bot-chief',
    roster: rosterOf(),
    actions: queueActions,
    useSessionStatus: selector => selector(new Map([['part-chief', { running: true }]])),
  })
  await settle()
  const queueTextarea = document.body.querySelector('textarea')
  await change(queueTextarea, 'queue it')
  await keydown(queueTextarea)
  await settle()
  assert.deepEqual(plain(queueSends), [['bot-chief', 'queue it']])
  await queued.unmount()
})

test('AgentChatView polls while visible, pauses when hidden, resumes and cleans up', async () => {
  resetHarness()
  let page = { items: [{ kind: 'user', text: 'First', time: 1, seq: 1 }], cursor: null }
  fetchImpl = chatRoute(() => page)
  const view = await mount({ botId: 'bot-chief', roster: rosterOf(), actions: { send: async () => true } })
  await settle()
  assert.equal(intervals.length, 1)
  assert.equal(intervals[0].ms, AGENT_CHAT_POLL_MS)
  const initialChats = chatPayloads().length
  page = { items: [{ kind: 'user', text: 'First', time: 1, seq: 1 }, { kind: 'bot', text: 'Polled reply', time: 2, seq: 2 }], cursor: null }
  await React.act(async () => { intervals[0].fn() })
  await settle(10)
  assert.equal(chatPayloads().length, initialChats + 1)
  assert.ok(document.body.textContent.includes('Polled reply'))
  assert.equal(byClass('bt-agentchat-row').length, 2, 'refreshing replaces matching rows instead of duplicating them')

  page = { items: [{ kind: 'user', text: 'First', time: 1, seq: 1 }, { kind: 'bot', text: 'Polled reply', time: 2, seq: 2 }, { kind: 'bot', text: 'Next reply', time: 3, seq: 3 }], cursor: null }
  await React.act(async () => { intervals[0].fn() })
  await settle(10)
  assert.equal(byClass('bt-agentchat-row').length, 3)
  document.hidden = true
  const hiddenChats = chatPayloads().length
  await React.act(async () => { intervals[0].fn() })
  await settle()
  assert.equal(chatPayloads().length, hiddenChats, 'hidden pages skip polling')
  document.hidden = false
  await React.act(async () => { document.dispatchEvent(new window.Event('visibilitychange')) })
  await settle(10)
  assert.equal(chatPayloads().length, hiddenChats + 1, 'becoming visible refreshes immediately')
  await view.unmount()
  assert.equal(intervals[0].cleared, true)

  resetHarness()
  fetchImpl = chatRoute(() => ({ items: [], cursor: null }))
  const hidden = await mount({ botId: 'bot-chief', roster: rosterOf(), actions: { send: async () => true }, visible: false })
  assert.equal(intervals.length, 0)
  await hidden.unmount()
})

test('AgentChatView switches to another assignee target and reloads its name, avatar and history', async () => {
  resetHarness()
  fetchImpl = chatRoute((payload) => payload.botId === 'bot-deploy'
    ? { items: [{ kind: 'user', text: 'Deploy chat', time: 1, seq: 1 }], cursor: null }
    : { items: [{ kind: 'user', text: 'Chief chat', time: 1, seq: 1 }], cursor: null })
  const actions = { send: async () => true }
  const view = await mount({ botId: 'bot-chief', roster: rosterOf(), actions })
  await settle()
  assert.equal(document.body.querySelector('.bt-agentchat-name').textContent, 'Chief')
  assert.ok(document.body.textContent.includes('Chief chat'))
  await view.rerender({ botId: 'bot-deploy', roster: rosterOf(), actions })
  await settle(10)
  assert.equal(document.body.querySelector('.bt-agentchat-name').textContent, 'Deploy')
  assert.equal(document.body.querySelector('.bt-agentchat-bar').querySelector('.bt-mark').getAttribute('data-bot'), 'bot-deploy')
  assert.deepEqual(plain(chatPayloads().at(-1)), { botId: 'bot-deploy' })
  assert.ok(document.body.textContent.includes('Deploy chat'))
  assert.equal(document.body.textContent.includes('Chief chat'), false)
  await view.unmount()
})

test('agent chat stays in the lazy BotPanel side app and keeps the eager bundle within budget', () => {
  const panel = readFileSync(join(REPO, 'ds-bot/src/client/browser-pane.js'), 'utf8')
  assert.match(panel, /import \{ AgentChatView \} from '\.\/agent-chat-app\.js'/)
  assert.match(panel, /id: 'agent-chat'/)
  assert.match(panel, /menu: false/)
  assert.match(panel, /render: \(\{ agentChat, roster, actions, visible, useSessionStatus \}\)/)
  const overlaysLazy = readFileSync(join(APP, 'ui/src/overlays-lazy.js'), 'utf8')
  assert.match(overlaysLazy, /import\('\.\.\/\.\.\/\.\.\/ds-bot\/src\/client\/browser-pane\.js'\)/)
  for (const eagerFile of ['ds-bot/src/client/index.js', 'app/ui/src/app.js', 'app/ui/src/main.js', 'app/ui/src/team.js', 'app/ui/src/overlays-lazy.js']) {
    const source = readFileSync(join(REPO, eagerFile), 'utf8')
    assert.doesNotMatch(source, /agent-chat-app\.js/, `${eagerFile} must not import the lazy Agent chat view`)
  }
  const distIndex = join(APP, 'ui/dist/index.html')
  if (existsSync(distIndex)) {
    const html = readFileSync(distIndex, 'utf8')
    const eagerJs = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.js)"/g)].map(match => match[1])
    let total = 0
    for (const file of eagerJs) {
      const full = join(APP, 'ui/dist', file)
      total += statSync(full).size
      assert.doesNotMatch(readFileSync(full, 'utf8'), /bt-agentchat/, `${file} must not hold Agent chat markup/styles`)
    }
    assert.ok(total < 1_382_400, `eager JS budget regression: ${total} B`)
    const assets = readdirSync(join(APP, 'ui/dist/assets'))
    const panelChunk = assets.find(file => file.startsWith('browser-pane-') && file.endsWith('.js'))
    assert.ok(panelChunk, 'browser-pane lazy chunk must exist')
    const panelSource = readFileSync(join(APP, 'ui/dist/assets', panelChunk), 'utf8')
    assert.match(panelSource, /bt-agentchat/)
    assert.match(panelSource, /agent-chat/)
  }
})
