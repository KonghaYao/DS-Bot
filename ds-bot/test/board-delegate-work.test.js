// delegate_work in a Bot chat creates and binds a claimed Board task through the
// bundled Board plugin's dsBotBoard service, then syncs the task when the work settles.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { format } from 'node:util'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { apply as applyBoard } from '../src/board/index.js'
import { deriveBoardTaskTitle } from '../src/host/board-work.js'
import { fakeContext } from './fake-ctx.js'

class MemoryTable {
  constructor() {
    this.records = new Map()
  }
  get(key) {
    return this.records.get(key)
  }
  entries() {
    return this.records.entries()
  }
  async put(key, value) {
    this.records.set(key, value)
  }
}

const TEAM = {
  version: 1,
  mainBotIds: ['a'],
  bots: {
    a: { id: 'a', name: 'Chief', role: 'Boss', sessionId: 'a', createdAt: 1 },
    b: { id: 'b', name: 'Writer', role: 'Write', sessionId: 'b', createdAt: 2 },
    c: { id: 'c', name: 'Tester', role: 'Test', sessionId: 'c', createdAt: 3 },
  },
  rooms: {},
  agents: {},
  exchanges: [],
  exchangeTurns: {},
  works: {},
  questions: {},
  prefs: {},
  revision: 0,
}

async function startBoard() {
  const tables = Object.fromEntries(
    ['messages', 'events', 'mirror', 'attachments', 'inbox', 'follows', 'schedules', 'watchers', 'schemas', 'grants', 'members', 'meta']
      .map(name => [name, new MemoryTable()]),
  )
  const ctx = fakeContext()
  const provided = new Map()
  ctx.provide = (name, service) => provided.set(name, service)
  Object.assign(ctx, {
    storageDomain: {
      async open() {
        return { table: name => tables[name], close() {} }
      },
    },
    sessionController: {
      async list() { return { items: [] } },
      async events() { return { records: [] } },
    },
  })
  Object.defineProperty(ctx, 'subagents', {
    configurable: true,
    value: { namesOf() { return { self: 'dsh' } } },
  })
  await applyBoard(ctx, { autoDispatch: false })
  const tools = ctx.registeredTools
  const read = async (args) => JSON.parse(await tools.get('board_read').execute(args, {}))
  return { ctx, service: provided.get('dsBotBoard'), tools, read }
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await delay(10)
  }
  assert.ok(await predicate(), 'condition did not settle')
}

async function startHost({ home, boardService, seed = true, cwd = '/Users/me/project' } = {}) {
  const dir = home ?? mkdtempSync(join(tmpdir(), 'dsb-board-work-'))
  if (seed) writeFileSync(join(dir, 'state.json'), JSON.stringify(TEAM))
  const ctx = fakeContext({ services: boardService === undefined ? {} : { dsBoard: boardService } })
  const agents = new Map()
  const agentOf = (sessionId) => {
    if (!agents.has(sessionId)) {
      const calls = []
      agents.set(sessionId, {
        session: { id: sessionId, header: { cwd: sessionId === 'a' ? cwd : undefined }, requestHeader: () => undefined },
        id: sessionId,
        calls,
        status: 'idle',
        followup(message) { calls.push(['followup', message]) },
        steer(message) { calls.push(['steer', message]) },
        inject(message) { calls.push(['inject', message]) },
        cancel(cause) { calls.push(['cancel', cause]) },
        async whenIdle() {},
        async runMaintenance(fn) { return fn(AbortSignal.timeout(60_000)) },
        inbox: {
          nextStep: [],
          nextTurn: [],
          remove(id) {
            for (const list of [this.nextStep, this.nextTurn]) {
              const at = list.findIndex(message => message.id === id)
              if (at !== -1) return list.splice(at, 1).length === 1
            }
            return false
          },
        },
      })
    }
    return agents.get(sessionId)
  }
  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    workspaceRegistry: {
      get: () => undefined,
      resolveByPath: async () => undefined,
      create: async path => ({ id: 'w1', path }),
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: 's1' }),
      resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }),
      selectModel: async () => {},
      page: async () => ({ records: [], hasMore: false }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {}, messageProjections: [], get: id => agentOf(id).session },
  })
  const rt = createRuntime(ctx, { home: dir })
  const warnings = []
  const originalWarn = rt.warn
  rt.warn = (...args) => {
    warnings.push(format(...args))
    originalWarn?.(...args)
  }
  const tool = (name, args, sessionId) => rt.teamTools.find(definition => definition.name === name).execute(args, { agent: agentOf(sessionId) })
  const stop = async ({ keepHome = false } = {}) => {
    await ctx.dispose()
    if (!keepHome) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
  await tool('list_bots', {}, 'a')
  return { ctx, rt, agents, agentOf, tool, warnings, home: dir, stop }
}

