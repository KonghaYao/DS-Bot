// Quest mode is merged into the ds-bot package from dsh-quest 1.0.0: the host half
// mounts as the `ds-bot/quest` subpath plugin, and the browser half is bundled into
// ds-bot/client.js for the DSH Web page.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { apply as applyQuest, inject, name, questIdForMessage } from '../src/quest/index.js'
import { createQuestPlugin } from '../src/client/quest.js'

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))

function request(body, origin = 'http://localhost:1234') {
  return {
    method: 'POST',
    headers: { cookie: 'dsh-auth-local=1', origin },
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

function mountHost(profileDir) {
  const routes = new Map()
  const sections = []
  const handlers = new Map()
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { try { dispose?.() } catch {} } },
    systemPrompt: { section(definition) { sections.push(definition); return () => {} } },
    on(event, handler) { handlers.set(event, handler); return () => {} },
    get() { return undefined },
    webServer: {
      getOrigin: () => 'http://localhost:1234',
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
  return { routes, sections, handlers }
}

test('the ds-bot/quest host entry mounts its prompt section, hook and RPC route', async () => {
  assert.equal(name, 'quest')
  assert.deepEqual(inject, ['webServer', 'systemPrompt'])
  const pkg = JSON.parse(readFileSync(join(PLUGIN, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./quest'], './src/quest/index.js')
  assert.ok(pkg.files.includes('src/quest/'))
  const patch = readFileSync(join(PLUGIN, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /- id: quest\n\s+name: ds-bot\/quest/)

  const dir = mkdtempSync(join(tmpdir(), 'ds-bot-quest-'))
  try {
    const { routes, sections, handlers } = mountHost(dir)
    assert.deepEqual([...routes.keys()], ['/quest/rpc'])
    assert.deepEqual(sections.map(section => section.name), ['quest-mode-protocol'])
    assert.equal(sections[0].order, 650)
    assert.equal(sections[0].text({ agent: { id: 'sess-1' } }), '')
    assert.equal(typeof handlers.get('agent/pre-step'), 'function')
    assert.match(questIdForMessage({ id: 'message-1' }), /^q_[0-9a-f]{8}$/)

    // Turning the mode on through the merged RPC route persists to the profile and
    // makes the protocol section emit text for that session.
    const res = response()
    routes.get('/quest/rpc').handler(request(JSON.stringify({ method: 'setMode', args: { sessionId: 'sess-1', on: true } })), res)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(res.status, 200)
    assert.deepEqual(JSON.parse(res.body), { ok: true, value: { on: true } })
    assert.match(sections[0].text({ agent: { id: 'sess-1' } }), /Quest mode protocol/)
    assert.equal(sections[0].text({ agent: { id: 'other-session' } }), '')
    const state = JSON.parse(readFileSync(join(dir, 'quest', 'state.json'), 'utf8'))
    assert.deepEqual(state, { version: 1, sessions: { 'sess-1': { on: true } } })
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
    assert.ok(registered.includes('conversation.hero.options'))
    assert.ok(registered.includes('conversation.session.header.utilities'))
  } finally {
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  }
})
