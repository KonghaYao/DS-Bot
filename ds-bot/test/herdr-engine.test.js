// The herdr engine attaches DS Bot to an agent already running in a herdr terminal
// over `hc`. These tests drive it against a fake `hc` script on PATH: no herdr
// server, no real terminal, and never a real send.
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime } from '@deepseek-ai/dsh-llm'
import {
  HERDR_MAX_PROMPT_CHARS,
  HERDR_PASTE_LIMIT_CHARS,
  HerdrEngine,
  appendedScreenLines,
  cleanHerdrScreen,
  herdrRouteOf,
  parseHerdrTerminals,
  parseHerdrSnapshot,
  promptTextOf,
  replyFromBaseline,
  scanHerdrSnapshot,
  scanHerdrTerminals,
} from '../src/host/local-agents/herdr.js'
import { LocalAgentAdapter } from '../src/host/local-agents/adapter.js'
import { KINDS, engineOf, isLocalAgentRoute } from '../src/host/local-agents/engines.js'
import { findExecutable } from '../src/host/local-agents/discover.js'
import { install } from '../src/host/local-agents/index.js'
import { capabilitiesForKind } from '../src/host/context-runtime.js'
import { fakeContext } from './fake-ctx.js'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const NODE = process.execPath

// The `hc` stand-in: a shell shim that runs one Node script, which reads its
// scripted answers (and records every call) in a JSON state file on disk.
const HANDLER_SOURCE = String.raw`
import { readFileSync, writeFileSync } from 'node:fs'
const statePath = process.env.FAKE_HC_STATE
const load = () => JSON.parse(readFileSync(statePath, 'utf8'))
const save = (state) => writeFileSync(statePath, JSON.stringify(state))
const argv = process.argv.slice(2)
const state = load()
if (!Array.isArray(state.calls)) state.calls = []
state.calls.push(argv)
save(state)
const fail = (message) => { process.stderr.write(String(message) + '\n'); process.exit(1) }
const command = argv[0]
if (command === 'ls') { process.stdout.write(JSON.stringify(state.ls ?? { machines: [], terminals: [] })); process.exit(0) }
const afterDash = argv.indexOf('--')
const address = command === 'send' ? (afterDash >= 0 ? argv[afterDash + 1] : '') : argv[argv.length - 1]
if (command === 'send') {
  if (afterDash < 0) fail('send needs -- before the address')
  const queue = (state.sends ?? {})[address]
  if (!Array.isArray(queue) || queue.length === 0) fail('no scripted answer for send ' + address)
  const value = queue.length > 1 ? queue.shift() : queue[0]
  save(state)
  if (typeof value?.__error === 'string') fail(value.__error)
  if (Number.isFinite(value?.__delay)) await new Promise(resolve => setTimeout(resolve, value.__delay))
  if (value?.__hang === true) await new Promise(resolve => setTimeout(resolve, 60_000))
  const answer = { ...value }
  delete answer.__delay
  delete answer.__hang
  delete answer.__error
  process.stdout.write(JSON.stringify(answer))
  process.exit(0)
}
const queueName = command === 'get' ? 'gets' : command === 'read' ? 'reads' : 'others'
const take = () => {
  const queue = (state[queueName] ?? {})[address]
  if (!Array.isArray(queue) || queue.length === 0) fail('no scripted answer for ' + command + ' ' + address)
  const value = queue.length > 1 ? queue.shift() : queue[0]
  save(state)
  return value
}
if (command === 'get' || command === 'read') {
  const value = take()
  if (value !== null && typeof value === 'object' && typeof value.__error === 'string') fail(value.__error)
  process.stdout.write(JSON.stringify(value))
  process.exit(0)
}
if (command === 'interrupt' || command === 'keys') {
  process.stdout.write(JSON.stringify({ ok: true }))
  process.exit(0)
}
fail('unknown command ' + command)
`

async function fakeHc(t, initial = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-hc-'))
  const statePath = join(dir, 'state.json')
  const handler = join(dir, 'handler.mjs')
  writeFileSync(statePath, JSON.stringify({ ls: { machines: [], terminals: [] }, gets: {}, reads: {}, sends: {}, calls: [], ...initial }))
  writeFileSync(handler, HANDLER_SOURCE)
  const bin = join(dir, 'hc')
  writeFileSync(bin, `#!/bin/sh\nexec ${JSON.stringify(NODE)} ${JSON.stringify(handler)} "$@"\n`)
  chmodSync(bin, 0o755)
  const previousPath = process.env.PATH
  const previousState = process.env.FAKE_HC_STATE
  process.env.PATH = [dir, previousPath].filter(Boolean).join(delimiter)
  process.env.FAKE_HC_STATE = statePath
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH
    else process.env.PATH = previousPath
    if (previousState === undefined) delete process.env.FAKE_HC_STATE
    else process.env.FAKE_HC_STATE = previousState
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    dir,
    read: () => JSON.parse(readFileSync(statePath, 'utf8')),
    write: state => writeFileSync(statePath, JSON.stringify(state)),
    calls: () => JSON.parse(readFileSync(statePath, 'utf8')).calls ?? [],
  }
}

