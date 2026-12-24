// The herdr sync binds every live herdr terminal to a DS Bot of its own. These tests
// run the real host runtime (roster, store, channel, local agents) with a fake
// `hc ls` scan injected, so no herdr server or terminal is ever touched.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime } from '@deepseek-ai/dsh-llm'
import { createRuntime } from '../index.js'
import { herdrRouteOf } from '../src/host/local-agents/herdr.js'
import { herdrInstructionsOf, herdrRoleOf } from '../src/host/local-agents/herdr-sync.js'
import { herdrBotName, herdrLegacyBaseName, herdrLegacyBaseNames, herdrTerminalOf, whereParts } from '../src/shared/herdr-name.js'
import { fakeContext } from './fake-ctx.js'

const TEAM = {
  version: 1,
  mainBotIds: ['chief'],
  bots: {
    chief: { id: 'chief', sessionId: 'chief', name: 'Chief', role: 'Chief of Staff', instructions: '', createdAt: 1 },
  },
  rooms: {},
}

const terminal = (address, agent, cwd = '', where = '') => ({ address, agent, cwd, where, status: '', turn: null })

function start(t, { saved, terminals = [] } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsb-herdr-sync-'))
  if (saved !== undefined) writeFileSync(join(home, 'state.json'), JSON.stringify(saved))
  const owner = new Context()
  const llm = new LlmRuntime(owner)
  const ctx = fakeContext({ services: { llm } })
  let sessions = 0
  Object.assign(ctx, {
    workspaceRegistry: {
      get: () => undefined,
      list: () => [],
      resolveByPath: async () => undefined,
      create: async path => ({ id: 'w1', path }),
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sessions}` }),
      resolveAgent: async sessionId => ({ agent: { id: sessionId, session: { id: sessionId }, followup() {} } }),
      selectModel: async () => {},
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    if (options.path === '/api/bot') route = options
    return register(options)
  }
  let current = [...terminals]
  const scans = []
  const herdrScan = async () => {
    scans.push(current.map(entry => entry.address))
    return current
  }
  const rt = createRuntime(ctx, { home, herdrScan })
  const delivered = []
  const updates = []
  const creates = []
  const originalDeliver = rt.deliver
  rt.deliver = async (...args) => {
    delivered.push(args)
    return await originalDeliver?.(...args)
  }
  const originalUpdate = rt.updateBot
  rt.updateBot = async (...args) => {
    updates.push(args)
    return await originalUpdate(...args)
  }
  const originalCreate = rt.createBot
  rt.createBot = async (...args) => {
    creates.push(args[0])
    return await originalCreate(...args)
  }
  const call = async (endpoint, payload = {}) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', {
      method: 'POST',
      body: JSON.stringify({ endpoint, payload }),
    }))
    return response.json()
  }
  const bots = async () => (await call('state', {})).value.bots
  const byName = async name => (await bots()).find(bot => bot.name === name)
  const byId = async id => (await bots()).find(bot => bot.id === id)
  const stop = async () => {
    await ctx.dispose()
    await owner.fiber.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return {
    call,
    rt,
    bots,
    byName,
    byId,
    delivered,
    updates,
    creates,
    scans,
    setTerminals: (next) => { current = [...next] },
    home,
    stop,
  }
}

test('a first sync binds each live terminal to its own Bot without greeting the terminal', async (t) => {
  const host = start(t, {
    saved: TEAM,
    terminals: [
      terminal('pclab2/t1n', 'peri', '/work/loom', 'herdr-compose / 1'),
      terminal('t4', 'nico', '', ''),
    ],
  })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value, {
    ok: true,
    live: 2,
    created: ['herdr-compose 1 · peri', 't4 · nico'],
    updated: [],
    rebound: [],
    unchanged: 0,
    failed: [],
  })

  const botList = await host.bots()
  assert.equal(botList.length, 3)
  const peri = await host.byName('herdr-compose 1 · peri')
  assert.ok(peri, 'the peri terminal got a Bot')
  assert.equal(peri.role, 'Herdr peri agent')
  assert.equal(peri.model, `${herdrRouteOf('pclab2/t1n')}/default`)
  assert.equal('agentPreset' in peri, false)
  assert.equal('workDir' in peri, false)
  assert.equal('sectionId' in peri, false)
  assert.equal('effort' in peri, false)
  assert.deepEqual(peri.herdr, {
    agent: 'peri',
    address: 'pclab2/t1n',
    route: herdrRouteOf('pclab2/t1n'),
    cwd: '/work/loom',
    where: 'herdr-compose / 1',
  })
  assert.match(peri.instructions, /你是运行在 herdr 终端 pclab2\/t1n（herdr-compose \/ 1）里的 peri agent，通过 hc 桥接进 DS Bot。/)
  assert.match(peri.instructions, /终端工作目录：\/work\/loom。/)
  assert.match(peri.instructions, /你的能力来自 peri 终端本身。/)
  assert.equal('kickoff' in peri, false)

  const nico = await host.byName('t4 · nico')
  assert.equal(nico.model, `${herdrRouteOf('t4')}/default`)
  assert.equal(nico.herdr.cwd, '')
  assert.doesNotMatch(nico.instructions, /终端工作目录/)
  assert.match(nico.instructions, /你是运行在 herdr 终端 t4 里的 nico agent/)

  // No greeting, no update, and the only terminal access was the scan.
  await delay(50)
  assert.deepEqual(host.delivered, [])
  assert.equal(host.updates.length, 0)
  assert.deepEqual(host.scans, [['pclab2/t1n', 't4']])
})

test('herdr names prefix the where label and fall back to the terminal', () => {
  const roster = { bots: [] }
  const nameOf = (address, agent, where) => herdrBotName(roster, { name: `Herdr · ${address} · ${agent}`, address, where })

  for (const [where, expected] of [
    ['code / 2', 'code 2 · peri'],
    ['math / 1', 'math 1 · peri'],
    ['agent-network / 1', 'agent-network 1 · peri'],
    ['~ / 1', '~ 1 · peri'],
    ['peri / 2', 'peri 2 · peri'],
    ['cos-infer / cos infer', 'cos-infer cos infer · peri'],
    ['my space  /   tab one', 'my space tab one · peri'],
    ['a / b / c', 'a b / c · peri'],
  ]) {
    assert.equal(nameOf('pclab2/t4', 'peri', where), expected)
  }
  assert.equal(nameOf('t4', 'bash', 'cos-infer / cos infer'), 'cos-infer cos infer · bash')
  assert.equal(nameOf('t4', 'codex', 'peri / 2'), 'peri 2 · codex')
  assert.equal(nameOf('t4', 't4', 'code / 2'), 'code 2 · herdr')
  assert.equal(herdrBotName(roster, { name: '', address: '', where: 'code / 2' }), 'code 2 · herdr')

  for (const where of [undefined, '', '   ', 'code', 'code/2', 'code / ', ' / 2', ' / ', 'code /  ']) {
    assert.equal(nameOf('pclab2/t4y', 'peri', where), 't4y · peri', `where ${JSON.stringify(where)} falls back`)
  }

  // The where prefix is kept whole while a long harness is cut to fit the base budget.
  const longPrefix = nameOf('t4', 'peri', `${'s'.repeat(40)} / 2`)
  assert.equal(longPrefix, `${'s'.repeat(32)} · p`)
  const longHarness = nameOf('t4', 'p'.repeat(60), 'code / 2')
  assert.equal(longHarness, `code 2 · ${'p'.repeat(27)}`)
  assert.ok(longHarness.length <= 40)
  assert.equal(nameOf('t4', 'per@i`x', 'code / 2'), 'code 2 · perix')

  assert.equal(herdrBotName({ bots: [{ name: 'code 2 · peri' }] }, {
    name: 'Herdr · t4 · peri', address: 't4', where: 'code / 2',
  }), 'code 2 · peri 2')
  assert.deepEqual(whereParts('code / 2'), { space: 'code', tab: '2' })
  assert.deepEqual(whereParts('cos-infer / cos infer'), { space: 'cos-infer', tab: 'cos infer' })
  assert.deepEqual(whereParts('a / b / c'), { space: 'a', tab: 'b / c' })
  assert.equal(whereParts('code/2'), null)
  assert.equal(whereParts(' / 2'), null)
  assert.equal(whereParts(''), null)
})

test('a repeated sync is a no-op', async (t) => {
  const host = start(t, { saved: TEAM, terminals: [terminal('t4', 'peri', '/w', 'peri / 1')] })
  t.after(host.stop)

  const first = await host.call('herdr-sync', {})
  assert.equal(first.ok, true)
  assert.deepEqual(first.value.created, ['peri 1 · peri'])
  const botsBefore = await host.bots()
  assert.equal(botsBefore.length, 2)
  host.updates.length = 0

  const second = await host.call('herdr-sync', {})
  assert.deepEqual(second.value, {
    ok: true, live: 1, created: [], updated: [], rebound: [], unchanged: 1, failed: [],
  })
  assert.equal(host.updates.length, 0, 'nothing changed, so updateBot was not called')
  const botsAfter = await host.bots()
  assert.equal(botsAfter.length, 2)
  assert.deepEqual(botsAfter, botsBefore)
})

test('an existing Bot on the same route keeps its name and is not updated', async (t) => {
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      peri: {
        id: 'peri', sessionId: 'peri', name: 'Peri', role: 'Herdr peri agent',
        instructions: 'old instructions', model: `${herdrRouteOf('pclab2/t1n')}/default`, createdAt: 2,
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('pclab2/t1n', 'peri', '/w', 'peri / 1')] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value, {
    ok: true, live: 1, created: [], updated: [], rebound: [], unchanged: 1, failed: [],
  })
  assert.equal(host.updates.length, 0)
  const bots = await host.bots()
  assert.equal(bots.length, 2)
  const peri = await host.byId('peri')
  assert.equal(peri.name, 'Peri')
  assert.equal(peri.instructions, 'old instructions')
  assert.equal('herdr' in peri, false)
})

