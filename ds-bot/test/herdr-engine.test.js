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
  HerdrEngine,
  appendedScreenLines,
  cleanHerdrScreen,
  herdrRouteOf,
  parseHerdrTerminals,
  replyFromBaseline,
  scanHerdrTerminals,
} from '../src/host/local-agents/herdr.js'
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
const address = command === 'send' ? argv[3] : argv[argv.length - 1]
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
if (command === 'send' || command === 'interrupt' || command === 'keys') {
  process.stdout.write(JSON.stringify({ ok: true }))
  process.exit(0)
}
fail('unknown command ' + command)
`

async function fakeHc(t, initial = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'herdr-hc-'))
  const statePath = join(dir, 'state.json')
  const handler = join(dir, 'handler.mjs')
  writeFileSync(statePath, JSON.stringify({ ls: { machines: [], terminals: [] }, gets: {}, reads: {}, calls: [], ...initial }))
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
    startGraceMs: 0,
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

test('a prompt is sent, polled to done, and the new screen becomes the reply', async (t) => {
  const hc = await fakeHc(t, {
    gets: {
      t4: [
        terminal('done', 10),      // open
        terminal('done', 10),      // read before the prompt
        terminal('working', 11),   // first poll
        terminal('done', 11),      // the turn finished
      ],
    },
    reads: {
      t4: [
        { complete: true, how: 'stitched', text: '     │  old baseline\n     │  shared line\n' },
        { complete: true, how: 'stitched', text: '     │  old baseline\n     │  shared line\n     │  Hello from the agent.\n     │\n     │  Second paragraph.\n   ╭─╯\n  ✻  处理耗时 3s\n  Bypass · peri · 1 shell\n' },
      ],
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
  assert.equal(send.includes('do the thing'), true)
  assert.equal(send.includes('t4'), true)
  assert.ok(hc.calls().filter(call => call[0] === 'get').length >= 3, 'the turn was polled')
})

test('the system instructions ride the first prompt once', async (t) => {
  const hc = await fakeHc(t, {
    gets: { t4: [terminal('done', 1), terminal('done', 1), terminal('working', 2), terminal('done', 2)] },
    reads: { t4: [{ text: 'old\n' }, { text: 'old\n     │  ok\n' }] },
  })
  const engine = makeEngine()
  t.after(() => engine.close())
  const session = await engine.open('s1', { system: 'You are the team helper.' })
  await engine.prompt(session, [{ type: 'text', text: 'first' }])
  await collect(session)
  const sends = hc.calls().filter(call => call[0] === 'send')
  assert.equal(sends.length, 1)
  assert.match(sends[0].at(-1), /You are the team helper\.[\s\S]*first/)
})

test('cancel presses the stop key instead of waiting for a done', async (t) => {
  const hc = await fakeHc(t, {
    gets: { t4: [terminal('done', 1), terminal('done', 1), terminal('working', 2)] },
    reads: { t4: [{ text: 'old\n' }] },
  })
  const engine = makeEngine()
  t.after(() => engine.close())
  const session = await engine.open('s1')
  await engine.prompt(session, [{ type: 'text', text: 'long turn' }])
  const first = await nextOf(session)
  assert.equal(first.type, 'status')
  engine.cancel(session)
  const interrupted = await waitFor(() => hc.calls().some(call => call[0] === 'interrupt'))
  assert.equal(interrupted, true)
  await waitFor(() => session.state === 'idle')
  assert.equal(session.events.some(event => event.type === 'done' || event.type === 'error'), false)
})

test('a terminal that disappears mid-turn ends the turn with an error', async (t) => {
  const hc = await fakeHc(t, {
    gets: { t4: [terminal('done', 1), terminal('done', 1), { __error: 'no such terminal: t4' }] },
    reads: { t4: [{ text: 'old\n' }] },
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

test('a turn that never finishes reports the configured timeout', async (t) => {
  const hc = await fakeHc(t, {
    gets: { t4: [terminal('done', 1), terminal('done', 1), terminal('working', 2)] },
    reads: { t4: [{ text: 'old\n' }] },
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
  assert.ok(hc.calls().some(call => call[0] === 'get'))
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
    herdrScan: scanHerdrTerminals,
    now: () => 10_000,
  })
  const first = await rt.localAgentsEndpoint('local-agents', {})
  assert.deepEqual(first.herdr.map(agent => agent.route).sort(), ['local-herdr-kk-t1d', 'local-herdr-t4'])
  const t4 = first.herdr.find(agent => agent.route === 'local-herdr-t4')
  assert.equal(t4.address, 't4')
  assert.equal(t4.name, 'Herdr · t4 · peri')
  assert.equal(t4.cwd, '/Users/me/work')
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
      { route: 'local-herdr-t4', address: 't4', agent: 'peri', cwd: '/Users/me/work', name: 'Herdr · t4 · peri', status: 'done', turn: 3 },
      { route: '', address: 'bad' },
    ],
  })
  assert.equal(agents.length, 1)
  assert.equal(agents[0].route, 'local-herdr-t4')
  assert.equal(agents[0].name, 'Herdr · t4 · peri')
  assert.equal(agents[0].cwd, '/Users/me/work')
  assert.equal(agents[0].herdr, true)
  assert.equal(agents[0].signedIn, null)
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
        terminal('working', 7),   // our turn
        terminal('done', 7),
      ],
    },
    reads: { t4: [{ text: 'old\n' }, { text: 'old\n     │  Done now.\n' }] },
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
  assert.ok(send)
})

test('the herdr kind cannot fork or be asked to compact through DS Bot', () => {
  const caps = capabilitiesForKind('herdr')
  assert.equal(caps.kind, 'herdr')
  assert.equal(caps.isLocal, true)
  assert.equal(caps.canFork, false)
  assert.equal(caps.compactionMode, 'self')
  assert.equal(caps.instructionChannel, 'prompt')
})
