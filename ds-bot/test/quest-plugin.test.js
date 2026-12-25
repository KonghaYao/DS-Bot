// Quest mode is merged into the ds-bot package from dsh-quest 1.0.0: the host half
// mounts as the `ds-bot/quest` subpath plugin, and the browser half is bundled into
// ds-bot/client.js for the DSH Web page.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { apply as applyQuest, inject, name, questIdForMessage } from '../src/quest/index.js'
import { createQuestPlugin } from '../src/client/quest.js'

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))

function request(body, origin = 'http://localhost:1234', headers = {}) {
  return {
    method: 'POST',
    headers: { cookie: 'dsh-auth-local=1', origin, ...headers },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(body)
    },
  }
}

function response() {
  return {
    status: null,
    body: '',
    writeHead(status) { this.status = status },
    end(chunk) { this.body += String(chunk ?? '') },
  }
}

function mountHost(profileDir, { origin = 'http://localhost:1234', omitGetOrigin = false, roster } = {}) {
  const routes = new Map()
  const sections = []
  const handlers = new Map()
  const provided = new Map()
  if (roster !== undefined) provided.set('dsBotRoster', roster)
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { try { dispose?.() } catch {} } },
    systemPrompt: { section(definition) { sections.push(definition); return () => {} } },
    on(event, handler) { handlers.set(event, handler); return () => {} },
    provide(name, service) { provided.set(name, service) },
    get(name) { return provided.get(name) },
    webServer: {
      ...(omitGetOrigin ? {} : { getOrigin: () => origin }),
      register(route) { routes.set(route.path, route); return () => {} },
    },
  }
  const previous = process.env.DSH_PROFILE_DIR
  process.env.DSH_PROFILE_DIR = profileDir
  try {
    applyQuest(ctx)
  } finally {
    if (previous === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previous
  }
  return { routes, sections, handlers, provided }
}

async function callRpc(route, body) {
  const res = response()
  route.handler(request(JSON.stringify(body)), res)
  await new Promise(resolve => setTimeout(resolve, 20))
  return { status: res.status, body: JSON.parse(res.body) }
}