test('a unique orphan Bot with a user-given name is rebound to the new terminal route, keeping its id, name and history', async (t) => {
  const oldRoute = herdrRouteOf('t9')
  const newRoute = herdrRouteOf('t10')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      synced: {
        id: 'synced', sessionId: 'synced', name: 'My Peri', role: 'Herdr peri agent',
        instructions: 'x', model: `${oldRoute}/default`, effort: 'high', createdAt: 5,
        herdr: { agent: 'peri', address: 't9', route: oldRoute, cwd: '/w', where: 'old' },
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('t10', 'peri', '/w', 'new where')] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value, {
    ok: true, live: 1, created: [], updated: [], rebound: ['My Peri'], unchanged: 0, failed: [],
  })
  const bots = await host.bots()
  assert.equal(bots.length, 2, 'no Bot added or removed')
  const rebound = await host.byId('synced')
  assert.equal(rebound.id, 'synced')
  assert.equal(rebound.name, 'My Peri', 'a user-given name stays even though the terminal moved')
  assert.equal(rebound.model, `${newRoute}/default`)
  assert.equal('effort' in rebound, false)
  assert.deepEqual(rebound.herdr, {
    agent: 'peri', address: 't10', route: newRoute, cwd: '/w', where: 'new where',
  })
  assert.equal(host.creates.length, 0)
  assert.equal(host.delivered.length, 0)
  const [call] = host.updates
  assert.equal(call[1].changeEngine, true)
  assert.equal(call[1].effort, null)
  assert.equal(call[1].name, undefined)
})