async function seedBoardSession(board, { sessionId, cwd, text }) {
  const listeners = board.ctx.listeners.get('session/event') ?? []
  assert.ok(listeners.length > 0, 'Board listens to session/event')
  for (const listener of listeners) {
    await listener(
      { id: sessionId, header: { id: sessionId, cwd } },
      {
        type: 'user/message',
        seq: 1,
        time: Date.now(),
        data: { content: [{ type: 'text', text }], source: { kind: 'user' } },
      },
    )
  }
  await waitFor(async () => {
    const threads = (await board.read({ view: 'threads' })).threads
    return threads.some(row => row.message?.labels?.kind === 'dsh-session' && row.message.text === text)
  })
}

test('deriveBoardTaskTitle uses an explicit title or the first non-empty goal line, capped at 120', () => {
  assert.equal(deriveBoardTaskTitle('  Custom   heading  ', 'goal line'), 'Custom heading')
  assert.equal(deriveBoardTaskTitle(undefined, '\n  \n  First   line  \nSecond line'), 'First line')
  assert.equal(deriveBoardTaskTitle('', '\n\n' + 'x'.repeat(160) + '\nmore'), 'x'.repeat(120))
  assert.equal(deriveBoardTaskTitle(undefined, 'single line'), 'single line')
})

test('delegate_work creates a claimed Board task with labels, assignee, channel and receipt', async (t) => {
  const board = await startBoard()
  const host = await startHost({ boardService: board.service, cwd: '/Users/me/project' })
  t.after(async () => {
    await host.stop()
    await board.ctx.dispose()
  })

  const definition = host.rt.teamTools.find(item => item.name === 'delegate_work')
  assert.equal(definition.parameters.properties.title.type, 'string')
  assert.equal(definition.parameters.properties.board_task.type, 'string')
  assert.match(definition.description, /Board task/)

  const goal = '\n  First line of the goal\nSecond line detail'
  const receipt = await host.tool('delegate_work', { to: 'Writer', goal }, 'a')
  assert.match(receipt, /^Delegated work #W1 to Writer\./)
  const created = receipt.match(/Board task #(\d+)/)
  assert.ok(created, `receipt names the Board task: ${receipt}`)
  const taskId = created[1]

  const me = await board.read({ view: 'me' })
  const tasks = (await board.read({ view: 'tasks', state: 'all' })).tasks
  assert.equal(tasks.length, 1)
  const row = tasks[0]
  assert.equal(row.message.id, taskId)
  assert.equal(row.message.text, goal)
  assert.equal(row.message.task.title, 'First line of the goal')
  assert.equal(row.message.channel, 'dsh/project', 'falls back to the folder channel')
  assert.equal(row.message.task.state, 'claimed')
  assert.equal(row.message.task.for, `${me.actor}+Writer`)
  assert.equal(row.message.task.claim.actor, `${me.actor}+Writer`)
  assert.equal(row.message.task.claim.until, null, 'the claim does not expire')
  assert.equal(row.message.task.dispatch, null, 'no Board member dispatch happens')
  assert.equal(row.message.author.name, 'Chief')
  assert.equal(row.message.by.actor, `${me.actor}+Chief`)
  assert.equal(row.message.labels.source, 'delegate_work')
  assert.equal(row.message.labels.work, 'W1')
  assert.equal(row.message.labels.bot, 'Writer')
  assert.equal(row.message.labels.from, 'Chief')
  assert.equal(row.message.labels['board.task'], 'claimed')
  assert.equal((await board.read({ view: 'inbox' })).items.length, 0, 'no inbox noise')

  const work = host.rt.coordDb.getWorkByRef('W1')
  assert.ok(work)
  host.rt.coordDb.settleWork({ workId: work.workId, outcome: 'done', force: true, summary: 'Finished the job.' })
  await waitFor(async () => {
    const settled = await board.read({ view: 'thread', id: taskId })
    return settled.message.task.state === 'completed'
  })
  const settled = (await board.read({ view: 'thread', id: taskId })).message
  assert.equal(settled.task.result, 'Finished the job.')
  assert.equal(settled.task.claim, null)
  assert.equal(settled.labels['board.task'], 'completed')
})

test('deliver_to user skips the Board task while an explicit title is kept', async (t) => {
  const board = await startBoard()
  const host = await startHost({ boardService: board.service })
  t.after(async () => {
    await host.stop()
    await board.ctx.dispose()
  })

  const toUser = await host.tool('delegate_work', { to: 'Writer', goal: 'tell the user', deliver_to: 'user' }, 'a')
  assert.doesNotMatch(toUser, /Board task #/)
  assert.equal((await board.read({ view: 'tasks', state: 'all' })).tasks.length, 0)

  const receipt = await host.tool('delegate_work', { to: 'Writer', goal: 'goal body', title: '  Custom   heading  ' }, 'a')
  const taskId = receipt.match(/Board task #(\d+)/)?.[1]
  assert.ok(taskId)
  const row = (await board.read({ view: 'tasks', state: 'all' })).tasks.find(item => item.message.id === taskId)
  assert.equal(row.message.task.title, 'Custom heading')
  assert.equal(row.message.task.state, 'claimed')
})

test('Board session channel wins over the folder channel', async (t) => {
  const board = await startBoard()
  await seedBoardSession(board, { sessionId: 'a', cwd: '/two/other', text: 'seeded session root' })
  const host = await startHost({ boardService: board.service, cwd: '/one/project' })
  t.after(async () => {
    await host.stop()
    await board.ctx.dispose()
  })

  const receipt = await host.tool('delegate_work', { to: 'Writer', goal: 'channel check' }, 'a')
  const taskId = receipt.match(/Board task #(\d+)/)?.[1]
  assert.ok(taskId)
  const row = (await board.read({ view: 'tasks', state: 'all' })).tasks.find(item => item.message.id === taskId)
  assert.equal(row.message.channel, 'dsh/other')
})

test('request_id replay reuses the receipt and never creates a second Board task', async (t) => {
  const board = await startBoard()
  const host = await startHost({ boardService: board.service })
  t.after(async () => {
    await host.stop()
    await board.ctx.dispose()
  })

  const first = await host.tool('delegate_work', { to: 'Writer', goal: 'do it once', request_id: 'r-1' }, 'a')
  assert.match(first, /Board task #\d+/)
  const again = await host.tool('delegate_work', { to: 'Writer', goal: 'do it once', request_id: 'r-1' }, 'a')
  assert.equal(again, first)
  assert.equal((await board.read({ view: 'tasks', state: 'all' })).tasks.length, 1)
  assert.equal(host.agents.get('b').calls.length, 1)
})

test('Board unavailable or throwing never blocks delegate_work', async (t) => {
  const noBoard = await startHost({ boardService: undefined })
  t.after(() => noBoard.stop())
  const plain = await noBoard.tool('delegate_work', { to: 'Writer', goal: 'without board' }, 'a')
  assert.match(plain, /^Delegated work #W1 to Writer\./)
  assert.doesNotMatch(plain, /Board task #/)
  assert.equal(noBoard.agents.get('b').calls.length, 1)

  const broken = await startHost({
    boardService: {
      async createDelegatedTask() { throw new Error('board down') },
    },
  })
  t.after(() => broken.stop())
  const receipt = await broken.tool('delegate_work', { to: 'Writer', goal: 'with failing board', title: 'ignored' }, 'a')
  assert.match(receipt, /^Delegated work #W1 to Writer\./)
  assert.doesNotMatch(receipt, /Board task #/)
  assert.equal(broken.agents.get('b').calls.length, 1)
  assert.ok(broken.warnings.some(message => message.includes('Board task for work W1 failed')))
})

test('an explicit board_task binds an existing task instead of creating a duplicate', async (t) => {
  const board = await startBoard()
  const host = await startHost({ boardService: board.service })
  t.after(async () => {
    await host.stop()
    await board.ctx.dispose()
  })

  const existing = JSON.parse(await board.tools.get('board_task').execute({
    action: 'create', channel: 'manual', title: 'Existing heading', text: 'Existing body', as: 'qa',
  }, {})).id
  const receipt = await host.tool('delegate_work', { to: 'Writer', goal: 'bound work', board_task: existing }, 'a')
  assert.match(receipt, new RegExp(`Board task #${existing}`))
  const tasks = (await board.read({ view: 'tasks', state: 'all' })).tasks
  assert.equal(tasks.length, 1, 'no duplicate task was created')
  const me = await board.read({ view: 'me' })
  const row = tasks[0].message
  assert.equal(row.id, existing)
  assert.equal(row.text, 'Existing body')
  assert.equal(row.task.title, 'Existing heading')
  assert.equal(row.task.state, 'claimed')
  assert.equal(row.task.for, `${me.actor}+Writer`)
  assert.equal(row.task.claim.actor, `${me.actor}+Writer`)
  assert.equal(row.task.claim.until, null)
  assert.equal(row.labels.source, 'delegate_work')
  assert.equal(row.labels.work, 'W1')
  assert.equal(row.labels.bot, 'Writer')
  assert.equal(row.labels.from, 'Chief')

  host.rt.coordDb.settleWork({ workId: host.rt.coordDb.getWorkByRef('W1').workId, outcome: 'done', force: true, summary: 'bound done' })
  await waitFor(async () => (await board.read({ view: 'thread', id: existing })).message.task.state === 'completed')
  assert.equal((await board.read({ view: 'thread', id: existing })).message.task.result, 'bound done')

  // A missing board_task id warns and does not fall back to creating another task.
  const before = (await board.read({ view: 'tasks', state: 'all' })).tasks.length
  const missing = await host.tool('delegate_work', { to: 'Writer', goal: 'missing binding', board_task: '999999' }, 'a')
  assert.match(missing, /^Delegated work #W2 to Writer\./)
  assert.doesNotMatch(missing, /Board task #/)
  assert.equal((await board.read({ view: 'tasks', state: 'all' })).tasks.length, before)
  assert.ok(host.warnings.some(message => message.includes('Board task for work W2 failed')))
})

test('failed and stopped settlements block or cancel the bound Board task', async (t) => {
  const board = await startBoard()
  const host = await startHost({ boardService: board.service })
  t.after(async () => {
    await host.stop()
    await board.ctx.dispose()
  })

  const failedReceipt = await host.tool('delegate_work', { to: 'Writer', goal: 'will fail' }, 'a')
  const stoppedReceipt = await host.tool('delegate_work', { to: 'Writer', goal: 'will stop' }, 'a')
  const failedId = failedReceipt.match(/Board task #(\d+)/)?.[1]
  const stoppedId = stoppedReceipt.match(/Board task #(\d+)/)?.[1]
  assert.ok(failedId && stoppedId)

  host.rt.coordDb.settleWork({
    workId: host.rt.coordDb.getWorkByRef('W1').workId,
    outcome: 'failed',
    force: true,
    error: { code: 'turn/failed', message: 'boom' },
  })
  await waitFor(async () => (await board.read({ view: 'thread', id: failedId })).message.task.state === 'blocked')
  const failed = (await board.read({ view: 'thread', id: failedId })).message
  assert.equal(failed.task.blocked.reason, 'boom')
  assert.equal(failed.task.claim, null)
  assert.equal(failed.labels['board.task'], 'blocked')

  host.rt.coordDb.settleWork({
    workId: host.rt.coordDb.getWorkByRef('W2').workId,
    outcome: 'stopped',
    force: true,
    error: { code: 'work/stopped', message: 'user stopped it' },
  })
  await waitFor(async () => (await board.read({ view: 'thread', id: stoppedId })).message.task.state === 'canceled')
  const stopped = (await board.read({ view: 'thread', id: stoppedId })).message
  assert.equal(stopped.task.reason, 'user stopped it')
  assert.equal(stopped.task.claim, null)
  assert.equal(stopped.labels['board.task'], 'canceled')
})

test('a restarted host still finds and settles the Board task by its work label', async (t) => {
  const board = await startBoard()
  const home = mkdtempSync(join(tmpdir(), 'dsb-board-restart-'))
  const first = await startHost({ home, boardService: board.service })
  const receipt = await first.tool('delegate_work', { to: 'Writer', goal: 'survives restart', title: 'Restart task' }, 'a')
  const taskId = receipt.match(/Board task #(\d+)/)?.[1]
  assert.ok(taskId)
  const work = first.rt.coordDb.getWorkByRef('W1')
  assert.ok(work)
  await first.stop({ keepHome: true })

  const second = await startHost({ home, boardService: board.service, seed: false })
  t.after(async () => {
    await second.stop()
    await board.ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  second.rt.emitWorkSettled?.({
    work: { workId: work.workId, workRef: 'W1', botId: 'b', status: 'done' },
    outcome: 'done',
    summary: 'settled after restart',
  })
  await waitFor(async () => (await board.read({ view: 'thread', id: taskId })).message.task.state === 'completed')
  const row = (await board.read({ view: 'thread', id: taskId })).message
  assert.equal(row.task.result, 'settled after restart')
  assert.equal(row.labels.work, 'W1')
  assert.equal(row.labels.source, 'delegate_work')
})
