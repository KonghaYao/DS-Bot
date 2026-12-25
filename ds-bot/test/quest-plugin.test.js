// Quest mode is merged into the ds-bot package from dsh-quest 1.0.0: the host half
// mounts as the `ds-bot/quest` subpath plugin, and the browser half is bundled into
// ds-bot/client.js for the DSH Web page.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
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

function mountHost(profileDir, { origin = 'http://localhost:1234', omitGetOrigin = false } = {}) {
  const routes = new Map()
  const sections = []
  const handlers = new Map()
  const provided = new Map()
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