const makeEngine = (address = 't4', options = {}) => {
  const spec = { kind: 'herdr', address, name: `Herdr · ${address} · peri`, noImages: true }
  return new HerdrEngine(`local-herdr-${address.replaceAll('/', '-')}`, spec, {
    pollMs: 5,
    heartbeatMs: 60_000,
    commandTimeoutMs: 10_000,
    ...options,
  })
}

const terminal = (state = 'done', turn = 1) => ({ state: 'live', address: 't4', status: { app: 'peri', state }, turn })

async function nextOf(session, timeoutMs = 10_000) {
  return Promise.race([
    session.next(),
    delay(timeoutMs).then(() => { throw new Error('timed out waiting for an engine event') }),
  ])
}

async function collect(session, timeoutMs = 10_000) {
  const events = []
  for (;;) {
    const event = await nextOf(session, timeoutMs)
    events.push(event)
    if (event.type === 'done' || event.type === 'error') return events
  }
}

async function waitFor(check, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() >= deadline) throw new Error('condition was not met in time')
    await delay(10)
  }
}

test('an address becomes a stable route and shell terminals are never agents', () => {
  assert.equal(herdrRouteOf('t4'), 'local-herdr-t4')
  assert.equal(herdrRouteOf('kk/t1d'), 'local-herdr-kk-t1d')
  assert.equal(herdrRouteOf('PCLAB2/T1V'), 'local-herdr-pclab2-t1v')
  assert.equal(herdrRouteOf('a b/c?'), 'local-herdr-a-b-c')
  assert.equal(herdrRouteOf(''), undefined)
  assert.equal(herdrRouteOf('  '), undefined)
  assert.equal(herdrRouteOf('!!!').startsWith('local-herdr-'), true)
  assert.equal(herdrRouteOf('!!!'), herdrRouteOf('!!!'))
  const terminals = parseHerdrTerminals({
    terminals: [
      { address: 't4', agent: 'peri', state: 'live', cwd: '/w', status: 'done', turn: 3, where: 'x' },
      { address: 't2z', agent: 'zsh', state: 'live' },
      { address: 't5', agent: 'bash', state: 'live' },
      { address: 't6', agent: 'peri', state: 'finished' },
      { address: '', agent: 'peri', state: 'live' },
      { address: 'pclab2/t1v', agent: 'peri', state: 'live', cwd: '/root', status: 'working', turn: 37 },
    ],
  })
  assert.equal(terminals.length, 2)
  assert.equal(terminals[0].address, 't4')
  assert.equal(terminals[0].agent, 'peri')
  assert.equal(terminals[0].turn, 3)
  assert.equal(terminals[1].address, 'pclab2/t1v')
})

test('a route resolves to its attached spec and counts as a local agent route', () => {
  assert.equal(KINDS.includes('herdr'), true)
  const spec = { route: 'local-herdr-t4', kind: 'herdr', address: 't4', name: 'Herdr · t4 · peri' }
  assert.equal(engineOf('local-herdr-t4', [], [], { herdr: [spec] }), spec)
  assert.equal(engineOf('local-herdr-t4', [], [], {}), undefined)
  assert.equal(isLocalAgentRoute('local-herdr-t4'), true)
  assert.equal(isLocalAgentRoute('local-herdr-kk-t1d'), true)
})

test('the screen diff keeps only the lines appended after the baseline', () => {
  const base = 'old line\nshared\n'
  assert.equal(appendedScreenLines(['old line', 'shared'], ['old line', 'shared', 'new']).join('|'), 'new')
  // The top scrolled away: the new screen opens on a suffix of the baseline.
  assert.equal(appendedScreenLines(['a', 'b', 'c', 'd'], ['c', 'd', 'e']).join('|'), 'e')
  // Nothing matched: the longest common prefix is still removed.
  assert.equal(appendedScreenLines(['a', 'b'], ['a', 'x']).join('|'), 'x')
  assert.equal(replyFromBaseline(base, `${base}     │  Hello there.\n`), 'Hello there.')
})

test('the TUI frame, prompt echo and status chrome are stripped from the reply', () => {
  const baseline = '     │  before\n'
  const screen = [
    '     │  before',
    '     │  do the thing',
    '     │  Hello there.',
    '     │',
    '     │  Second paragraph.',
    '   ╭─╯',
    '  ✻  处理耗时 3s',
    '  ───────────────────────────────────────',
    '  Bypass · peri · sonnet max · 1 shell',
    '  /: 命令 | Shift+Enter: 换行',
  ].join('\n')
  assert.equal(replyFromBaseline(baseline, screen, 'do the thing'), 'Hello there.\n\nSecond paragraph.')
  // Only chrome changed: the fallback still carries the raw new lines without the gutter.
  assert.equal(cleanHerdrScreen(['     │  text', '  ✻  处理耗时 1s']).join('|'), 'text')
  assert.equal(replyFromBaseline(baseline, `${baseline}     │  keep\n  ✻  done`).includes('keep'), true)
})

