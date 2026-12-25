import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { format } from 'node:util'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { fakeContext } from './fake-ctx.js'

const PRESETS = ['read-only', 'workspace-write', 'danger-full-access']

function start(team, {
  models = ['deepseek-v4-flash'],
  presets = PRESETS,
  defaultPreset = 'workspace-write',
  withPresets = true,
  setThrows = false,
} = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-inherit-permission-'))
  if (team !== undefined) writeFileSync(join(home, 'state.json'), JSON.stringify(team))
  const writes = []
  const modes = new Map()
  const policies = new Map()
  const permissionPresets = {
    catalog: () => ({ options: presets.map(value => ({ value, name: value })), defaultPreset }),
    resolve: (name) => {
      if (!presets.includes(name)) throw new Error(`permission: unknown preset "${name}"`)
      return { mode: name }
    },
    set: (session, name) => {
      if (setThrows) throw new Error('permission: rejected')
      writes.push([session.id, name])
      modes.set(session.id, name)
    },
    current: session => modes.get(session?.id) ?? defaultPreset,
  }
  const sandboxPolicy = { resolve: ({ session } = {}) => ({ mode: modes.get(session?.id) ?? defaultPreset }) }
  const approval = {
    overrideOf: session => policies.get(session?.id),
    setPolicy: (agent, policy) => { policies.set(agent?.id ?? agent?.session?.id, policy) },
    request: async () => 'allowed-once',
  }
  const services = withPresets ? { permissionPresets, sandboxPolicy, approval } : {}
  const ctx = fakeContext({ services })
  const warnings = []
  ctx.logger.warn = (...args) => warnings.push(format(...args))
  const agents = new Map()
  const sent = []
  const workspaces = new Map()
  let sessions = 0
  const agentOf = (sessionId) => {
    let agent = agents.get(sessionId)
    if (agent === undefined) {
      agent = {
        id: sessionId,
        status: 'idle',
        session: {
          id: sessionId,
          header: {},
          append: (type, data) => { if (type === 'sandbox/mode') modes.set(sessionId, data.mode) },
          deriveMessages: () => [],
        },
        inbox: { nextStep: [], nextTurn: [] },
        followup: message => sent.push({ sessionId, message }),
        inject() {},
      }
      agents.set(sessionId, agent)
    }
    return agent
  }
  Object.assign(ctx, {
    llm: {
      listProviders: () => (models.length > 0 ? [{ id: 'deepseek', name: 'DeepSeek' }] : []),
      listModels: async () => models.map(id => ({ id })),
      resolveModelInfo: async () => ({}),
    },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async path => [...workspaces.values()].find(workspace => workspace.path === path),
      create: async (path) => {
        const workspace = { id: `w${workspaces.size + 1}`, path }
        workspaces.set(workspace.id, workspace)
        return workspace
      },
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sessions}` }),
      resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }),
      selectModel: async () => {},
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  const rt = createRuntime(ctx, { home })
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { call, stop, home, rt, ctx, sent, writes, modes, policies, warnings }
}

const until = async (check, turns = 200, stepMs = 10) => {
  for (let turn = 0; turn < turns; turn += 1) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
  assert.ok(check(), 'condition did not hold')
}

const baseTeam = (permission, extraBots = {}) => ({
  version: 1,
  mainBotIds: ['chief'],
  bots: {
    chief: {
      id: 'chief', sessionId: 'chief', name: 'Chief', role: 'Chief of Staff', instructions: '', createdAt: 1,
      ...(permission === undefined ? {} : { permission }),
    },
    ...extraBots,
  },
  rooms: {},
})

test('a new Bot inherits danger-full-access from the Main Bot and its initial chat session gets the preset', async (t) => {
  const { call, stop, rt, sent, writes } = start(baseTeam('danger-full-access'))
  t.after(stop)
  const made = (await call('create-bot', { name: 'Writer' })).value
  assert.equal(made.permission, 'danger-full-access')
  assert.equal(rt.botOf(made.id).permission, 'danger-full-access')
  assert.ok(writes.some(([id, preset]) => id === made.id && preset === 'danger-full-access'), 'initial Session got the inherited preset')
  await until(() => sent.some(entry => entry.sessionId === made.id))
  const state = (await call('state', {})).value
  assert.equal(state.bots.find(bot => bot.id === made.id).permission, 'danger-full-access')

  // A later Session of the same Bot (fresh part, mention, task) also applies the inherited preset.
  writes.length = 0
  await rt.applyPermission(rt.botOf(made.id), 'fresh-session')
  assert.deepEqual(writes, [['fresh-session', 'danger-full-access']])
})

test('a new Bot inherits workspace-write, read-only, and review from the Main Bot', async (t) => {
  const { call, stop, rt, writes, modes, policies } = start(baseTeam())
  t.after(stop)
  for (const preset of ['workspace-write', 'read-only']) {
    assert.equal((await call('update-bot', { id: 'chief', permission: preset })).ok, true)
    writes.length = 0
    const made = (await call('create-bot', { name: `Bot ${preset}` })).value
    assert.equal(made.permission, preset)
    assert.deepEqual(writes.filter(([id]) => id === made.id), [[made.id, preset]])
  }

  assert.equal((await call('update-bot', { id: 'chief', permission: 'review' })).ok, true)
  policies.clear()
  modes.delete('chief')
  writes.length = 0
  const reviewed = (await call('create-bot', { name: 'Reviewer' })).value
  assert.equal(reviewed.permission, 'review')
  assert.equal(policies.get(reviewed.id), 'ask')
  assert.equal(modes.get(reviewed.id), 'workspace-write')
  // Review is applied through its sandbox/approval policy, not permissionPresets.set.
  assert.deepEqual(writes.filter(([id]) => id === reviewed.id), [])
  assert.equal(rt.botOf(reviewed.id).permission, 'review')
})

test('a new Bot keeps the default preset when the Main Bot has no explicit permission', async (t) => {
  const { call, stop, rt, writes } = start(baseTeam())
  t.after(stop)
  const made = (await call('create-bot', { name: 'Writer' })).value
  assert.equal(made.permission, undefined)
  assert.deepEqual(writes.filter(([id]) => id === made.id), [])
  writes.length = 0
  await rt.applyPermission(rt.botOf(made.id), 'fresh-session')
  assert.deepEqual(writes, [])
})

test('a Main Bot never inherits, and a team without a Main Bot still creates Bots on the default', async (t) => {
  const { stop, rt, writes } = start(baseTeam('danger-full-access'), { models: [] })
  t.after(stop)
  await rt.load()
  assert.equal(rt.botOf('chief').permission, 'danger-full-access')
  const second = await rt.createBot({ name: 'Second Chief', main: true })
  assert.equal(second.permission, undefined)
  assert.deepEqual(writes.filter(([id]) => id === second.id), [])

  const bare = start({ version: 1, mainBotIds: [], bots: {}, rooms: {} }, { models: [] })
  t.after(bare.stop)
  await bare.rt.load()
  const plain = await bare.rt.createBot({ name: 'Plain' })
  assert.equal(plain.permission, undefined)
  assert.deepEqual(bare.writes.filter(([id]) => id === plain.id), [])
})

test('an explicit permission on createBot is respected instead of the Main Bot preset', async (t) => {
  const { call, stop, rt, writes } = start(baseTeam('danger-full-access'), { models: [] })
  t.after(stop)
  const viaApi = (await call('create-bot', { name: 'Reader', permission: 'read-only' })).value
  assert.equal(viaApi.permission, 'read-only')
  assert.deepEqual(writes.filter(([id]) => id === viaApi.id), [[viaApi.id, 'read-only']])

  const viaRuntime = await rt.createBot({ name: 'Writer', permission: 'workspace-write' })
  assert.equal(viaRuntime.permission, 'workspace-write')
  assert.deepEqual(writes.filter(([id]) => id === viaRuntime.id), [[viaRuntime.id, 'workspace-write']])
})

test('duplicateBot, create_bot, and template creation inherit the Main Bot preset', async (t) => {
  const { call, stop, rt, writes } = start(baseTeam('danger-full-access'), { models: [] })
  t.after(stop)
  const original = await rt.createBot({ name: 'Original', permission: 'read-only' })
  assert.equal(original.permission, 'read-only')
  const copy = (await call('duplicate-bot', { id: original.id })).value
  assert.equal(copy.permission, 'danger-full-access')
  assert.deepEqual(writes.filter(([id]) => id === copy.id), [[copy.id, 'danger-full-access']])

  writes.length = 0
  const exec = { agent: { id: 'chief', session: { id: 'chief' } } }
  const out = await rt.teamTools.find(entry => entry.name === 'create_bot').execute({ name: 'ToolBot', role: 'Build', instructions: 'Build' }, exec)
  assert.match(out, /^Created ToolBot/)
  const toolBot = rt.findBot('ToolBot')
  assert.equal(toolBot.permission, 'danger-full-access')
  assert.deepEqual(writes.filter(([id]) => id === toolBot.id), [[toolBot.id, 'danger-full-access']])

  writes.length = 0
  const template = await call('create-team-template', {})
  assert.equal(template.ok, true)
  assert.ok(template.value.created.length > 0)
  for (const bot of template.value.created) {
    assert.equal(rt.botOf(bot.id).permission, 'danger-full-access', bot.name)
    assert.deepEqual(writes.filter(([id]) => id === bot.id), [[bot.id, 'danger-full-access']], bot.name)
  }
})

test('changing the Main Bot preset affects only Bots created afterwards', async (t) => {
  const { call, stop, rt } = start(baseTeam(), { models: [] })
  t.after(stop)
  const oldDefault = (await call('create-bot', { name: 'OldDefault' })).value
  const oldCustom = (await call('create-bot', { name: 'OldCustom', permission: 'read-only' })).value
  assert.equal(oldDefault.permission, undefined)
  assert.equal(oldCustom.permission, 'read-only')

  assert.equal((await call('update-bot', { id: 'chief', permission: 'danger-full-access' })).ok, true)
  assert.equal(rt.botOf(oldDefault.id).permission, undefined)
  assert.equal(rt.botOf(oldCustom.id).permission, 'read-only')
  const saved = (await call('state', {})).value
  assert.equal(saved.bots.find(bot => bot.id === oldDefault.id).permission, undefined)
  assert.equal(saved.bots.find(bot => bot.id === oldCustom.id).permission, 'read-only')

  const afterFull = (await call('create-bot', { name: 'AfterFull' })).value
  assert.equal(afterFull.permission, 'danger-full-access')
  assert.equal((await call('update-bot', { id: 'chief', permission: 'workspace-write' })).ok, true)
  const afterWrite = (await call('create-bot', { name: 'AfterWrite' })).value
  assert.equal(afterWrite.permission, 'workspace-write')
  // Earlier Bots keep the values they were created with.
  assert.equal(rt.botOf(afterFull.id).permission, 'danger-full-access')
  assert.equal(rt.botOf(oldCustom.id).permission, 'read-only')
})

test('an unavailable or invalid inherited preset warns and falls back to the default without blocking creation', async (t) => {
  // The Main Bot has a stored preset, but this host has no permissionPresets service.
  const noService = start(baseTeam('danger-full-access'), { models: [], withPresets: false })
  t.after(noService.stop)
  const plain = (await noService.call('create-bot', { name: 'NoService' })).value
  assert.equal(plain.permission, undefined)
  assert.ok(noService.warnings.some(line => line.includes('permission for NoService was not applied')))

  // The stored preset is not offered by DSH.
  const invalid = start(baseTeam('not-a-preset'), { models: [] })
  t.after(invalid.stop)
  const fallback = (await invalid.call('create-bot', { name: 'Invalid' })).value
  assert.equal(fallback.permission, undefined)
  assert.ok(invalid.warnings.some(line => line.includes('permission for Invalid was not applied')))
  assert.equal(readFileSync(join(invalid.home, 'state.json'), 'utf8').includes('"not-a-preset"'), true)

  // DSH refuses the preset write: the Bot is still created, without a permission field.
  const rejected = start(baseTeam('danger-full-access'), { models: [], setThrows: true })
  t.after(rejected.stop)
  const rescued = (await rejected.call('create-bot', { name: 'Rejected' })).value
  assert.equal(rescued.permission, undefined)
  assert.ok(rejected.warnings.some(line => line.includes('permission for Rejected was not applied')))
})