test('an orphan rebound from an old automatic name gets the new terminal-first name', async (t) => {
  const oldRoute = herdrRouteOf('pclab2/t9')
  const newRoute = herdrRouteOf('t10')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      synced: {
        id: 'synced', sessionId: 'synced', name: 'peri · pclab2/t9', role: 'Herdr peri agent',
        instructions: 'x', model: `${oldRoute}/default`, createdAt: 5,
        herdr: { agent: 'peri', address: 'pclab2/t9', route: oldRoute, cwd: '/w', where: '' },
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('t10', 'peri', '/w', '')] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value, {
    ok: true, live: 1, created: [], updated: [], rebound: ['t10 · peri'], unchanged: 0, failed: [],
  })
  const rebound = await host.byId('synced')
  assert.equal(rebound.name, 't10 · peri')
  assert.equal(rebound.model, `${newRoute}/default`)
  assert.equal(host.updates.length, 1, 'the rename, route change, and metadata share one updateBot call')
  assert.deepEqual(host.updates[0][1], {
    model: `${newRoute}/default`,
    effort: null,
    changeEngine: true,
    herdr: { agent: 'peri', address: 't10', route: newRoute, cwd: '/w', where: '' },
    name: 't10 · peri',
  })
  assert.equal(host.creates.length, 0)
})

test('an ambiguous orphan match creates a new Bot and keeps the orphans', async (t) => {
  const oldA = herdrRouteOf('t8')
  const oldB = herdrRouteOf('t9')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      a: {
        id: 'a', sessionId: 'a', name: 'peri · t8', role: 'Herdr peri agent', instructions: '', model: `${oldA}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 't8', route: oldA, cwd: '/w', where: '' },
      },
      b: {
        id: 'b', sessionId: 'b', name: 'peri · t9', role: 'Herdr peri agent', instructions: '', model: `${oldB}/default`, createdAt: 3,
        herdr: { agent: 'peri', address: 't9', route: oldB, cwd: '/w', where: '' },
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('t10', 'peri', '/w', '')] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.equal(result.ok, true)
  assert.deepEqual(result.value.rebound, [])
  assert.deepEqual(result.value.created, ['t10 · peri'])
  // The two offline orphans keep their models and migrate their old automatic names.
  assert.deepEqual(result.value.updated, ['t8 · peri', 't9 · peri'])
  assert.equal(host.updates.length, 2)
  const bots = await host.bots()
  assert.deepEqual(bots.map(bot => bot.name).sort(), ['Chief', 't10 · peri', 't8 · peri', 't9 · peri'])
  assert.equal((await host.byId('a')).model, `${oldA}/default`)
  assert.equal((await host.byId('b')).model, `${oldB}/default`)
})

test('Bots whose terminal is gone stay in the team', async (t) => {
  const oldRoute = herdrRouteOf('gone')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      synced: {
        id: 'synced', sessionId: 'synced', name: 'peri · gone', role: 'Herdr peri agent', instructions: '', model: `${oldRoute}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 'gone', route: oldRoute, cwd: '/w', where: '' },
      },
      custom: { id: 'custom', sessionId: 'custom', name: 'Writer', role: 'Copy', instructions: '', createdAt: 3 },
    },
  }
  const host = start(t, { saved, terminals: [] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value, {
    ok: true, live: 0, created: [], updated: ['gone · peri'], rebound: [], unchanged: 0, failed: [],
  })
  const bots = await host.bots()
  assert.equal(bots.length, 3)
  assert.equal((await host.byId('synced')).name, 'gone · peri')
  assert.equal((await host.byId('custom')).name, 'Writer')
  assert.equal(host.updates.length, 1)
  assert.deepEqual(host.updates[0][1], { name: 'gone · peri' })
  assert.equal(host.creates.length, 0)
})