test('the ds-bot/quest host entry mounts its prompt section, hook and RPC route with mode on by default', async () => {
  assert.equal(name, 'quest')
  assert.deepEqual(inject, ['webServer', 'systemPrompt'])
  const pkg = JSON.parse(readFileSync(join(PLUGIN, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./quest'], './src/quest/index.js')
  assert.ok(pkg.files.includes('src/quest/'))
  const patch = readFileSync(join(PLUGIN, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /- id: quest\n\s+name: ds-bot\/quest/)

  const dir = mkdtempSync(join(tmpdir(), 'ds-bot-quest-'))
  try {
    const { routes, sections, handlers, provided } = mountHost(dir)
    assert.deepEqual([...routes.keys()], ['/quest/rpc'])
    assert.deepEqual(sections.map(section => section.name), ['quest-mode-protocol'])
    assert.equal(sections[0].order, 650)
    assert.match(sections[0].text({ agent: { id: 'sess-1' } }), /Quest mode protocol/)
    assert.equal(sections[0].text({ agent: { id: '' } }), '')
    assert.equal(sections[0].text({ agent: {} }), '')
    assert.equal(sections[0].text({}), '')
    assert.equal(typeof handlers.get('agent/pre-step'), 'function')
    const questService = provided.get('dsBotQuestMode')
    assert.equal(typeof questService?.isOn, 'function')
    assert.equal(questService.isOn('sess-1'), true)
    assert.equal(questService.isOn('other-session'), true)
    assert.equal(questService.isOn(''), false)
    assert.equal(questService.isOn(null), false)
    assert.equal(questService.isOn(undefined), false)
    assert.equal(questService.isOn('x'.repeat(201)), false)
    assert.match(questIdForMessage({ id: 'message-1' }), /^q_[0-9a-f]{8}$/)

    // Reading RPC state defaults to on and writes no redundant entry.
    const route = routes.get('/quest/rpc')
    const initial = await callRpc(route, { method: 'state', args: { sessionId: 'sess-1' } })
    assert.equal(initial.status, 200)
    assert.deepEqual(initial.body, { ok: true, value: { on: true } })
    assert.equal(existsSync(join(dir, 'quest', 'state.json')), false)

    // Turning the mode off through the RPC persists only the explicit off session.
    const off = await callRpc(route, { method: 'setMode', args: { sessionId: 'sess-1', on: false } })
    assert.equal(off.status, 200)
    assert.deepEqual(off.body, { ok: true, value: { on: false } })
    assert.equal(sections[0].text({ agent: { id: 'sess-1' } }), '')
    assert.match(sections[0].text({ agent: { id: 'other-session' } }), /Quest mode protocol/)
    assert.equal(questService.isOn('sess-1'), false)
    assert.equal(questService.isOn('other-session'), true)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'quest', 'state.json'), 'utf8')), {
      version: 1,
      sessions: { 'sess-1': { on: false } },
    })
    const offState = await callRpc(route, { method: 'state', args: { sessionId: 'sess-1' } })
    assert.deepEqual(offState.body, { ok: true, value: { on: false } })

    // Turning it back on restores the default without keeping an on:true entry.
    const on = await callRpc(route, { method: 'setMode', args: { sessionId: 'sess-1', on: true } })
    assert.deepEqual(on.body, { ok: true, value: { on: true } })
    assert.match(sections[0].text({ agent: { id: 'sess-1' } }), /Quest mode protocol/)
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'quest', 'state.json'), 'utf8')), {
      version: 1,
      sessions: {},
    })
    const invalid = await callRpc(route, { method: 'state', args: { sessionId: '' } })
    assert.equal(invalid.body.ok, false)
    assert.equal(invalid.body.error.code, 'INVALID_ARGUMENT')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('quest RPC trusts the public Host behind a proxy and mounts without a listener origin', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ds-bot-quest-'))
  try {
    // A proxy forwards the public address in Host/Origin while the listener binds 127.0.0.1.
    const { routes } = mountHost(dir, { origin: 'http://127.0.0.1:3001' })
    const route = routes.get('/quest/rpc')
    const body = JSON.stringify({ method: 'state', args: { sessionId: 'sess-1' } })
    const publicOrigin = 'http://e5169d13-4d72-4fd5-83a0-9c395d741616.mothership.ai:3001'
    const publicHost = 'e5169d13-4d72-4fd5-83a0-9c395d741616.mothership.ai:3001'
    const okRes = response()
    route.handler(request(body, publicOrigin, { host: publicHost }), okRes)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(okRes.status, 200)
    assert.deepEqual(JSON.parse(okRes.body), { ok: true, value: { on: true } })

    const evilRes = response()
    route.handler(request(body, 'http://evil.example', { host: publicHost }), evilRes)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(evilRes.status, 401)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  const bare = mkdtempSync(join(tmpdir(), 'ds-bot-quest-'))
  try {
    const { routes } = mountHost(bare, { omitGetOrigin: true })
    assert.equal(typeof routes.get('/quest/rpc').handler, 'function')
  } finally {
    rmSync(bare, { recursive: true, force: true })
  }
})