test('peri board rows and progress lines are stripped without touching prose', () => {
  const screen = [
    '     │  The link works.',
    '     │  ✓ 桥接连通性自检',
    '     │  1 个目标 · 1 个任务 · 0 个进行中',
    '     │  ⠼ verification',
    '     │  ✓ explorer',
    '     │  ▼',
    '     │  ✻ 处理耗时 0s 继续',
    '     │  Second paragraph.',
  ].join('\n')
  assert.equal(replyFromBaseline('', screen), 'The link works.\nSecond paragraph.')
  // Only the narrow board shapes go: no whitespace after ✓, or a non-leading count, stays.
  assert.deepEqual(cleanHerdrScreen(['✓tight', '✓ real task', '⠿ spinner', '2 个任务已完成', 'normal 个目标 text']), ['✓tight', 'normal 个目标 text'])
})

test('a full redraw still answers from the prompt echo, not the old screen', () => {
  const baseline = ['old answer about pwd', '1. pwd 输出：/root', 'DOGFOOD-OK']
  const current = [
    'some repainted header',
    '                      │  ❯ 请只回复这一句：send-wait 清洗自检通过。',
    '                        │  send-wait 清洗自检通过。',
    '                        │  ✓ 桥接连通性自检',
    '                        1 个目标 · 1 个任务 · 0 个进行中',
  ]
  const reply = replyFromBaseline(baseline, current, '请只回复这一句：send-wait 清洗自检通过。')
  assert.equal(reply, 'send-wait 清洗自检通过。')
})

test('open refuses a terminal that is not running, and a missing one', async (t) => {
  const hc = await fakeHc(t, {
    gets: {
      t4: [{ state: 'finished', address: 't4' }],
    },
  })
  const engine = makeEngine()
  t.after(() => engine.close())
  await assert.rejects(engine.open('s1'), /Herdr terminal t4 is not running any more/)
  assert.equal(hc.calls()[0][0], 'get')

  const missing = makeEngine('t9')
  await assert.rejects(missing.open('s2'), /Herdr terminal t9 is not running any more/)
})

test('open refuses a terminal that now runs a shell or reports no agent status', async (t) => {
  const hc = await fakeHc(t, {
    gets: {
      t4: [{ state: 'live', address: 't4', foreground: { name: 'zsh' }, status: { app: 'zsh', state: 'done' } }],
      t5: [{ state: 'live', address: 't5', foreground: { name: 'peri' } }],
    },
  })
  const shell = makeEngine('t4')
  t.after(() => shell.close())
  await assert.rejects(shell.open('s1'), /now runs a shell \(zsh\)/)
  const noStatus = makeEngine('t5')
  t.after(() => noStatus.close())
  await assert.rejects(noStatus.open('s2'), /does not report a readable agent status/)
  assert.ok(hc.calls().some(call => call[0] === 'get'))
})

test('a prompt is sent with send --wait, then the new screen becomes the reply', async (t) => {
  const hc = await fakeHc(t, {
    gets: {
      t4: [
        terminal('done', 10),      // open
        terminal('done', 10),      // idle check before the send
        terminal('done', 11),      // one re-check after the wait
      ],
    },
    reads: {
      t4: [
        { complete: true, how: 'stitched', text: '     │  old baseline\n     │  shared line\n' },
        { complete: true, how: 'stitched', text: '     │  old baseline\n     │  shared line\n     │  Hello from the agent.\n     │\n     │  Second paragraph.\n   ╭─╯\n  ✻  处理耗时 3s\n  Bypass · peri · 1 shell\n' },
      ],
    },
    sends: {
      t4: [{ ok: true, started: true, status: 'done', turn: 10, wait: { status: 'done', ended: true, turn: 11 } }],
    },
  })
  const engine = makeEngine()
  t.after(() => engine.close())
  const session = await engine.open('s1')
  await engine.prompt(session, [{ type: 'text', text: 'do the thing' }])
  const events = await collect(session)
  assert.equal(events[0].type, 'status')
  assert.equal(events[0].text, 'Working…')
  const text = events.filter(event => event.type === 'text').map(event => event.text).join('')
  assert.equal(text, 'Hello from the agent.\n\nSecond paragraph.')
  assert.equal(events.at(-1).type, 'done')
  const send = hc.calls().find(call => call[0] === 'send')
  assert.ok(send, 'hc send was called')
  assert.ok(send.includes('--wait'), 'send blocks on the turn')
  assert.ok(send.includes('--timeout'), 'send carries the turn timeout')
  assert.equal(send.includes('--if'), false, 'peri reports done when idle, so --if would refuse')
  const dash = send.indexOf('--')
  assert.equal(send[dash + 1], 't4')
  assert.equal(send[dash + 2], 'do the thing')
  assert.ok(Number(send[send.indexOf('--timeout') + 1]) >= 1)
  // One get before the send (idle check) and one after it (re-check): no polling loop.
  const sendAt = hc.calls().findIndex(call => call[0] === 'send')
  assert.equal(hc.calls().slice(sendAt + 1).filter(call => call[0] === 'get').length, 1)
})