test('one terminal failing does not stop the others', async (t) => {
  const host = start(t, {
    saved: TEAM,
    terminals: [terminal('t4', 'zzz', '/w', ''), terminal('t5', 'peri', '/w', '')],
  })
  t.after(host.stop)
  const original = host.rt.createBot
  host.rt.createBot = async (options, ...rest) => {
    if (options.name.includes('zzz')) throw new Error('disk full')
    return await original(options, ...rest)
  }

  const result = await host.call('herdr-sync', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.live, 2)
  assert.deepEqual(result.value.created, ['t5 · peri'])
  assert.deepEqual(result.value.failed, [{ address: 't4', error: 'disk full' }])
})

test('a read-only window refuses herdr-sync, which is a write endpoint', async (t) => {
  const host = start(t, { saved: TEAM, terminals: [terminal('t4', 'peri', '/w', '')] })
  t.after(host.stop)

  const routes = new Map(host.rt.channelRoutes().map(entry => [entry.endpoint, entry]))
  assert.deepEqual(routes.get('herdr-sync'), {
    endpoint: 'herdr-sync', domain: 'herdr', kind: 'registered', readOnly: false,
  })

  for (let i = 0; host.scans.length === 0 && i < 100; i += 1) await delay(10)
  const scansBefore = host.scans.length
  host.rt.readOnly = () => 'The team is open elsewhere'
  const refused = await host.call('herdr-sync', {})
  assert.equal(refused.ok, false)
  assert.equal(refused.error.code, 'bot/read-only')
  assert.equal(host.creates.length, 0)
  assert.equal(host.scans.length, scansBefore, 'a refused sync never scans')

  // The local endpoint refuses on its own too.
  await assert.rejects(
    () => host.rt.localAgentsEndpoint('herdr-sync', {}),
    error => error.code === 'bot/read-only',
  )
})

test('an existing Bot still carrying its old automatic name is renamed to the terminal-first name', async (t) => {
  const route = herdrRouteOf('pclab2/t1n')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      synced: {
        id: 'synced', sessionId: 'synced', name: 'peri · pclab2/t1n', role: 'Herdr peri agent', instructions: 'x',
        model: `${route}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 'pclab2/t1n', route, cwd: '/w', where: 'old place' },
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('pclab2/t1n', 'peri', '/w', 'new place')] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value, {
    ok: true, live: 1, created: [], updated: ['t1n · peri'], rebound: [], unchanged: 0, failed: [],
  })
  assert.equal(host.updates.length, 1, 'the rename and the metadata update share one updateBot call')
  assert.deepEqual(host.updates[0][1], {
    name: 't1n · peri',
    herdr: { agent: 'peri', address: 'pclab2/t1n', route, cwd: '/w', where: 'new place' },
  })
  const bot = await host.byId('synced')
  assert.equal(bot.name, 't1n · peri')
  assert.equal(bot.role, 'Herdr peri agent')
  assert.equal(bot.instructions, 'x')
  assert.equal(host.delivered.length, 0)

  host.updates.length = 0
  const again = await host.call('herdr-sync', {})
  assert.deepEqual(again.value, {
    ok: true, live: 1, created: [], updated: [], rebound: [], unchanged: 1, failed: [],
  })
  assert.equal(host.updates.length, 0)
  assert.equal((await host.byId('synced')).name, 't1n · peri')
})

test('an old automatic name with a dedupe suffix is migrated without colliding', async (t) => {
  const route = herdrRouteOf('pclab2/t1n')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      taken: { id: 'taken', sessionId: 'taken', name: 't1n · peri', role: 'Other', instructions: '', createdAt: 2 },
      suffixed: {
        id: 'suffixed', sessionId: 'suffixed', name: 'peri · pclab2/t1n 2', role: 'Herdr peri agent', instructions: '',
        model: `${route}/default`, createdAt: 3,
        herdr: { agent: 'peri', address: 'pclab2/t1n', route, cwd: '/w', where: '' },
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('pclab2/t1n', 'peri', '/w', '')] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  // 't1n · peri' is taken by another Bot, so the migrated name keeps the next suffix.
  assert.deepEqual(result.value.updated, ['t1n · peri 2'])
  const suffixed = await host.byId('suffixed')
  assert.equal(suffixed.name, 't1n · peri 2')

  // With the base free again, an old terminal-only suffixed name drops its suffix.
  const second = start(t, {
    saved: {
      ...TEAM,
      bots: {
        ...TEAM.bots,
        suffixed: {
          id: 'suffixed', sessionId: 'suffixed', name: 'peri · t1n 2', role: 'Herdr peri agent', instructions: '',
          model: `${route}/default`, createdAt: 3,
          herdr: { agent: 'peri', address: 'pclab2/t1n', route, cwd: '/w', where: '' },
        },
      },
    },
    terminals: [terminal('pclab2/t1n', 'peri', '/w', '')],
  })
  t.after(second.stop)
  const migrated = await second.call('herdr-sync', {})
  assert.deepEqual(migrated.value.updated, ['t1n · peri'])
  assert.equal((await second.byId('suffixed')).name, 't1n · peri')
})

test('a user-renamed herdr Bot is never renamed back by the sync', async (t) => {
  const route = herdrRouteOf('pclab2/t1n')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      renamed: {
        id: 'renamed', sessionId: 'renamed', name: 'My Peri', role: 'Herdr peri agent', instructions: '',
        model: `${route}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 'pclab2/t1n', route, cwd: '/w', where: 'old place' },
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('pclab2/t1n', 'peri', '/w', 'code / 2')] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  // The metadata still follows the terminal; the name does not.
  assert.deepEqual(result.value.updated, ['My Peri'])
  assert.equal(host.updates.length, 1)
  assert.equal(host.updates[0][1].name, undefined)
  assert.equal(host.updates[0][1].herdr.where, 'code / 2')
  assert.equal((await host.byId('renamed')).name, 'My Peri')
})

