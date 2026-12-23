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
    created: ['peri · pclab2/t1n', 'nico · t4'],
    updated: [],
    rebound: [],
    unchanged: 0,
    failed: [],
  })

  const botList = await host.bots()
  assert.equal(botList.length, 3)
  const peri = host.byName ? await host.byName('peri · pclab2/t1n') : botList.find(bot => bot.name === 'peri · pclab2/t1n')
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

  const nico = await host.byName('nico · t4')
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

test('a repeated sync is a no-op', async (t) => {
  const host = start(t, { saved: TEAM, terminals: [terminal('t4', 'peri', '/w', 'peri / 1')] })
  t.after(host.stop)

  const first = await host.call('herdr-sync', {})
  assert.equal(first.ok, true)
  assert.deepEqual(first.value.created, ['peri · t4'])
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

test('a unique orphan Bot is rebound to the new terminal route, keeping its id, name and history', async (t) => {
  const oldRoute = herdrRouteOf('t9')
  const newRoute = herdrRouteOf('t10')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      synced: {
        id: 'synced', sessionId: 'synced', name: 'peri · t9', role: 'Herdr peri agent',
        instructions: 'x', model: `${oldRoute}/default`, effort: 'high', createdAt: 5,
        herdr: { agent: 'peri', address: 't9', route: oldRoute, cwd: '/w', where: 'old' },
      },
    },
  }
  const host = start(t, { saved, terminals: [terminal('t10', 'peri', '/w', 'new where')] })
  t.after(host.stop)

  const result = await host.call('herdr-sync', {})
  assert.deepEqual(result.value, {
    ok: true, live: 1, created: [], updated: [], rebound: ['peri · t9'], unchanged: 0, failed: [],
  })
  const bots = await host.bots()
  assert.equal(bots.length, 2, 'no Bot added or removed')
  const rebound = await host.byId('synced')
  assert.equal(rebound.id, 'synced')
  assert.equal(rebound.name, 'peri · t9', 'the name stays even though the terminal moved')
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
  assert.deepEqual(result.value.created, ['peri · t10'])
  assert.equal(host.updates.length, 0)
  const bots = await host.bots()
  assert.deepEqual(bots.map(bot => bot.name).sort(), ['Chief', 'peri · t10', 'peri · t8', 'peri · t9'])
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
    ok: true, live: 0, created: [], updated: [], rebound: [], unchanged: 0, failed: [],
  })
  const bots = await host.bots()
  assert.equal(bots.length, 3)
  assert.equal((await host.byId('synced')).name, 'peri · gone')
  assert.equal((await host.byId('custom')).name, 'Writer')
  assert.equal(host.updates.length, 0)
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
    if (options.name.startsWith('zzz')) throw new Error('disk full')
    return await original(options, ...rest)
  }

  const result = await host.call('herdr-sync', {})
  assert.equal(result.ok, true)
  assert.equal(result.value.live, 2)
  assert.deepEqual(result.value.created, ['peri · t5'])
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

test('same-route metadata changes update only bot.herdr, and the store keeps it across reloads', async (t) => {
  const route = herdrRouteOf('t4')
  const saved = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      synced: {
        id: 'synced', sessionId: 'synced', name: 'peri · t4', role: 'Herdr peri agent', instructions: 'x',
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
    ok: true, live: 1, created: [], updated: ['peri · t4'], rebound: [], unchanged: 0, failed: [],
  })
  assert.equal(host.updates.length, 1)
  assert.equal(host.updates[0][1].model, undefined, 'the model is not touched when only metadata changed')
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