test('the team system prompt never rides a prompt, on a new session or a reused one', async (t) => {
  const system = 'You are the team helper.\n\n' + 'A team rule that belongs to DS Bot and its own tools.\n'.repeat(20)
  assert.ok(system.length > 1_000, 'the block is the size that used to eat the paste budget')
  const hc = await fakeHc(t, {
    gets: {
      t4: [
        terminal('done', 1), terminal('done', 1), terminal('done', 2), // session s1
        terminal('done', 2), terminal('done', 2), terminal('done', 3), // session s2
      ],
    },
    reads: {
      t4: [
        { text: 'old\n' }, { text: 'old\n     │  ok\n' },
        { text: 'old\n     │  ok\n' }, { text: 'old\n     │  ok\n     │  fine\n' },
      ],
    },
    sends: {
      t4: [
        { ok: true, started: true, status: 'done', wait: { status: 'done', turn: 2 } },
        { ok: true, started: true, status: 'done', wait: { status: 'done', turn: 3 } },
      ],
    },
  })
  const engine = makeEngine()
  t.after(() => engine.close())
  // Two DSH sessions on the same terminal: each one used to get the whole block.
  const first = await engine.open('s1', { system })
  await engine.prompt(first, [{ type: 'text', text: 'first' }])
  await collect(first)
  const second = await engine.open('s2', { system })
  await engine.prompt(second, [{ type: 'text', text: 'second' }])
  await collect(second)
  const sends = hc.calls().filter(call => call[0] === 'send')
  assert.equal(sends.length, 2)
  assert.equal(sends[0].at(-1), 'first')
  assert.equal(sends[1].at(-1), 'second')
})

test('a prompt over the paste limit is refused before anything is sent', async (t) => {
  const hc = await fakeHc(t, {
    gets: { t4: [terminal('done', 1)] },
    reads: { t4: [{ text: 'old\n' }] },
    sends: { t4: [] },
  })
  const engine = makeEngine()
  t.after(() => engine.close())
  const session = await engine.open('s1')
  const tooLong = 'x'.repeat(HERDR_MAX_PROMPT_CHARS + 1)
  await engine.prompt(session, [{ type: 'text', text: tooLong }])
  const events = await collect(session)
  const error = events.at(-1)
  assert.equal(error.type, 'error')
  assert.equal(error.error.code, 'LOCAL_AGENT_INVALID')
  assert.match(error.error.message, /too long to paste into a Herdr terminal/)
  assert.match(error.error.message, new RegExp(`${tooLong.length} characters`))
  assert.match(error.error.message, new RegExp(`cut at ${HERDR_PASTE_LIMIT_CHARS}`))
  assert.match(error.error.message, new RegExp(`at most ${HERDR_MAX_PROMPT_CHARS}`))
  assert.match(error.error.message, /nothing was sent/)
  // The refusal comes before the terminal is even read: no send, no get, no read.
  assert.deepEqual(hc.calls().map(call => call[0]), ['get'])
  assert.equal(session.state, 'idle')
  assert.equal(session.events.length, 0)
})

test('a prompt exactly at the limit is still pasted whole', async (t) => {
  const hc = await fakeHc(t, {
    gets: { t4: [terminal('done', 1), terminal('done', 1), terminal('done', 2)] },
    reads: { t4: [{ text: 'old\n' }, { text: 'old\n     │  ok\n' }] },
    sends: { t4: [{ ok: true, started: true, status: 'done', wait: { status: 'done', turn: 2 } }] },
  })
  const engine = makeEngine('t4', { maxPromptChars: 40 })
  t.after(() => engine.close())
  const session = await engine.open('s1')
  const atLimit = 'y'.repeat(40)
  await engine.prompt(session, [{ type: 'text', text: atLimit }])
  const events = await collect(session)
  assert.equal(events.at(-1).type, 'done')
  const send = hc.calls().find(call => call[0] === 'send')
  assert.equal(send.at(-1), atLimit)
})

// Drains an adapter stream (LLM chunks), unlike collect(), which reads engine events.
async function drainStream(stream) {
  let last
  for await (const chunk of stream) last = chunk
  return last
}

// The adapter is the second place team instructions can reach a prompt: when the
// system prompt changes (a memory update), it prepends them to the next message.
class FakeHerdrSession {
  constructor() {
    // The real session's identity is the terminal address, so a later turn knows
    // it is not a fresh CLI session and would otherwise take the update path.
    this.cliSessionId = 't4'
    this.events = []
    this.waiters = []
    this.dead = false
  }

  next() {
    if (this.events.length > 0) return Promise.resolve(this.events.shift())
    return new Promise(resolve => this.waiters.push(resolve))
  }

  emit(event) {
    const waiter = this.waiters.shift()
    if (waiter !== undefined) waiter(event)
    else this.events.push(event)
  }
}