test('two machines with the same terminal name get deduped Bot names', async (t) => {
  const host = start(t, {
    saved: TEAM,
    terminals: [terminal('pclab2/t1d', 'peri', '/p', ''), terminal('kk/t1d', 'peri', '/k', '')],
  })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value.created, ['t1d · peri', 't1d · peri 2'])
  const bots = await host.bots()
  assert.deepEqual(bots.map(bot => bot.name).sort(), ['Chief', 't1d · peri', 't1d · peri 2'])
  const first = bots.find(bot => bot.name === 't1d · peri')
  const second = bots.find(bot => bot.name === 't1d · peri 2')
  assert.equal(first.herdr.address, 'kk/t1d')
  assert.equal(second.herdr.address, 'pclab2/t1d')

  const again = await host.call('herdr-sync', {})
  assert.deepEqual(again.value, {
    ok: true, live: 2, created: [], updated: [], rebound: [], unchanged: 2, failed: [],
  })
})

test('same-route metadata changes update only bot.herdr, and the store keeps it across reloads', async (t) => {
  const route = herdrRouteOf('t4')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      synced: {
        id: 'synced', sessionId: 'synced', name: 't4 · peri', role: 'Herdr peri agent', instructions: 'x',
        model: `${route}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 't4', route, cwd: '/w', where: 'old place' },
      },
      broken: {
        id: 'broken', sessionId: 'broken', name: 'Broken', role: '', instructions: '', createdAt: 3,
        herdr: { agent: '', route: 7 },
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('t4', 'peri', '/w', 'new place')] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value, {
    ok: true, live: 1, created: [], updated: ['t4 · peri'], rebound: [], unchanged: 0, failed: [],
  })
  assert.equal(host.updates.length, 1)
  assert.equal(host.updates[0][1].model, undefined, 'the model is not touched when only metadata changed')
  assert.equal(host.updates[0][1].name, undefined, 'a new terminal-first name is left alone')
  const synced = await host.byId('synced')
  assert.equal(synced.herdr.where, 'new place')
  assert.equal(synced.instructions, 'x')
  assert.equal((await host.byId('broken')).herdr, undefined, 'corrupt metadata is dropped on load')

  const persisted = JSON.parse(readFileSync(join(host.home, 'state.json'), 'utf8'))
  assert.equal(persisted.bots.synced.herdr.where, 'new place')
  assert.equal(persisted.bots.broken.herdr, undefined)

  host.updates.length = 0
  const again = await host.call('herdr-sync', {})
  assert.equal(again.value.unchanged, 1)
  assert.equal(host.updates.length, 0)
})

test('the herdr Bot template keeps its fields and the role fits the limit', () => {
  assert.equal(herdrRoleOf('peri'), 'Herdr peri agent')
  assert.ok(herdrRoleOf('a-very-long-agent-name-for-herdr').length <= 24)
  assert.equal(
    herdrInstructionsOf({ address: 't4', where: 'peri / 1', agent: 'peri', cwd: '' }),
    '你是运行在 herdr 终端 t4（peri / 1）里的 peri agent，通过 hc 桥接进 DS Bot。你的聊天消息会被粘贴到这个终端，回复来自终端屏幕。\n\n回答保持简短直接，先给结论再说细节；涉及命令或文件时给出路径。不要假装自己拥有 DS Bot 工具或文件权限，你的能力来自 peri 终端本身。',
  )
  assert.equal(
    herdrInstructionsOf({ address: 't4', agent: 'peri', cwd: '' }),
    '你是运行在 herdr 终端 t4 里的 peri agent，通过 hc 桥接进 DS Bot。你的聊天消息会被粘贴到这个终端，回复来自终端屏幕。\n\n回答保持简短直接，先给结论再说细节；涉及命令或文件时给出路径。不要假装自己拥有 DS Bot 工具或文件权限，你的能力来自 peri 终端本身。',
  )
  assert.match(herdrInstructionsOf({ address: 't4', agent: 'peri', cwd: '/w' }), /终端工作目录：\/w。/)
})

test('both old automatic name shapes are migrated, including the old herdr fallback', async (t) => {
  const routeA = herdrRouteOf('pclab2/t2a')
  const routeB = herdrRouteOf('pclab2/t2b')
  const routeT4 = herdrRouteOf('t4')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      full: {
        id: 'full', sessionId: 'full', name: 'peri · pclab2/t2a', role: 'Herdr peri agent', instructions: '',
        model: `${routeA}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 'pclab2/t2a', route: routeA, cwd: '/w', where: '' },
      },
      terminalOnly: {
        id: 'terminalOnly', sessionId: 'terminalOnly', name: 'peri · t2b', role: 'Herdr peri agent', instructions: '',
        model: `${routeB}/default`, createdAt: 3,
        herdr: { agent: 'peri', address: 'pclab2/t2b', route: routeB, cwd: '/w', where: '' },
      },
      fallback: {
        id: 'fallback', sessionId: 'fallback', name: 'herdr · t4', role: 'Herdr t4 agent', instructions: '',
        model: `${routeT4}/default`, createdAt: 4,
        herdr: { agent: 't4', address: 't4', route: routeT4, cwd: '/w', where: '' },
      },
    },
  }
  const host = start(t, {
    saved,
    terminals: [
      terminal('pclab2/t2a', 'peri', '/w', ''),
      terminal('pclab2/t2b', 'peri', '/w', ''),
      terminal('t4', 't4', '/w', ''),
    ],
  })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value.updated, ['t2a · peri', 't2b · peri', 't4 · herdr'])
  assert.equal(host.updates.length, 3)
  assert.equal((await host.byId('full')).name, 't2a · peri')
  assert.equal((await host.byId('terminalOnly')).name, 't2b · peri')
  assert.equal((await host.byId('fallback')).name, 't4 · herdr')

  host.updates.length = 0
  const again = await host.call('herdr-sync', {})
  assert.deepEqual(again.value, {
    ok: true, live: 3, created: [], updated: [], rebound: [], unchanged: 3, failed: [],
  })
  assert.equal(host.updates.length, 0)
})