test('the quest host pre-step tags every human message by default and stops for explicitly off sessions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ds-bot-quest-'))
  try {
    const { routes, handlers, provided } = mountHost(dir)
    assert.equal(provided.get('dsBotQuestMode').isOn('sess-1'), true)

    const first = { id: 'm1', role: 'user', content: [{ type: 'text', text: 'first task' }], source: { kind: 'user' } }
    const second = { id: 'm2', role: 'user', content: [{ type: 'text', text: 'second task' }], source: { kind: 'user' } }
    const agent = { id: 'sess-1', session: { deriveMessages: () => [] } }
    const preStep = handlers.get('agent/pre-step')
    const decision = await preStep({ agent }, async () => ({ kind: 'enter', messages: [first, second] }))
    const textOf = message => message.content.map(block => block.text ?? '').join('')
    const id1 = questIdForMessage(first)
    const id2 = questIdForMessage(second)
    assert.notEqual(id1, id2)
    assert.equal(textOf(decision.messages[0]), `[${id1}] first task`)
    assert.equal(textOf(decision.messages[1]), `[${id2}] second task`)

    // Retrying the same already-tagged messages leaves the tags unchanged.
    const retried = await preStep({ agent }, async () => ({ kind: 'enter', messages: decision.messages }))
    assert.deepEqual(retried.messages, decision.messages)

    // A step with one human message still gets its quest id.
    const single = await preStep({ agent }, async () => ({ kind: 'enter', messages: [second] }))
    assert.equal(textOf(single.messages[0]), `[${id2}] second task`)

    // Invalid session ids never receive tags.
    const untagged = { id: 'm3', role: 'user', content: [{ type: 'text', text: 'no session' }], source: { kind: 'user' } }
    for (const id of ['', undefined]) {
      const invalidAgent = { id, session: { deriveMessages: () => [] } }
      const unchanged = await preStep({ agent: invalidAgent }, async () => ({ kind: 'enter', messages: [untagged] }))
      assert.equal(textOf(unchanged.messages[0]), 'no session')
    }

    // Turning the mode off stops tagging for that session only.
    const off = await callRpc(routes.get('/quest/rpc'), { method: 'setMode', args: { sessionId: 'sess-1', on: false } })
    assert.deepEqual(off.body, { ok: true, value: { on: false } })
    const disabled = await preStep({ agent }, async () => ({ kind: 'enter', messages: [first] }))
    assert.equal(textOf(disabled.messages[0]), 'first task')
    const otherAgent = { id: 'sess-2', session: { deriveMessages: () => [] } }
    const other = await preStep({ agent: otherAgent }, async () => ({ kind: 'enter', messages: [first] }))
    assert.equal(textOf(other.messages[0]), `[${id1}] first task`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('quest mode loads legacy on:true state as default-on and persists explicit off sessions across restarts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ds-bot-quest-'))
  try {
    mkdirSync(join(dir, 'quest'), { recursive: true })
    writeFileSync(join(dir, 'quest', 'state.json'), JSON.stringify({
      version: 1,
      sessions: {
        'sess-on': { on: true },
        'sess-off': { on: false },
        '': { on: false },
        ['x'.repeat(201)]: { on: false },
      },
    }))
    const first = mountHost(dir)
    const service = first.provided.get('dsBotQuestMode')
    assert.equal(service.isOn('sess-on'), true)
    assert.equal(service.isOn('sess-off'), false)
    assert.equal(service.isOn('fresh-session'), true)
    assert.equal(service.isOn(''), false)
    assert.match(first.sections[0].text({ agent: { id: 'sess-on' } }), /Quest mode protocol/)
    assert.equal(first.sections[0].text({ agent: { id: 'sess-off' } }), '')
    const offState = await callRpc(first.routes.get('/quest/rpc'), { method: 'state', args: { sessionId: 'sess-off' } })
    assert.deepEqual(offState.body, { ok: true, value: { on: false } })
    const onState = await callRpc(first.routes.get('/quest/rpc'), { method: 'state', args: { sessionId: 'sess-on' } })
    assert.deepEqual(onState.body, { ok: true, value: { on: true } })

    // Re-enabling the off session clears its entry and drops invalid/legacy rows on save.
    const enabled = await callRpc(first.routes.get('/quest/rpc'), { method: 'setMode', args: { sessionId: 'sess-off', on: true } })
    assert.deepEqual(enabled.body, { ok: true, value: { on: true } })
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'quest', 'state.json'), 'utf8')), { version: 1, sessions: {} })

    // An explicit off persists and reloads in a fresh plugin instance.
    const off = await callRpc(first.routes.get('/quest/rpc'), { method: 'setMode', args: { sessionId: 'sess-on', on: false } })
    assert.deepEqual(off.body, { ok: true, value: { on: false } })
    const second = mountHost(dir)
    const reloaded = second.provided.get('dsBotQuestMode')
    assert.equal(reloaded.isOn('sess-on'), false)
    assert.equal(reloaded.isOn('sess-off'), true)
    assert.equal(second.sections[0].text({ agent: { id: 'sess-on' } }), '')
    assert.match(second.sections[0].text({ agent: { id: 'sess-off' } }), /Quest mode protocol/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('quest mode is on only for the main Bot private chat and off for every other session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ds-bot-quest-'))
  try {
    const main = 'main-chat'
    const { routes, sections, handlers, provided } = mountHost(dir, { roster: { isMainChat: id => id === main } })
    const service = provided.get('dsBotQuestMode')
    const route = routes.get('/quest/rpc')
    const preStep = handlers.get('agent/pre-step')
    const prompt = sections[0]
    const textOf = message => message.content.map(block => block.text ?? '').join('')
    const step = async (sessionId, message) => preStep(
      { agent: { id: sessionId, session: { deriveMessages: () => [] } } },
      async () => ({ kind: 'enter', messages: [message] }),
    )
    const userMessage = id => ({ id, role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } })

    // The main Bot's own chat keeps the existing default-on behavior.
    assert.equal(service.isOn(main), true)
    assert.match(prompt.text({ agent: { id: main } }), /Quest mode protocol/)
    const mainMessage = userMessage('main-message')
    const mainDecision = await step(main, mainMessage)
    assert.equal(textOf(mainDecision.messages[0]), `[${questIdForMessage(mainMessage)}] hello`)
    const mainState = await callRpc(route, { method: 'state', args: { sessionId: main } })
    assert.deepEqual(mainState.body, { ok: true, value: { on: true } })

    for (const sessionId of [
      'other-bot-chat',
      'agent-mode-session',
      'subagent-session',
      'group-room',
      'group-member',
      'background-task',
    ]) {
      assert.equal(service.isOn(sessionId), false, sessionId)
      assert.equal(prompt.text({ agent: { id: sessionId } }), '', sessionId)
      const message = userMessage(`msg-${sessionId}`)
      const decision = await step(sessionId, message)
      assert.equal(textOf(decision.messages[0]), 'hello', sessionId)
      const state = await callRpc(route, { method: 'state', args: { sessionId } })
      assert.deepEqual(state.body, { ok: true, value: { on: false } }, sessionId)
      const enable = await callRpc(route, { method: 'setMode', args: { sessionId, on: true } })
      assert.deepEqual(enable.body, { ok: true, value: { on: false } }, sessionId)
      const disable = await callRpc(route, { method: 'setMode', args: { sessionId, on: false } })
      assert.deepEqual(disable.body, { ok: true, value: { on: false } }, sessionId)
    }
    assert.equal(existsSync(join(dir, 'quest', 'state.json')), false, 'ineligible sessions write no state entries')

    // The main Bot can still be turned off explicitly and back on.
    const off = await callRpc(route, { method: 'setMode', args: { sessionId: main, on: false } })
    assert.deepEqual(off.body, { ok: true, value: { on: false } })
    assert.equal(service.isOn(main), false)
    assert.equal(prompt.text({ agent: { id: main } }), '')
    const offDecision = await step(main, userMessage('main-off-message'))
    assert.equal(textOf(offDecision.messages[0]), 'hello')
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'quest', 'state.json'), 'utf8')), {
      version: 1,
      sessions: { [main]: { on: false } },
    })
    const on = await callRpc(route, { method: 'setMode', args: { sessionId: main, on: true } })
    assert.deepEqual(on.body, { ok: true, value: { on: true } })
    assert.equal(service.isOn(main), true)
    assert.match(prompt.text({ agent: { id: main } }), /Quest mode protocol/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('legacy state.json on entries for non-main sessions stay forced off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ds-bot-quest-'))
  try {
    mkdirSync(join(dir, 'quest'), { recursive: true })
    writeFileSync(join(dir, 'quest', 'state.json'), JSON.stringify({
      version: 1,
      sessions: {
        'main-chat': { on: true },
        'main-off': { on: false },
        'other-chat': { on: true },
      },
    }))
    const { routes, sections, provided } = mountHost(dir, {
      roster: { isMainChat: id => id === 'main-chat' || id === 'main-off' },
    })
    const service = provided.get('dsBotQuestMode')
    assert.equal(service.isOn('main-chat'), true)
    assert.equal(service.isOn('main-off'), false)
    assert.equal(service.isOn('other-chat'), false)
    assert.match(sections[0].text({ agent: { id: 'main-chat' } }), /Quest mode protocol/)
    assert.equal(sections[0].text({ agent: { id: 'main-off' } }), '')
    assert.equal(sections[0].text({ agent: { id: 'other-chat' } }), '')

    const route = routes.get('/quest/rpc')
    const state = await callRpc(route, { method: 'state', args: { sessionId: 'other-chat' } })
    assert.deepEqual(state.body, { ok: true, value: { on: false } })
    const attempt = await callRpc(route, { method: 'setMode', args: { sessionId: 'other-chat', on: true } })
    assert.deepEqual(attempt.body, { ok: true, value: { on: false } })
    assert.equal(service.isOn('other-chat'), false)
    const mainOff = await callRpc(route, { method: 'setMode', args: { sessionId: 'main-chat', on: false } })
    assert.deepEqual(mainOff.body, { ok: true, value: { on: false } })
    assert.equal(service.isOn('main-chat'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('quest re-checks dsBotRoster on every call when it is provided after mounting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ds-bot-quest-'))
  try {
    const { routes, sections, handlers, provided } = mountHost(dir)
    const service = provided.get('dsBotQuestMode')
    const prompt = sections[0]
    assert.equal(service.isOn('sess-1'), true)
    assert.equal(service.isOn('main-session'), true)

    provided.set('dsBotRoster', { isMainChat: id => id === 'main-session' })
    assert.equal(service.isOn('sess-1'), false)
    assert.equal(service.isOn('main-session'), true)
    assert.equal(prompt.text({ agent: { id: 'sess-1' } }), '')
    assert.match(prompt.text({ agent: { id: 'main-session' } }), /Quest mode protocol/)
    const preStep = handlers.get('agent/pre-step')
    const message = { id: 'm1', role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }
    const unchanged = await preStep(
      { agent: { id: 'sess-1', session: { deriveMessages: () => [] } } },
      async () => ({ kind: 'enter', messages: [message] }),
    )
    assert.equal(unchanged.messages[0].content.map(block => block.text ?? '').join(''), 'hello')
    const state = await callRpc(routes.get('/quest/rpc'), { method: 'state', args: { sessionId: 'sess-1' } })
    assert.deepEqual(state.body, { ok: true, value: { on: false } })
    const attempt = await callRpc(routes.get('/quest/rpc'), { method: 'setMode', args: { sessionId: 'sess-1', on: true } })
    assert.deepEqual(attempt.body, { ok: true, value: { on: false } })
    assert.equal(existsSync(join(dir, 'quest', 'state.json')), false)

    // A roster without the lookup keeps the standalone default; a throwing lookup stays off.
    provided.set('dsBotRoster', {})
    assert.equal(service.isOn('sess-1'), true)
    provided.set('dsBotRoster', { isMainChat() { throw new Error('boom') } })
    assert.equal(service.isOn('sess-1'), false)
    assert.equal(prompt.text({ agent: { id: 'sess-1' } }), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the merged quest browser module registers its view target and slots', () => {
  const plugin = createQuestPlugin()
  assert.deepEqual(plugin.inject, ['slots', 'locale', 'uiConversation', 'sessions', 'conversation'])
  assert.equal(typeof plugin.apply, 'function')

  const views = []
  const registered = []
  const registeredIds = []
  const document = {
    head: { appendChild() {} },
    createElement() {
      return { id: '', dataset: {}, style: {}, remove() {} }
    },
  }
  const previousDocument = globalThis.document
  globalThis.document = document
  try {
    const ctx = {
      locale: { bind: () => key => key, register: () => () => {} },
      effect(fn) { fn(); return () => {} },
      slots: {
        entries(slotName) {
          if (slotName !== 'conversation.session') return []
          return [{ store: { create() {}, spec: { actions: { setView() {} } } } }]
        },
        inject(slotName, setup) {
          setup()
          return () => {}
        },
        register(options) {
          registered.push(options.name)
          registeredIds.push({ name: options.name, id: options.id })
          return () => {}
        },
      },
      uiConversation: {
        views: { register(view) { views.push(view.target); return () => {} } },
        binding() { return { activate() {} } },
      },
      sessions: { binding() { return undefined }, scope() { return undefined } },
    }
    plugin.apply(ctx)
    assert.deepEqual(views, ['quest'])
    assert.ok(registered.includes('conversation.view'))
    assert.ok(registered.includes('conversation.input.dock'))
    // Quest mode is on by default; the header/hero mode toggles are gone.
    assert.equal(registered.includes('conversation.hero.options'), false)
    assert.equal(registered.includes('conversation.session.header.utilities'), false)
    // Quest keeps queued prompts as queue items for the host to promote at step
    // boundaries; only the quote-source dock remains under conversation.input.dock.
    assert.deepEqual(
      registeredIds.filter(entry => entry.name === 'conversation.input.dock').map(entry => entry.id),
      ['quest-quote-source'],
    )
    assert.equal(registeredIds.some(entry => entry.id === 'quest-steer-queue'), false)
    assert.equal(registeredIds.some(entry => entry.id === 'quest-mode'), false)
  } finally {
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
})

test('QuestView wraps every branch in a flow column with a running slot for the activity row', async () => {
  const { JSDOM } = createRequire(join(process.env.DSH_HARNESS ?? join(PLUGIN, '..', 'deepseek-harness'), 'package.json'))('jsdom')
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' })
  const { outputFiles } = await build({
    stdin: {
      contents: "export { createQuestPlugin } from './src/client/quest.js'\nexport { findHost, releaseHost } from './src/client/activity-row.js'\n",
      resolveDir: PLUGIN,
    },
    bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
    external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
  })
  let currentMode = { status: 'loading', on: false, busy: false, error: null }
  const ReactStub = {
    Fragment: Symbol('Fragment'),
    memo: fn => fn,
    createElement(type, props, ...children) {
      return {
        type,
        props: props ?? {},
        children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false && child !== true),
      }
    },
    useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
    useRef(initial) { return { current: initial } },
    useMemo(make) { return make() },
    useCallback(fn) { return fn },
    useEffect() {},
    useLayoutEffect() {},
    useSyncExternalStore() { return currentMode },
    createContext(value) { return { Provider: ({ children }) => children, _value: value } },
    useContext(context) { return context?._value },
  }
  const mod = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    module: mod, exports: mod.exports, console,
    window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
    setTimeout, clearTimeout,
    requestAnimationFrame: fn => { fn(); return 1 }, cancelAnimationFrame() {},
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, value: { on: true } }) }),
    require: name => (name === 'react' ? ReactStub : name === 'react-dom' ? { createPortal: node => node } : {}),
  })
  const { createQuestPlugin, findHost, releaseHost } = mod.exports
  const plugin = createQuestPlugin()
  let QuestView = null
  const ctx = {
    locale: { bind: () => key => key, register: () => () => {} },
    effect(fn) { fn(); return () => {} },
    slots: {
      entries() { return [] },
      inject(slotName, setup) { setup(); return () => {} },
      register(options, component) {
        if (options.name === 'conversation.view' && options.id === 'quest') QuestView = component
        return () => {}
      },
    },
    uiConversation: { views: { register() { return () => {} } } },
    sessions: { binding() { return undefined }, scope() { return undefined } },
  }
  plugin.apply(ctx)
  assert.equal(typeof QuestView, 'function')

  // CSS: the column owns the flow vars and the running slot is absolute (no layout gap),
  // with no new !important.
  const style = dom.window.document.getElementById('dsh-quest-styles')
  assert.ok(style, 'quest styles are installed')
  const css = style.textContent
  const columnRule = /\.dq-column\s*\{([^}]*)\}/s.exec(css)
  assert.ok(columnRule)
  assert.match(columnRule[1], /position:\s*relative/)
  assert.match(columnRule[1], /--bt-flow-gap:\s*0px/)
  assert.doesNotMatch(columnRule[1], /!important/)
  const runningRule = /\.dq-column\s*>\s*\[data-bt-running\]\s*\{([^}]*)\}/s.exec(css)
  assert.ok(runningRule)
  const runningCss = runningRule[1].replace(/\s+/g, ' ')
  for (const prop of ['position: absolute', 'left: 0', 'top: 0', 'width: 0', 'height: 0', 'overflow: hidden']) {
    assert.ok(runningCss.includes(prop), `running slot rule missing ${prop}`)
  }
  assert.doesNotMatch(runningRule[1], /!important/)
  assert.equal((css.match(/!important/g) ?? []).length, 0)

  const findNodes = (node, pred, out = []) => {
    if (node === null || node === undefined || typeof node !== 'object') return out
    if (Array.isArray(node)) { for (const child of node) findNodes(child, pred, out); return out }
    if (pred(node)) out.push(node)
    for (const child of node.children ?? []) findNodes(child, pred, out)
    return out
  }
  const textOf = (node) => {
    if (node === null || node === undefined || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    return textOf(node.children)
  }
  const treeToDom = (node) => {
    if (typeof node === 'string' || typeof node === 'number') return dom.window.document.createTextNode(String(node))
    if (!node || typeof node !== 'object') return null
    if (typeof node.type !== 'string') throw new Error(`unexpected component ${String(node.type)} in QuestView branch`)
    const el = dom.window.document.createElement(node.type)
    for (const [key, value] of Object.entries(node.props ?? {})) {
      if (key === 'children' || key === 'key' || key === 'ref' || typeof value === 'function' || value === undefined || value === null || value === false) continue
      if (key === 'className') el.className = value
      else if (value === true) el.setAttribute(key, '')
      else el.setAttribute(key, String(value))
    }
    for (const child of node.children ?? []) {
      const childEl = treeToDom(child)
      if (childEl) el.appendChild(childEl)
    }
    return el
  }

  const branches = [
    { name: 'subagent', session: { subagent: { id: 'sub' } }, marker: 'view.subagent' },
    { name: 'main-only', eligible: false, mode: { status: 'ready', on: true, busy: false, error: null }, marker: 'view.mainOnly' },
    { name: 'loading', mode: { status: 'loading', on: false, busy: false, error: null }, marker: 'view.loading' },
    { name: 'error', mode: { status: 'error', on: false, busy: false, error: 'boom' }, marker: 'view.modeError' },
    { name: 'off', mode: { status: 'ready', on: false, busy: false, error: null }, marker: 'view.off' },
    { name: 'snapshot-loading', mode: { status: 'ready', on: true, busy: false, error: null }, snapshot: undefined, marker: 'view.loadingThread' },
    { name: 'normal', mode: { status: 'ready', on: true, busy: false, error: null }, snapshot: {}, marker: 'view.empty' },
  ]
  try {
    for (const branch of branches) {
      currentMode = branch.mode ?? { status: 'loading', on: false, busy: false, error: null }
      const session = { running: false, subagent: null, removed: false, hasMore: false, loadingOlder: false, ...(branch.session ?? {}) }
      const snapshot = Object.prototype.hasOwnProperty.call(branch, 'snapshot') ? branch.snapshot : undefined
      const eligible = branch.eligible ?? true
      const tree = QuestView({
        sessionId: 'sess-quest',
        useSession: selector => selector(session),
        useQuestChat: selector => selector(snapshot),
        useQuestEligible: selector => selector(eligible),
        t: key => key,
        loadOlder: async () => {},
      })
      const columns = findNodes(tree, node => node.props?.className === 'dq-column')
      assert.equal(columns.length, 1, branch.name)
      const column = columns[0]
      assert.equal(column.props['data-bt-flow'], '', branch.name)
      const visibleChildren = (column.children ?? []).filter(Boolean)
      const runningSlots = visibleChildren.filter(child => child?.props && Object.prototype.hasOwnProperty.call(child.props, 'data-bt-running'))
      assert.equal(runningSlots.length, 1, `${branch.name}: one running slot`)
      assert.equal(runningSlots[0], visibleChildren.at(-1), `${branch.name}: running slot is the column tail`)
      assert.equal(runningSlots[0].props['data-bt-running'], '')
      assert.ok(textOf(column).includes(branch.marker), `${branch.name}: marker ${branch.marker}`)

      dom.window.document.body.innerHTML = ''
      const view = dom.window.document.createElement('div')
      view.className = 'dq-view'
      view.appendChild(treeToDom(column))
      dom.window.document.body.appendChild(view)
      releaseHost()
      const host = findHost()
      assert.ok(host, `${branch.name}: findHost returns a host`)
      assert.ok(host.classList.contains('dq-column'), `${branch.name}: findHost returns .dq-column`)
      assert.equal(host.getAttribute('data-bt-flow'), '')
    }
  } finally {
    releaseHost()
    dom.window.close()
  }
})