test('the adapter never prepends team instructions to a herdr prompt', async (t) => {
  const route = 'local-herdr-t4'
  const spec = { route, kind: 'herdr', herdr: true, address: 't4', name: 'Herdr · t4 · peri', noImages: true }
  const opened = []
  const prompts = []
  const engine = {
    forkSupported: false,
    open(sessionId, options = {}) {
      opened.push({ sessionId, system: options.system })
      return Promise.resolve(new FakeHerdrSession())
    },
    prompt(session, blocks) {
      prompts.push(promptTextOf(blocks))
      session.emit({ type: 'text', text: 'ok' })
      session.emit({ type: 'done', reason: 'stop' })
      return Promise.resolve()
    },
    canSteer() { return false },
    toolRunning() { return false },
    cancel() {},
    abortSession() {},
    forget() {},
    async close() {},
    async listModels() { return [{ id: 'default', name: 'CLI default' }] },
  }
  const records = {}
  const cwd = mkdtempSync(join(tmpdir(), 'herdr-adapter-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const adapter = new LocalAgentAdapter({
    rt: { warn: () => {} },
    customAgents: () => [],
    profiles: () => [],
    herdrAgents: () => [spec],
    findExecutable: path => path,
    spawnEngine: () => engine,
    record: sessionId => records[sessionId],
    saveRecord: (sessionId, record) => { records[sessionId] = record },
    presetFor: () => 'workspace-write',
    reviewFor: () => false,
    cwdFor: async () => cwd,
    probeCwd: () => cwd,
    toolsFor: () => [{ name: 'message_bot', description: 'Message another Bot', parameters: { type: 'object', properties: {} } }],
  })
  t.after(() => adapter.dispose())
  const messages = [
    { id: 'sys', role: 'system', content: [{ type: 'text', text: 'Brief.' }], source: { kind: 'system-prompt' } },
    { id: 'm1', role: 'user', content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } },
  ]
  const options = { provider: route, model: 'default', sessionId: 's1', messages, tools: [{ name: 'message_bot' }], signal: AbortSignal.timeout(60_000) }
  assert.equal((await drainStream(adapter.stream(options))).type, 'finish')
  // A memory update changes the system text: the old path prepended all of it.
  messages.push({ id: 'sys2', role: 'system', content: [{ type: 'text', text: 'Brief, with a newer rule.' }], source: { kind: 'system-prompt' } })
  messages.push({ id: 'm2', role: 'user', content: [{ type: 'text', text: 'second' }], source: { kind: 'user' } })
  assert.equal((await drainStream(adapter.stream(options))).type, 'finish')
  assert.equal(opened.length, 1, 'one terminal session carried both turns')
  // The first turn of a fresh terminal session replays what came before; the
  // second carries only the new message. Neither carries the team instructions.
  assert.equal(prompts.length, 2)
  assert.match(prompts[0], /User: first/)
  assert.equal(prompts[1], 'second')
  for (const prompt of prompts) assert.doesNotMatch(prompt, /Brief|Updated team instructions/)
})

test('cancelling send --wait aborts the child and presses the stop key', async (t) => {
  const hc = await fakeHc(t, {
    gets: { t4: [terminal('done', 1), terminal('done', 1)] },
    reads: { t4: [{ text: 'old\n' }] },
    // The send never returns on its own: only aborting it can end the turn.
    sends: { t4: [{ __hang: true }] },
  })
  const engine = makeEngine()
  t.after(() => engine.close())
  const session = await engine.open('s1')
  await engine.prompt(session, [{ type: 'text', text: 'long turn' }])
  const first = await nextOf(session)
  assert.equal(first.type, 'status')
  await waitFor(() => hc.calls().some(call => call[0] === 'send'))
  engine.cancel(session)
  const send = hc.calls().find(call => call[0] === 'send')
  assert.ok(send.includes('--wait'))
  // Returning to idle proves the blocked send child was killed; the stop key follows.
  await waitFor(() => session.state === 'idle')
  const interrupted = await waitFor(() => hc.calls().some(call => call[0] === 'interrupt'))
  assert.equal(interrupted, true)
  assert.equal(session.events.some(event => event.type === 'done' || event.type === 'error'), false)
})

test('a terminal that disappears mid-turn ends the turn with an error', async (t) => {
  const hc = await fakeHc(t, {
    gets: { t4: [terminal('done', 1), terminal('done', 1), { __error: 'no such terminal: t4' }] },
    reads: { t4: [{ text: 'old\n' }] },
    sends: { t4: [{ ok: true, started: true, status: 'done', wait: { status: 'done', turn: 2 } }] },
  })
  const engine = makeEngine()
  t.after(() => engine.close())
  const session = await engine.open('s1')
  await engine.prompt(session, [{ type: 'text', text: 'go' }])
  const events = await collect(session)
  const error = events.at(-1)
  assert.equal(error.type, 'error')
  assert.equal(error.error.code, 'LOCAL_AGENT_EXIT')
  assert.match(error.error.message, /Herdr terminal t4 is not running any more/)
  assert.ok(hc.calls().length >= 2)
})