test('a legacy-looking name without herdr metadata is left alone', async (t) => {
  const route = herdrRouteOf('pclab2/t1n')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      manual: {
        id: 'manual', sessionId: 'manual', name: 'peri · pclab2/t1n', role: 'Herdr peri agent', instructions: '',
        model: `${route}/default`, createdAt: 2,
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('pclab2/t1n', 'peri', '/w', 'code / 2')] })
  t.after(host.stop)
  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value, {
    ok: true, live: 1, created: [], updated: [], rebound: [], unchanged: 1, failed: [],
  })
  assert.equal(host.updates.length, 0)
  assert.equal((await host.byId('manual')).name, 'peri · pclab2/t1n')
})

test('offline old automatic names migrate in a stable order with dedupe', async (t) => {
  const routeA = herdrRouteOf('kk/t1d')
  const routeB = herdrRouteOf('pclab2/t1d')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      a: {
        id: 'a', sessionId: 'a', name: 'peri · pclab2/t1d', role: 'Herdr peri agent', instructions: '',
        model: `${routeB}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 'pclab2/t1d', route: routeB, cwd: '/w', where: '' },
      },
      b: {
        id: 'b', sessionId: 'b', name: 'peri · kk/t1d', role: 'Herdr peri agent', instructions: '',
        model: `${routeA}/default`, createdAt: 3,
        herdr: { agent: 'peri', address: 'kk/t1d', route: routeA, cwd: '/w', where: '' },
      },
    },
  }
  const host = start(t, { saved, terminals: [] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value, {
    ok: true, live: 0, created: [], updated: ['t1d · peri', 't1d · peri 2'], rebound: [], unchanged: 0, failed: [],
  })
  assert.equal(host.updates.length, 2)
  assert.deepEqual(host.updates.map(call => call[1]), [{ name: 't1d · peri' }, { name: 't1d · peri 2' }])
  // Sorted by address: kk/t1d takes the base name first, then pclab2/t1d gets the suffix.
  assert.equal((await host.byId('b')).name, 't1d · peri')
  assert.equal((await host.byId('a')).name, 't1d · peri 2')
  assert.equal((await host.byId('a')).model, `${routeB}/default`)

  host.updates.length = 0
  const again = await host.call('herdr-sync', {})
  assert.deepEqual(again.value, {
    ok: true, live: 0, created: [], updated: [], rebound: [], unchanged: 0, failed: [],
  })
  assert.equal(host.updates.length, 0)
})

test('offline user-renamed or metadata-less Bots are not migrated', async (t) => {
  const routeA = herdrRouteOf('pclab2/t1n')
  const routeB = herdrRouteOf('pclab2/t9')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      renamed: {
        id: 'renamed', sessionId: 'renamed', name: 'Peri', role: 'Herdr peri agent', instructions: '',
        model: `${routeA}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 'pclab2/t1n', route: routeA, cwd: '/w', where: 'code / 2' },
      },
      manual: {
        id: 'manual', sessionId: 'manual', name: 'peri · pclab2/t9', role: 'Herdr peri agent', instructions: '',
        model: `${routeB}/default`, createdAt: 3,
      },
    },
  }
  const host = start(t, { saved, terminals: [] })
  t.after(host.stop)
  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value, {
    ok: true, live: 0, created: [], updated: [], rebound: [], unchanged: 0, failed: [],
  })
  assert.equal(host.updates.length, 0)
  assert.equal((await host.byId('renamed')).name, 'Peri')
  assert.equal((await host.byId('manual')).name, 'peri · pclab2/t9')
})