test('the merged quest browser module animates only the body layer and memoizes Quest sections', () => {
  const source = readFileSync(join(PLUGIN, 'src/client/quest.js'), 'utf8')
  assert.doesNotMatch(source, /grid-template-rows/)
  assert.doesNotMatch(source, /useQuestCollapse/)
  assert.match(source, /\.dq-quest-body\[data-open='true'\] > \.dq-quest-body-in \{\s*animation: dq-quest-body-enter 160ms ease-out;/)
  assert.match(source, /@keyframes dq-quest-body-enter \{\s*from \{ opacity: 0; transform: translateY\(-4px\); \}/)
  assert.match(source, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.dq-quest-body\[data-open='true'\] > \.dq-quest-body-in \{ animation: none; \}/)
  assert.match(source, /body\[data-bt-effects=off\] \.dq-quest-chevron,[\s\S]*?transition: none;/)
  assert.match(source, /body\[data-bt-effects=off\] \.dq-quest-body\[data-open='true'\] > \.dq-quest-body-in,[\s\S]*?animation: none;/)
  assert.match(source, /const QuestSection = memo\(function QuestSection\(/)
  assert.match(source, /const analysis = useMemo\(/)
  assert.match(source, /entryViewCache = new WeakMap\(\)/)
  assert.doesNotMatch(source, /QuestSteerDock|collectNewSteerableQueueIds|quest-steer-queue/)
  assert.doesNotMatch(source, /kind: 'steer'/)
  assert.match(source, /cached\.qt === qt/)
  assert.match(source, /\[open, quest\.entries, qt\]/)
  assert.match(source, /if \(markdownCache\.size >= MARKDOWN_CACHE_LIMIT\)/)
  assert.match(source, /--dq-quest-sticky-top: 0px;/)
  assert.doesNotMatch(source, /--dq-quest-sticky-top: calc\(60px/)
  // QuestView only auto-enables Quest mode for the main Bot's private chat.
  assert.match(source, /if \(!questEligible\) return;/)
  assert.match(source, /snapshot\.mainBotId === bot\.id/)
  assert.match(source, /questEligible,/)
  assert.match(source, /view\.mainOnly/)
  // No mode toggle button or slot registration remains.
  assert.doesNotMatch(source, /\.dq-mode-toggle|dq-mode-state|QuestModeToggle|installModeToggles/)
  assert.doesNotMatch(source, /'mode\.(?:label|enter|exit|stateOn|stateOff|stateError|busy|loading|onTooltip|offTooltip|runningTooltip)'/)
  assert.doesNotMatch(source, /view\.enabling/)
  // The Quest view keeps its host-state loading/error handling and mode target registration.
  assert.match(source, /target: SOURCE_VIEW/)
  assert.match(source, /id: SOURCE_VIEW/)
  assert.match(source, /\.dq-quest\[data-open='true'\] > \.dq-quest-head \{\s*position: sticky;\s*top: var\(--dq-quest-sticky-top\);\s*z-index: 3;\s*background: linear-gradient\(var\(--bt-main\), var\(--bt-main\)\), linear-gradient\(var\(--bt-main\), var\(--bt-main\)\), var\(--bt-main\);\s*box-shadow: 0 1px 0 var\(--dsw-alias-border-l1\);\s*\}/)
  // Quest header title and kicker use normal weight, not bold.
  assert.match(source, /\.dq-quest-title \{[^}]*font-weight: 400;[^}]*\}/)
  assert.match(source, /\.dq-kicker \{[^}]*font-weight: 400;[^}]*\}/)
  assert.doesNotMatch(source, /\.dq-quest-head[^{]*\{[^}]*font-weight: (?:500|600|650|700)/)
  assert.match(source, /linear-gradient\(var\(--dq-quest-hover\), var\(--dq-quest-hover\)\),\s*linear-gradient\(var\(--bt-main\), var\(--bt-main\)\),\s*linear-gradient\(var\(--bt-main\), var\(--bt-main\)\),\s*var\(--bt-main\);/)
  const dshCss = readFileSync(join(PLUGIN, 'src/client/styles-dsh.js'), 'utf8')
  // DSH Quest lays the header in flow and moves scroll top clearance to the inner column,
  // so sticky Quest headers meet the header/island bottom without padding or island-height math.
  assert.match(dshCss, /body:has\(\.dq-view\) header\[class\*="_header"\]:has\(\.bt-head\)\{position:relative!important;top:auto;left:auto;right:auto;min-height:0;flex:none;border-bottom-width:0\}/)
  assert.match(dshCss, /body:has\(\.dq-view\) header\[class\*="_header"\]:has\(\.bt-head\)::before\{content:none\}/)
  assert.match(dshCss, /body:has\(\.dq-view\) header\[class\*="_header"\]:has\(\.bt-head\) \.bt-head\{height:auto;min-height:40px;align-items:flex-start\}/)
  assert.match(dshCss, /\[class\*="_scroll"\]:has\(> \[class\*="_column"\]\)\{padding:0 calc\(11px/)
  assert.match(dshCss, /\[class\*="_scroll"\]:has\(> \[class\*="_column"\]\)>\[class\*="_column"\]\{padding-top:calc\(60px/)
  assert.match(dshCss, /body\[data-bt-goal\] \[class\*="_scroll"\]:has\(> \[class\*="_column"\]\)>\[class\*="_column"\]\{padding-top:calc\(90px/)
  assert.match(dshCss, /body\[data-bt-goal="2"\] \[class\*="_scroll"\]:has\(> \[class\*="_column"\]\)>\[class\*="_column"\]\{padding-top:calc\(120px/)
})