test('a send --wait that times out reports the configured turn timeout', async (t) => {
  const hc = await fakeHc(t, {
    gets: { t4: [terminal('done', 1), terminal('done', 1)] },
    reads: { t4: [{ text: 'old\n' }] },
    sends: { t4: [{ ok: true, started: true, status: 'working', wait: { status: 'working', ended: false } }] },
  })
  const engine = makeEngine('t4', { turnTimeoutMs: 120, pollMs: 10 })
  t.after(() => engine.close())
  const session = await engine.open('s1')
  await engine.prompt(session, [{ type: 'text', text: 'go' }])
  const events = await collect(session)
  const error = events.at(-1)
  assert.equal(error.type, 'error')
  assert.match(error.error.message, /did not finish within 1 minute/)
  assert.equal(error.error.code, 'LOCAL_AGENT_EXIT')
  const send = hc.calls().find(call => call[0] === 'send')
  assert.equal(send[send.indexOf('--timeout') + 1], '1', 'turnTimeoutMs becomes send --timeout seconds')
  // hc waited and reported `working`; no get polling follows the send.
  const sendAt = hc.calls().findIndex(call => call[0] === 'send')
  assert.equal(hc.calls().slice(sendAt + 1).filter(call => call[0] === 'get').length, 0)
})

test('the local-agents list discovers live agent terminals and forgets gone ones', async (t) => {
  const hc = await fakeHc(t, {
    ls: {
      machines: [{ name: 'kk', state: 'connected' }],
      terminals: [
        { address: 't4', agent: 'peri', state: 'live', cwd: '/Users/me/work', status: 'done', turn: 3, where: 'peri / 1' },
        { address: 't2z', agent: 'zsh', state: 'live', cwd: '/Users/me' },
        { address: 'kk/t1d', agent: 'peri', state: 'live', cwd: '/Users/kk/code/peri-loom', status: 'working', turn: 402 },
      ],
    },
  })
  const owner = new Context()
  const llm = new LlmRuntime(owner)
  const ctx = fakeContext({ services: { llm } })
  const state = { bots: {}, localAgents: { custom: [], sessions: {} } }
  const rt = { ctx, state, warn: () => {}, save: async () => {} }
  t.after(async () => {
    await ctx.dispose()
    await owner.fiber.dispose()
  })
  install(rt, {
    // Only `hc` is on this machine for the test; the agent CLIs are irrelevant here.
    findExecutable: (name, options) => (name === 'hc' ? findExecutable(name, options) : undefined),
    refreshSearchDirs: async () => {},
    probeVersion: async () => ({ ok: false, version: undefined }),
    probeSignIn: async () => null,
    // The real scanner, against the fake `hc` this test put on PATH.
    herdrScan: scanHerdrSnapshot,
    now: () => 10_000,
  })
  const live = await rt.localAgentsEndpoint('herdr-live', {})
  assert.equal(live.available, true)
  assert.deepEqual(live.machines, [{ name: 'kk', state: 'connected' }])
  assert.deepEqual(live.terminals.map(terminal => terminal.route).sort(), ['local-herdr-kk-t1d', 'local-herdr-t4'])
  const liveT4 = live.terminals.find(terminal => terminal.route === 'local-herdr-t4')
  assert.deepEqual(liveT4, {
    route: 'local-herdr-t4',
    address: 't4',
    agent: 'peri',
    cwd: '/Users/me/work',
    where: 'peri / 1',
    name: 'Herdr · t4 · peri',
    status: 'done',
    turn: 3,
  })
  const first = await rt.localAgentsEndpoint('local-agents', {})
  assert.deepEqual(first.herdr.map(agent => agent.route).sort(), ['local-herdr-kk-t1d', 'local-herdr-t4'])
  const t4 = first.herdr.find(agent => agent.route === 'local-herdr-t4')
  assert.equal(t4.address, 't4')
  assert.equal(t4.name, 'Herdr · t4 · peri')
  assert.equal(t4.cwd, '/Users/me/work')
  assert.equal(t4.where, 'peri / 1')
  const routes = llm.listProviders().map(provider => provider.id)
  assert.equal(routes.includes('local-herdr-t4'), true)
  assert.equal(routes.includes('local-herdr-kk-t1d'), true)
  assert.equal(routes.some(route => route.includes('herdr') && !route.startsWith('local-herdr-')), false)

  // The remote terminal goes away: the list and the served routes follow.
  const next = hc.read()
  next.ls.terminals = next.ls.terminals.filter(entry => entry.address !== 'kk/t1d')
  hc.write(next)
  const second = await rt.localAgentsEndpoint('local-agents', {})
  assert.deepEqual(second.herdr.map(agent => agent.route), ['local-herdr-t4'])
  assert.equal(llm.listProviders().some(provider => provider.id === 'local-herdr-kk-t1d'), false)
})