test('where-based names dedupe across machines and stay stable on repeated sync', async (t) => {
  const host = start(t, {
    saved: TEAM,
    terminals: [terminal('pclab2/t1d', 'peri', '/p', 'code / 2'), terminal('kk/t1d', 'peri', '/k', 'code / 2')],
  })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value.created, ['code 2 · peri', 'code 2 · peri 2'])
  const bots = await host.bots()
  assert.equal(bots.find(bot => bot.name === 'code 2 · peri').herdr.address, 'kk/t1d')
  assert.equal(bots.find(bot => bot.name === 'code 2 · peri 2').herdr.address, 'pclab2/t1d')

  const again = await host.call('herdr-sync', {})
  assert.deepEqual(again.value, {
    ok: true, live: 2, created: [], updated: [], rebound: [], unchanged: 2, failed: [],
  })
  assert.equal(host.updates.length, 0)
})

test('previous-generation terminal-first names migrate to where-based names', async (t) => {
  const routeA = herdrRouteOf('t4y')
  const routeB = herdrRouteOf('pclab2/t2c')
  const routeC = herdrRouteOf('kk/t2d')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      previous: {
        id: 'previous', sessionId: 'previous', name: 't4y · peri', role: 'Herdr peri agent', instructions: '',
        model: `${routeA}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 't4y', route: routeA, cwd: '/w', where: 'code / 2' },
      },
      older: {
        id: 'older', sessionId: 'older', name: 'peri · pclab2/t2c', role: 'Herdr peri agent', instructions: '',
        model: `${routeB}/default`, createdAt: 3,
        herdr: { agent: 'peri', address: 'pclab2/t2c', route: routeB, cwd: '/w', where: 'math / 1' },
      },
      oldest: {
        id: 'oldest', sessionId: 'oldest', name: 'peri · kk/t2d', role: 'Herdr peri agent', instructions: '',
        model: `${routeC}/default`, createdAt: 4,
        herdr: { agent: 'peri', address: 'kk/t2d', route: routeC, cwd: '/w', where: 'agent-network / 1' },
      },
    },
  }
  const host = start(t, {
    saved,
    terminals: [
      terminal('t4y', 'peri', '/w', 'code / 2'),
      terminal('pclab2/t2c', 'peri', '/w', 'math / 1'),
      terminal('kk/t2d', 'peri', '/w', 'agent-network / 1'),
    ],
  })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value.updated, ['agent-network 1 · peri', 'math 1 · peri', 'code 2 · peri'])
  assert.equal((await host.byId('previous')).name, 'code 2 · peri')
  assert.equal((await host.byId('older')).name, 'math 1 · peri')
  assert.equal((await host.byId('oldest')).name, 'agent-network 1 · peri')
  assert.equal(host.updates.length, 3)
  assert.deepEqual(host.updates.map(call => call[1]), [
    { name: 'agent-network 1 · peri' },
    { name: 'math 1 · peri' },
    { name: 'code 2 · peri' },
  ])

  host.updates.length = 0
  const again = await host.call('herdr-sync', {})
  assert.deepEqual(again.value, {
    ok: true, live: 3, created: [], updated: [], rebound: [], unchanged: 3, failed: [],
  })
  assert.equal(host.updates.length, 0)
})

test('a current where-based name is never migrated again', async (t) => {
  const route = herdrRouteOf('t4y')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      current: {
        id: 'current', sessionId: 'current', name: 'code 2 · peri', role: 'Herdr peri agent', instructions: '',
        model: `${route}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 't4y', route, cwd: '/w', where: 'code / 2' },
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('t4y', 'peri', '/w', 'code / 2')] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value, {
    ok: true, live: 1, created: [], updated: [], rebound: [], unchanged: 1, failed: [],
  })
  assert.equal(host.updates.length, 0)
  assert.equal((await host.byId('current')).name, 'code 2 · peri')
})