test('scanHerdrSnapshot keeps machine states and tells failure apart from an empty listing', async () => {
  const payload = {
    machines: [
      { name: 'pclab2', state: 'connected' },
      { name: 'kk', state: 'disconnected' },
      { name: '', state: 'connected' },
      { name: 'pclab2', state: 'duplicate' },
    ],
    terminals: [
      { address: 'pclab2/t2f', agent: 'peri', state: 'live', cwd: '/w', status: 'working', turn: 7, where: 'code / 2' },
      { address: '', agent: 'peri', state: 'live' },
    ],
  }
  assert.deepEqual(parseHerdrSnapshot(payload), {
    machines: [{ name: 'pclab2', state: 'connected' }, { name: 'kk', state: 'disconnected' }],
    terminals: [{ address: 'pclab2/t2f', agent: 'peri', cwd: '/w', status: 'working', turn: 7, where: 'code / 2' }],
  })
  const ok = await scanHerdrSnapshot({
    findExecutable: () => '/bin/hc',
    run: async () => ({ ok: true, stdout: JSON.stringify(payload) }),
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.available, true)
  assert.equal(ok.error, null)
  assert.deepEqual(ok.machines, [{ name: 'pclab2', state: 'connected' }, { name: 'kk', state: 'disconnected' }])
  assert.equal(ok.terminals.length, 1)
  assert.equal(ok.terminals[0].status, 'working')

  const empty = await scanHerdrSnapshot({
    findExecutable: () => '/bin/hc',
    run: async () => ({ ok: true, stdout: JSON.stringify({ machines: [], terminals: [] }) }),
  })
  assert.equal(empty.ok, true, 'an empty listing is still a successful scan')
  assert.deepEqual(empty.terminals, [])
  assert.deepEqual(empty.machines, [])

  const failures = [
    scanHerdrSnapshot({ findExecutable: () => { throw new Error('missing') } }),
    scanHerdrSnapshot({ findExecutable: () => '/bin/hc', run: async () => ({ ok: false, stderr: 'hc: no server' }) }),
    scanHerdrSnapshot({ findExecutable: () => '/bin/hc', run: async () => ({ ok: true, stdout: 'not json' }) }),
    scanHerdrSnapshot({ findExecutable: () => '/bin/hc', run: async () => ({ ok: true, stdout: '[]' }) }),
  ]
  for (const snapshot of await Promise.all(failures)) {
    assert.equal(snapshot.ok, false)
    assert.equal(snapshot.available, false)
    assert.equal(typeof snapshot.error, 'string')
    assert.deepEqual(snapshot.machines, [])
    assert.deepEqual(snapshot.terminals, [])
  }
  assert.deepEqual(await scanHerdrTerminals({ findExecutable: () => '/bin/hc', run: async () => ({ ok: false }) }), [])
})

test('scanning without hc degrades to no terminals', async (t) => {
  const empty = mkdtempSync(join(tmpdir(), 'herdr-empty-'))
  t.after(() => rmSync(empty, { recursive: true, force: true }))
  const failed = async () => ({ ok: false, stdout: '', stderr: 'hc: no herdr server' })
  assert.deepEqual(await scanHerdrTerminals({ findExecutable: () => undefined, run: failed }), [])
  assert.deepEqual(await scanHerdrTerminals({ findExecutable: () => '/nonexistent/hc', run: failed }), [])
  assert.deepEqual(await scanHerdrTerminals({ findExecutable: () => '/bin/hc', run: async () => ({ ok: true, stdout: 'not json' }) }), [])
})

// The Create Bot list gets a row per attached terminal, with its folder as the hint.
test('herdr agents join the local agent list with their folder', async () => {
  const { outputFiles } = await build({
    stdin: { contents: "export { herdrAgentsOf } from './src/client/agent-cards.js'", resolveDir: PLUGIN },
    bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
    external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
  })
  const module = { exports: {} }
  const react = {
    createElement: () => null, Fragment: Symbol('Fragment'),
    useEffect() {}, useLayoutEffect() {}, useMemo: make => make(), useCallback: fn => fn,
    useRef: current => ({ current }), useState: init => [typeof init === 'function' ? init() : init, () => {}],
  }
  runInNewContext(outputFiles[0].text, {
    module, exports: module.exports, console, URL, URLSearchParams, setTimeout, clearTimeout,
    window: { matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {} },
    document: { hidden: false, body: {} },
    localStorage: { getItem: () => null, setItem() {} },
    require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : {}),
  })
  const agents = module.exports.herdrAgentsOf({
    herdr: [
      { route: 'local-herdr-t4', address: 't4', agent: 'peri', cwd: '/Users/me/work', where: 'code / 2', name: 'Herdr · t4 · peri', status: 'done', turn: 3 },
      { route: 'local-herdr-t4y', address: 't4y', agent: 'peri', name: 'Herdr · t4y · peri' },
      { route: '', address: 'bad' },
    ],
  })
  assert.equal(agents.length, 2)
  assert.equal(agents[0].route, 'local-herdr-t4')
  assert.equal(agents[0].name, 'Herdr · t4 · peri')
  assert.equal(agents[0].where, 'code / 2', 'herdrAgentsOf preserves host where for create-bot naming')
  assert.equal(agents[0].cwd, '/Users/me/work')
  assert.equal(agents[0].herdr, true)
  assert.equal(agents[0].signedIn, null)
  assert.equal(agents[1].where, '', 'missing where falls back to an empty string')
  assert.equal(module.exports.herdrAgentsOf({ herdr: [] }).length, 0)
  assert.equal(module.exports.herdrAgentsOf(null).length, 0)
})

test('a terminal that is already busy is waited out before the prompt is sent', async (t) => {
  const hc = await fakeHc(t, {
    gets: {
      t4: [
        terminal('done', 5),      // open
        terminal('working', 6),   // someone else's turn is still running
        terminal('done', 6),      // it finished; the prompt may go now
        terminal('done', 7),      // re-check after our send --wait
      ],
    },
    reads: { t4: [{ text: 'old\n' }, { text: 'old\n     │  Done now.\n' }] },
    sends: { t4: [{ ok: true, started: true, status: 'done', wait: { status: 'done', turn: 7 } }] },
  })
  const engine = makeEngine()
  t.after(() => engine.close())
  const session = await engine.open('s1')
  await engine.prompt(session, [{ type: 'text', text: 'go' }])
  const events = await collect(session)
  const statuses = events.filter(event => event.type === 'status').map(event => event.text)
  assert.equal(statuses.includes('Waiting for the terminal…'), true)
  assert.equal(events.filter(event => event.type === 'text').map(event => event.text).join(''), 'Done now.')
  assert.equal(events.at(-1).type, 'done')
  const send = hc.calls().find(call => call[0] === 'send')
  assert.ok(send.includes('--wait'))
})

test('a send that never starts a turn reports that the message may not have arrived', async (t) => {
  await fakeHc(t, {
    gets: { t4: [terminal('done', 1), terminal('done', 1)] },
    reads: { t4: [{ text: 'old\n' }] },
    sends: { t4: [{ ok: true, started: false }] },
  })
  const engine = makeEngine()
  t.after(() => engine.close())
  const session = await engine.open('s1')
  await engine.prompt(session, [{ type: 'text', text: 'go' }])
  const events = await collect(session)
  const error = events.at(-1)
  assert.equal(error.type, 'error')
  assert.equal(error.error.code, 'LOCAL_AGENT_ERROR')
  assert.match(error.error.message, /did not start a turn; the message may not have reached it/)
})

test('a blocked or cancelled turn status ends the turn as an error', async (t) => {
  await fakeHc(t, {
    gets: { t4: [terminal('done', 1), terminal('done', 1)], t5: [terminal('done', 1), terminal('done', 1)] },
    reads: { t4: [{ text: 'old\n' }], t5: [{ text: 'old\n' }] },
    sends: {
      t4: [{ ok: true, started: true, status: 'blocked', wait: { status: 'blocked', ended: true } }],
      t5: [{ ok: true, started: true, status: 'cancelled' }],
    },
  })
  const blocked = makeEngine('t4')
  const cancelled = makeEngine('t5')
  t.after(() => blocked.close())
  t.after(() => cancelled.close())
  const blockedSession = await blocked.open('s1')
  await blocked.prompt(blockedSession, [{ type: 'text', text: 'go' }])
  const blockedError = (await collect(blockedSession)).at(-1)
  assert.equal(blockedError.type, 'error')
  assert.equal(blockedError.error.code, 'LOCAL_AGENT_ERROR')
  assert.match(blockedError.error.message, /ended this turn with status "blocked"/)

  const cancelledSession = await cancelled.open('s2')
  await cancelled.prompt(cancelledSession, [{ type: 'text', text: 'go' }])
  const cancelledError = (await collect(cancelledSession)).at(-1)
  assert.equal(cancelledError.type, 'error')
  assert.match(cancelledError.error.message, /ended this turn with status "cancelled"/)
})

test('a long send --wait keeps emitting Working… heartbeats without polling', async (t) => {
  await fakeHc(t, {
    gets: { t4: [terminal('done', 1), terminal('done', 1), terminal('done', 2)] },
    reads: { t4: [{ text: 'old\n' }, { text: 'old\n     │  done\n' }] },
    sends: { t4: [{ ok: true, started: true, status: 'done', wait: { status: 'done', turn: 2 }, __delay: 90 }] },
  })
  const engine = makeEngine('t4', { heartbeatMs: 15 })
  t.after(() => engine.close())
  const session = await engine.open('s1')
  await engine.prompt(session, [{ type: 'text', text: 'slow' }])
  const events = await collect(session)
  const working = events.filter(event => event.type === 'status' && event.text === 'Working…')
  assert.ok(working.length >= 2, 'the heartbeat fired while hc waited')
  assert.equal(events.at(-1).type, 'done')
  await delay(40)
  assert.equal(session.events.length, 0, 'the heartbeat stops with the turn')
})

test('the herdr kind cannot fork or be asked to compact through DS Bot', () => {
  const caps = capabilitiesForKind('herdr')
  assert.equal(caps.kind, 'herdr')
  assert.equal(caps.isLocal, true)
  assert.equal(caps.canFork, false)
  assert.equal(caps.compactionMode, 'self')
  assert.equal(caps.instructionChannel, 'prompt')
})