test('a previous-generation name with a dedupe suffix migrates to the where-based name', async (t) => {
  const route = herdrRouteOf('t4y')
  const host = start(t, {
    saved: {
      ...TEAM,
      bots: {
        ...TEAM.bots,
        taken: { id: 'taken', sessionId: 'taken', name: 'code 2 · peri', role: 'Other', instructions: '', createdAt: 2 },
        suffixed: {
          id: 'suffixed', sessionId: 'suffixed', name: 't4y · peri 2', role: 'Herdr peri agent', instructions: '',
          model: `${route}/default`, createdAt: 3,
          herdr: { agent: 'peri', address: 't4y', route, cwd: '/w', where: 'code / 2' },
        },
      },
    },
    terminals: [terminal('t4y', 'peri', '/w', 'code / 2')],
  })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value.updated, ['code 2 · peri 2'])
  assert.equal((await host.byId('suffixed')).name, 'code 2 · peri 2')

  const second = start(t, {
    saved: {
      ...TEAM,
      bots: {
        ...TEAM.bots,
        suffixed: {
          id: 'suffixed', sessionId: 'suffixed', name: 't4y · peri 2', role: 'Herdr peri agent', instructions: '',
          model: `${route}/default`, createdAt: 3,
          herdr: { agent: 'peri', address: 't4y', route, cwd: '/w', where: 'code / 2' },
        },
      },
    },
    terminals: [terminal('t4y', 'peri', '/w', 'code / 2')],
  })
  t.after(second.stop)
  const migrated = await second.call('herdr-sync', {})
  assert.deepEqual(migrated.value.updated, ['code 2 · peri'])
  assert.equal((await second.byId('suffixed')).name, 'code 2 · peri')
})

test('a previous-generation orphan rebounds to a name built from the new terminal where', async (t) => {
  const oldRoute = herdrRouteOf('t4y')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      synced: {
        id: 'synced', sessionId: 'synced', name: 't4y · peri', role: 'Herdr peri agent', instructions: '',
        model: `${oldRoute}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 't4y', route: oldRoute, cwd: '/w', where: 'code / 2' },
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('t10', 'peri', '/w', 'math / 1')] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value.rebound, ['math 1 · peri'])
  assert.equal(host.updates.length, 1)
  assert.equal(host.updates[0][1].name, 'math 1 · peri')
  assert.equal(host.updates[0][1].herdr.where, 'math / 1')
  assert.equal((await host.byId('synced')).name, 'math 1 · peri')
})

test('offline previous-generation names migrate using their stored where label', async (t) => {
  const routeA = herdrRouteOf('kk/t1d')
  const routeB = herdrRouteOf('pclab2/t1d')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      a: {
        id: 'a', sessionId: 'a', name: 't1d · peri', role: 'Herdr peri agent', instructions: '',
        model: `${routeA}/default`, createdAt: 2,
        herdr: { agent: 'peri', address: 'kk/t1d', route: routeA, cwd: '/w', where: 'code / 2' },
      },
      b: {
        id: 'b', sessionId: 'b', name: 't1d · peri 2', role: 'Herdr peri agent', instructions: '',
        model: `${routeB}/default`, createdAt: 3,
        herdr: { agent: 'peri', address: 'pclab2/t1d', route: routeB, cwd: '/w', where: 'code / 2' },
      },
    },
  }
  const host = start(t, { saved, terminals: [] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value.updated, ['code 2 · peri', 'code 2 · peri 2'])
  assert.equal((await host.byId('a')).name, 'code 2 · peri')
  assert.equal((await host.byId('b')).name, 'code 2 · peri 2')

  host.updates.length = 0
  const again = await host.call('herdr-sync', {})
  assert.equal(again.value.updated.length, 0)
  assert.equal(host.updates.length, 0)
})

test('herdr name helpers split the terminal segment and reproduce all three old base shapes', () => {
  assert.equal(herdrTerminalOf('pclab2/t2d'), 't2d')
  assert.equal(herdrTerminalOf('t4'), 't4')
  assert.equal(herdrTerminalOf(''), '')
  assert.equal(herdrTerminalOf('a/b/c'), 'c')
  assert.deepEqual(
    herdrLegacyBaseNames({ name: 'Herdr · pclab2/t1n · peri', address: 'pclab2/t1n' }),
    ['peri · pclab2/t1n', 'peri · t1n', 't1n · peri'],
  )
  assert.deepEqual(herdrLegacyBaseNames({ name: 'Herdr · t4 · nico', address: 't4' }), ['nico · t4', 't4 · nico'])
  assert.equal(herdrLegacyBaseName({ name: 'Herdr · pclab2/t1n · peri', address: 'pclab2/t1n' }), 'peri · pclab2/t1n')
  assert.equal(herdrLegacyBaseName({ name: 'Herdr · t4 · nico', address: 't4' }), 'nico · t4')
  assert.deepEqual(herdrLegacyBaseNames({ name: 'Herdr · t4', address: 't4' }), ['herdr · t4', 't4 · herdr'])
  assert.ok(herdrLegacyBaseName({ name: `Herdr · pclab2/t1n · ${'p'.repeat(60)}`, address: 'pclab2/t1n' }).length <= 36)
  assert.deepEqual(herdrLegacyBaseNames({ name: 'Herdr · everyone' }), ['herdr'])

  // A new where-based name is not one of the legacy shapes and never migrates again.
  const whereAgent = { name: 'Herdr · t4y · peri', address: 't4y', where: 'code / 2' }
  const legacy = herdrLegacyBaseNames(whereAgent)
  assert.deepEqual(legacy, ['peri · t4y', 't4y · peri'])
  assert.equal(legacy.includes(herdrBotName({ bots: [] }, whereAgent)), false)
})
