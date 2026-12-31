// Modified for WeBots from DS Bot under Apache-2.0. See NOTICE.
// The Herdr engine: attach one DS Bot session to an agent that already runs in a
// herdr terminal, over the `hc` CLI. DS Bot never starts, restarts or kills the
// terminal — it reads the screen, sends the prompt and waits for the turn to end.
// Herdr has no protocol to stream a turn, so the answer is the part of the screen
// that appeared after the baseline taken right before the prompt was sent.
import { createHash } from 'node:crypto'
import { cleanEnv, findExecutable as findExecutableOnPath, launchOf, runProbeCommand } from './discover.js'
import { HERDR_ROUTE_PREFIX } from './engines.js'

export const HERDR_COMMAND = 'hc'
// Terminals whose foreground program is a shell are not agents: a Bot would talk
// to the shell itself. Remote machines publish the same field, so this covers both.
export const HERDR_SHELL_AGENTS = new Set([
  'zsh', 'bash', 'sh', 'dash', 'fish', 'nu', 'ksh', 'tcsh', 'csh', 'pwsh', 'powershell', 'cmd',
])
// `hc get` status.state values that end a turn; anything else that is not 'working'
// still ends it, but as a failure (blocked dialog, killed program, …).
const STATUS_WORKING = 'working'
const STATUS_ERRORS = new Set(['blocked', 'error', 'failed', 'cancelled', 'canceled'])

const DEFAULT_POLL_MS = 1_000
const DEFAULT_TURN_TIMEOUT_MS = 10 * 60_000
const DEFAULT_HEARTBEAT_MS = 45_000
const DEFAULT_READ_LINES = 400
const DEFAULT_COMMAND_TIMEOUT_MS = 20_000
// A terminal UI cut a paste at 10,000 characters and only said so on screen, so
// the agent itself read a half task and answered it. Keep a margin and refuse the
// message instead of letting the terminal cut it.
export const HERDR_PASTE_LIMIT_CHARS = 10_000
export const HERDR_MAX_PROMPT_CHARS = 9_000
const TEXT_CHUNK_CHARS = 4_000
const MAX_SCROLL_OVERLAP_LINES = 2_000

const textOf = value => (typeof value === 'string' ? value : '')
const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? Math.round(value) : fallback)

/** The route a terminal address owns; collisions get a short deterministic suffix. */
export function herdrRouteOf(address) {
  const text = String(address ?? '').trim().toLowerCase()
  if (text === '') return undefined
  const slug = text.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 44)
  return `${HERDR_ROUTE_PREFIX}${slug === '' ? herdrAddressHash(text) : slug}`
}

/** A short, stable suffix for one address (also used when two addresses collide). */
export const herdrAddressHash = address => createHash('sha1').update(String(address ?? '')).digest('hex').slice(0, 6)

/** The spec the local-agent registry and the adapter see for one terminal. */
export function herdrSpecOf({ route, address, agent, cwd, where, status, turn } = {}) {
  const name = `Herdr · ${textOf(address)} · ${textOf(agent) || 'agent'}`
  return {
    id: `herdr-${String(route ?? '').slice(HERDR_ROUTE_PREFIX.length) || 'terminal'}`,
    kind: 'herdr',
    herdr: true,
    route,
    address: textOf(address),
    agent: textOf(agent) || 'agent',
    cwd: textOf(cwd),
    where: textOf(where),
    status: textOf(status),
    turn: Number.isInteger(turn) ? turn : null,
    // `hc send` types text; an attached image would silently disappear.
    noImages: true,
    name,
  }
}

/** The agent terminals `hc ls` reports: live, addressed, and not a bare shell. */
export function parseHerdrTerminals(payload) {
  const terminals = Array.isArray(payload?.terminals) ? payload.terminals : []
  const out = []
  for (const entry of terminals) {
    const address = textOf(entry?.address).trim()
    const agent = textOf(entry?.agent).trim().toLowerCase()
    if (address === '' || agent === '' || HERDR_SHELL_AGENTS.has(agent)) continue
    if (textOf(entry?.state) !== 'live') continue
    out.push({
      address,
      agent,
      cwd: textOf(entry?.cwd),
      status: textOf(entry?.status),
      turn: Number.isInteger(entry?.turn) ? entry.turn : null,
      where: textOf(entry?.where),
    })
  }
  return out
}

/** Machines `hc ls` reports, keeping their connection state (`connected`, …). */
export function parseHerdrMachines(payload) {
  const machines = Array.isArray(payload?.machines) ? payload.machines : []
  const out = []
  const seen = new Set()
  for (const entry of machines) {
    const name = textOf(entry?.name ?? entry?.id).trim()
    const state = textOf(entry?.state).trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    out.push({ name, state })
  }
  return out
}

/** The full `hc ls` result: machines plus live agent terminals. */
export function parseHerdrSnapshot(payload) {
  return {
    machines: parseHerdrMachines(payload),
    terminals: parseHerdrTerminals(payload),
  }
}

/** One bounded `hc` invocation: stdout, stderr and the exit state, never a throw. */
export function defaultHerdrRun(file, args, { timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS, signal } = {}) {
  const launch = launchOf(file, args)
  return runProbeCommand(launch.file, launch.args, {
    timeoutMs,
    signal,
    env: cleanEnv(),
    spawnOptions: launch.options ?? {},
  })
}

/**
 * Ask `hc ls` for machines and live agent terminals, telling a successful scan
 * apart from a failed or unavailable one. Failures never throw and never look
 * like an empty successful scan: callers keep their last live data and skip
 * deletions when `ok` is false.
 */
export async function scanHerdrSnapshot({
  findExecutable = findExecutableOnPath,
  command = HERDR_COMMAND,
  run = defaultHerdrRun,
  timeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
  signal,
} = {}) {
  const failed = error => ({ ok: false, available: false, error, machines: [], terminals: [] })
  let file
  try {
    file = findExecutable(command) ?? command
  } catch {
    return failed('hc is not available')
  }
  try {
    const result = await run(file, ['ls', '--json'], { timeoutMs, signal })
    if (result?.ok !== true) {
      const detail = String(result?.stderr || result?.stdout || result?.error?.message || '').trim().split(/\r?\n/u)[0]
      return failed(detail || 'hc ls failed')
    }
    let payload
    try {
      payload = JSON.parse(String(result.stdout ?? ''))
    } catch {
      return failed('hc returned output that was not JSON')
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      return failed('hc returned an unexpected listing')
    }
    const snapshot = parseHerdrSnapshot(payload)
    return { ok: true, available: true, error: null, ...snapshot }
  } catch (error) {
    return failed(String(error?.message ?? error ?? 'hc ls failed'))
  }
}

/**
 * Ask `hc ls` for the live agent terminals only. Every failure — no `hc`, a
 * stopped herdr server, broken JSON — degrades to no terminals without a warning.
 */
export async function scanHerdrTerminals(options) {
  const snapshot = await scanHerdrSnapshot(options)
  return snapshot.ok ? snapshot.terminals : []
}

const agentError = (message, code = 'LOCAL_AGENT_ERROR') => Object.assign(new Error(message), { code })
const terminalGone = address => agentError(`Herdr terminal ${address} is not running any more.`, 'LOCAL_AGENT_EXIT')
const didNotStart = address => agentError(`Herdr agent ${address} did not start a turn; the message may not have reached it.`)
const endedWithStatus = (address, status) => agentError(`Herdr agent ${address} ended this turn with status "${status}".`)

function hcFailure(result) {
  const detail = String(result?.stderr || result?.stdout || '').trim().split(/\r?\n/u)[0]
    || String(result?.error?.message ?? 'hc failed')
  return agentError(detail.slice(0, 300))
}

function jsonOf(result) {
  if (result?.ok !== true) throw hcFailure(result)
  try {
    return JSON.parse(String(result.stdout ?? ''))
  } catch {
    throw agentError('hc returned output that was not JSON.')
  }
}

/** Everything a prompt needs to say, as plain text (the adapter turns images into text). */
export function promptTextOf(blocks) {
  if (typeof blocks === 'string') return blocks
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter(block => block !== null && typeof block === 'object' && block.type !== 'image')
    .map(block => textOf(block.text))
    .filter(text => text !== '')
    .join('\n')
}

// ---- the TUI reader -------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const ANSI = /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g
const GUTTER = /^\s*[│┃║]\s*/u
const BORDER_ONLY = /^\s*[╭╮╰╯─━┏┓┗┛┃│┌┐└┘├┤┬┴┼╌╍═║]+[\s╯╮╭─]*$/u
const TRAILING_TIMING = /\s{2,}\d+(?:\.\d+)?s\s*$/u
const PROMPT_CHROME = [
  /^\s*[▸❯✻✔◼▼▲◎●○◇◆※]/u,
  // peri's task board: a check/cross followed by a label, and its summary line.
  /^\s*[✓✗✘]\s+\S/u,
  /^\s*[\u2800-\u28ff]/u,
  /^\s*\d+\s*个(?:目标|任务)/u,
  /^\s*──{4,}/u,
  /\/: 命令/u,
  /Shift\+Enter/u,
  /Shift\+Tab/u,
  /按 Esc/u,
  /\bBypass\b/u,
  /^\s*MEM\b/u,
  /\bctx\b/u,
  /处理耗时/u,
  /^\s*复制\s*$/u,
  /^\s*继续\s*$/u,
  /^\s*Thought for [\d.]+s/u,
]
const MODE_LINE = /^\s*(?:[A-Za-z][\w-]*\s+·\s+)[^|]*\|/u

const splitLines = value => {
  const lines = String(value ?? '').replace(/\r\n?/gu, '\n').split('\n')
  // A trailing newline (a whole-screen read often has one) must not hide the
  // baseline as a prefix of the next screen.
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

const stripGutter = line => line.replace(ANSI, '').replace(GUTTER, '')

function isChrome(line) {
  if (line.trim() === '') return false
  if (BORDER_ONLY.test(line)) return true
  if (PROMPT_CHROME.some(pattern => pattern.test(line))) return true
  return MODE_LINE.test(line)
}

function trimBlankRuns(lines) {
  const out = []
  for (const line of lines) {
    if (line.trim() === '') {
      if (out.length === 0 || out[out.length - 1] === '') continue
      out.push('')
      continue
    }
    out.push(line)
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out.join('\n')
}

/** The TUI frame stripped line by line, keeping the prose inside it. */
export function cleanHerdrScreen(lines) {
  const out = []
  for (const raw of Array.isArray(lines) ? lines : []) {
    let line = stripGutter(raw)
    if (BORDER_ONLY.test(line)) continue
    line = line.replace(TRAILING_TIMING, '').replace(/\s+$/u, '')
    if (isChrome(line)) continue
    out.push(line)
  }
  return out
}

// The prompt is pasted into the TUI, so the screen usually echoes it before the
// reply. Drop those leading lines when they match what was sent.
function dropPromptEcho(lines, sent) {
  const wanted = splitLines(sent).map(line => line.trim()).filter(line => line !== '')
  if (wanted.length === 0) return lines
  const firstWanted = wanted[0]
  for (let start = 0; start < Math.min(lines.length, 4); start += 1) {
    const line = lines[start].trim()
    if (line === '' || (!firstWanted.startsWith(line) && !line.startsWith(firstWanted.slice(0, Math.min(24, firstWanted.length))))) continue
    let at = start
    let matched = 0
    while (at < lines.length && matched < wanted.length) {
      const current = lines[at].trim()
      if (current === '') { at += 1; continue }
      const want = wanted[matched]
      if (current === want || want.startsWith(current) || current.startsWith(want)) {
        matched += 1
        at += 1
        continue
      }
      break
    }
    if (matched === wanted.length || (matched >= 1 && matched >= Math.min(2, wanted.length))) return lines.slice(at)
  }
  return lines
}

function startsWithLines(all, prefix) {
  if (prefix.length === 0) return true
  if (prefix.length > all.length) return false
  for (let i = 0; i < prefix.length; i += 1) if (all[i] !== prefix[i]) return false
  return true
}

/**
 * The screen lines that appeared after the baseline: the baseline prefix, or the
 * longest suffix of it that still opens the new screen when the terminal scrolled.
 */
export function appendedScreenLines(baseline, current) {
  const base = Array.isArray(baseline) ? baseline : splitLines(baseline)
  const next = Array.isArray(current) ? current : splitLines(current)
  if (base.length === 0) return next
  if (startsWithLines(next, base)) return next.slice(base.length)
  const ceiling = Math.min(base.length - 1, MAX_SCROLL_OVERLAP_LINES)
  for (let skip = 1; skip <= ceiling; skip += 1) {
    if (next.length === 0 || base[skip] !== next[0]) continue
    if (startsWithLines(next, base.slice(skip))) return next.slice(base.length - skip)
  }
  let same = 0
  while (same < base.length && same < next.length && base[same] === next[same]) same += 1
  return next.slice(same)
}

/**
 * The screen lines after the most recent echo of the prompt. The TUI redraws its
 * viewport between reads, so the baseline can be gone by the time the turn ends;
 * the echo is the part of the new screen that is certainly this turn's.
 */
function afterPromptEcho(lines, sent) {
  const wanted = splitLines(sent).map(line => line.trim()).filter(line => line !== '')
  if (wanted.length === 0) return undefined
  const probe = wanted[0].slice(0, 40)
  if (probe.length < 6) return undefined
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    if (lines[at].includes(probe)) return lines.slice(at + 1)
  }
  return undefined
}

/**
 * The reply a turn left on the screen: the part after the baseline, with the TUI
 * frame, prompt echo and status chrome removed. A turn whose only new content was
 * chrome still answers with the raw new lines, minus the gutter.
 */
export function replyFromBaseline(baseline, current, sent = '') {
  const currentLines = Array.isArray(current) ? current : splitLines(current)
  // A full redraw hides where the baseline starts: anchor on this turn's prompt echo
  // first, and fall back to the baseline diff only when the echo is not on screen.
  const anchored = afterPromptEcho(currentLines, sent)
  const fresh = anchored !== undefined ? anchored : appendedScreenLines(Array.isArray(baseline) ? baseline : splitLines(baseline), currentLines)
  const cleaned = dropPromptEcho(cleanHerdrScreen(fresh), sent)
  const body = trimBlankRuns(cleaned)
  if (body !== '') return body
  return trimBlankRuns(fresh.map(line => stripGutter(line).replace(/\s+$/u, '')))
}

function chunkText(text) {
  if (text.length <= TEXT_CHUNK_CHARS) return [text]
  const chunks = []
  let rest = text
  while (rest.length > TEXT_CHUNK_CHARS) {
    let cut = rest.lastIndexOf('\n', TEXT_CHUNK_CHARS)
    if (cut <= 0) cut = TEXT_CHUNK_CHARS
    chunks.push(rest.slice(0, cut + (rest[cut] === '\n' ? 1 : 0)))
    rest = rest.slice(cut + (rest[cut] === '\n' ? 1 : 0))
  }
  if (rest !== '') chunks.push(rest)
  return chunks
}

const statusStateOf = (info) => {
  const status = info?.status
  if (typeof status === 'string') return status
  if (status !== null && typeof status === 'object') return textOf(status.state) || textOf(status.app)
  return ''
}

const turnOf = info => (Number.isInteger(info?.turn) ? info.turn : null)

// ---- the engine -----------------------------------------------------------------

export class HerdrEngine {
  constructor(route, spec, {
    findExecutable = findExecutableOnPath,
    command = HERDR_COMMAND,
    run = defaultHerdrRun,
    pollMs = DEFAULT_POLL_MS,
    turnTimeoutMs = DEFAULT_TURN_TIMEOUT_MS,
    heartbeatMs = DEFAULT_HEARTBEAT_MS,
    readLines = DEFAULT_READ_LINES,
    commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
    maxPromptChars = HERDR_MAX_PROMPT_CHARS,
  } = {}) {
    this.route = route
    this.spec = spec ?? {}
    this.findExecutable = findExecutable
    this.command = command
    this.run = run
    this.pollMs = positive(pollMs, DEFAULT_POLL_MS)
    this.turnTimeoutMs = positive(turnTimeoutMs, DEFAULT_TURN_TIMEOUT_MS)
    this.heartbeatMs = positive(heartbeatMs, DEFAULT_HEARTBEAT_MS)
    this.readLines = Math.max(0, Math.round(readLines))
    this.commandTimeoutMs = positive(commandTimeoutMs, DEFAULT_COMMAND_TIMEOUT_MS)
    this.maxPromptChars = positive(maxPromptChars, HERDR_MAX_PROMPT_CHARS)
    this.forkSupported = false
    this.sessions = new Map()
    this.tail = Promise.resolve()
    this.commandPath = undefined
  }

  binary() {
    if (this.commandPath === undefined) {
      let found
      try {
        found = this.findExecutable(this.command)
      } catch {
        found = undefined
      }
      this.commandPath = typeof found === 'string' && found !== '' ? found : this.command
    }
    return this.commandPath
  }

  async call(args, { signal } = {}) {
    const result = await this.run(this.binary(), args, { timeoutMs: this.commandTimeoutMs, signal })
    return jsonOf(result)
  }

  // A Herdr terminal runs whatever model its own agent was started on.
  async listModels() {
    return [{ id: 'default', name: 'CLI default' }]
  }

  // The adapter hands over the Bot's team instructions; a terminal agent already
  // runs on its own instructions, its own tools and its own memory, and those team
  // rules describe tools it does not have. Pasted in, they were read as the
  // request itself and ate the paste budget, so this engine drops them.
  open(dshSessionId) {
    let session = this.sessions.get(dshSessionId)
    if (session !== undefined && session.dead) session = undefined
    if (session === undefined) {
      session = new HerdrSession(this, dshSessionId)
      this.sessions.set(dshSessionId, session)
    }
    return session.attach()
  }

  prompt(session, blocks) {
    return session.enqueue(blocks)
  }

  // Herdr has no steering channel: a second message is queued until the running
  // turn finishes, then sent as the next prompt inside the same adapter turn.
  canSteer() {
    return false
  }

  toolRunning() {
    return false
  }

  cancel(session) {
    if (session === undefined || session.dead) return
    // A queued session is waiting behind another one; pressing the stop key would
    // interrupt that other turn, not this one.
    const active = session.state === 'running'
    session.stop()
    if (active) void this.interrupt().catch(() => {})
  }

  // The adapter closed the conversation, not the user: stop waiting, never press
  // the agent's stop key.
  abortSession(session) {
    session?.stop()
  }

  forget(dshSessionId, { expectedSession } = {}) {
    const session = this.sessions.get(String(dshSessionId))
    if (session === undefined) return
    if (expectedSession !== undefined && session !== expectedSession) return
    session.stop()
    session.dead = true
    this.sessions.delete(String(dshSessionId))
  }

  async close() {
    for (const session of this.sessions.values()) {
      session.stop()
      session.dead = true
    }
    this.sessions.clear()
  }

  /** The terminal's own stop key, with Escape as the fallback. Never kills it. */
  async interrupt(address = this.spec.address) {
    const bin = this.binary()
    const sent = await this.run(bin, ['interrupt', address], { timeoutMs: this.commandTimeoutMs })
    if (sent?.ok === true) return true
    const fallback = await this.run(bin, ['keys', address, 'esc'], { timeoutMs: this.commandTimeoutMs })
    return fallback?.ok === true
  }

  schedule(session, first) {
    this.tail = this.tail
      .then(() => session.drive(first), () => session.drive(first))
      .catch(error => session.fail(error))
  }

  /**
   * One `hc get`, plus the checks every turn starts with: the terminal is live,
   * its foreground program is an agent and not a bare shell, and it reports a
   * readable status. A terminal can be recycled after discovery, so this is
   * re-proved before a turn and again after `hc send --wait` instead of trusted
   * from `hc ls`.
   */
  async terminalInfo(address, signal) {
    let info
    try {
      info = await this.call(['get', '--json', address], { signal })
    } catch {
      throw terminalGone(address)
    }
    if (textOf(info?.state) !== 'live') throw terminalGone(address)
    const foreground = textOf(info?.foreground?.name).trim().toLowerCase()
    if (HERDR_SHELL_AGENTS.has(foreground)) {
      throw agentError(`Herdr terminal ${address} now runs a shell (${foreground}), not an agent; refusing to type into it.`, 'LOCAL_AGENT_EXIT')
    }
    if (info?.status === null || typeof info?.status !== 'object') {
      throw agentError(`Herdr terminal ${address} does not report a readable agent status.`, 'LOCAL_AGENT_EXIT')
    }
    return info
  }

  async waitIdle(address, signal) {
    const deadline = Date.now() + this.turnTimeoutMs
    for (;;) {
      if (signal.aborted) throw Object.assign(new Error('the turn was stopped'), { code: 'ABORTED' })
      if (Date.now() >= deadline) {
        throw agentError(`Herdr terminal ${address} is still working on another turn; this message was not sent.`, 'LOCAL_AGENT_EXIT')
      }
      await sleep(this.pollMs, signal)
      const info = await this.terminalInfo(address, signal)
      if (statusStateOf(info) !== STATUS_WORKING) return info
    }
  }

  async readText(address, signal) {
    try {
      const payload = await this.call(['read', '--json', '--lines', String(this.readLines), address], { signal })
      return textOf(payload?.text)
    } catch (error) {
      if (signal?.aborted) throw error
      throw terminalGone(address)
    }
  }

  async sendWait(address, text, timeoutSeconds, signal) {
    const result = await this.run(this.binary(), [
      'send', '--json', '--wait', '--timeout', String(timeoutSeconds), '--', address, text,
    ], {
      // hc owns the turn deadline; this only bounds a hung hc process.
      timeoutMs: this.turnTimeoutMs + this.commandTimeoutMs,
      signal,
    })
    if (result?.aborted === true || signal?.aborted) {
      throw Object.assign(new Error('the turn was stopped'), { code: 'ABORTED' })
    }
    if (result?.timedOut === true) throw this.timeoutError(address)
    if (result?.ok !== true) throw Object.assign(hcFailure(result), { code: 'LOCAL_AGENT_ERROR' })
    const raw = String(result.stdout ?? '').trim()
    if (raw === '') return {}
    try {
      return JSON.parse(raw)
    } catch {
      throw agentError('hc returned output that was not JSON.')
    }
  }

  timeoutError(address) {
    const minutes = Math.max(1, Math.round(this.turnTimeoutMs / 60_000))
    return agentError(`Herdr agent ${address} did not finish within ${minutes} minute${minutes === 1 ? '' : 's'}. It may still be working in its terminal; stop it there or send another message to check.`, 'LOCAL_AGENT_EXIT')
  }

  async runTurn(session, text) {
    const address = textOf(this.spec.address)
    if (address === '') throw agentError('This Bot is not attached to a Herdr terminal address any more.', 'LOCAL_AGENT_EXIT')
    // hc hands the whole text to the TUI in one paste; a length the terminal cuts
    // is refused here, so the agent never answers a truncated task. Code units
    // overcount an astral character, which errs on the safe side.
    if (text.length > this.maxPromptChars) {
      throw agentError(
        `This message is too long to paste into a Herdr terminal: ${text.length} characters, and terminal pastes are cut at ${HERDR_PASTE_LIMIT_CHARS}. DS Bot keeps a margin and sends at most ${this.maxPromptChars}, so nothing was sent — split the message into smaller ones.`,
        'LOCAL_AGENT_INVALID',
      )
    }
    const signal = session.begin()
    session.emit({ type: 'status', text: 'Working…' })
    let before = await this.terminalInfo(address, signal)
    if (statusStateOf(before) === STATUS_WORKING) {
      // The terminal is busy with someone else's turn: wait for it, or the reply
      // diff would read that turn's output as ours.
      session.emit({ type: 'status', text: 'Waiting for the terminal…' })
      before = await this.waitIdle(address, signal)
    }
    const baseline = await this.readText(address, signal)
    const timeoutSeconds = Math.max(1, Math.ceil(this.turnTimeoutMs / 1_000))
    // `hc send --wait` owns the wait. The timer is not a poll: it only keeps the
    // adapter's idle watchdog from treating a slow turn as a stuck one.
    const beats = setInterval(() => {
      if (!signal.aborted) session.emit({ type: 'status', text: 'Working…' })
    }, this.heartbeatMs)
    beats.unref?.()
    let waited
    try {
      waited = await this.sendWait(address, text, timeoutSeconds, signal)
    } finally {
      clearInterval(beats)
    }
    if (waited?.error !== null && typeof waited?.error === 'object') {
      throw agentError(textOf(waited.error.message) || 'hc send failed.')
    }
    if (waited?.started === false) throw didNotStart(address)
    // hc reports the turn's end in the send response; `working` here means its
    // `--timeout` elapsed before the turn ended.
    const state = textOf(waited?.wait?.status) || textOf(waited?.status)
    if (state === STATUS_WORKING) throw this.timeoutError(address)
    if (STATUS_ERRORS.has(state)) throw endedWithStatus(address, state)
    // One fresh get confirms the end (and that the terminal still exists), then
    // the screen diff becomes the reply.
    const info = await this.terminalInfo(address, signal)
    const afterState = statusStateOf(info)
    if (afterState === STATUS_WORKING) throw this.timeoutError(address)
    if (STATUS_ERRORS.has(afterState)) throw endedWithStatus(address, afterState)
    const after = await this.readText(address, signal)
    const reply = replyFromBaseline(baseline, after, text)
    if (reply.trim() !== '') {
      for (const chunk of chunkText(reply)) session.emit({ type: 'text', text: chunk })
      return
    }
    const advanced = turnOf(before) !== null && turnOf(info) !== null && turnOf(info) > turnOf(before)
    // A started turn that left no prose (or only chrome) ends quietly, as before.
    if (waited?.started === true || advanced) return
    throw didNotStart(address)
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('the turn was stopped'), { code: 'ABORTED' }))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    timer.unref?.()
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error('the turn was stopped'), { code: 'ABORTED' }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

class HerdrSession {
  constructor(engine, dshSessionId) {
    this.engine = engine
    this.dshSessionId = dshSessionId
    // The terminal address is this conversation's identity on the agent side; it
    // keeps the adapter from replaying the whole transcript after a host restart.
    this.cliSessionId = textOf(engine.spec?.address) || undefined
    this.events = []
    this.waiters = []
    this.dead = false
    this.state = 'idle'
    this.pending = []
    this.controller = null
    this.cancelled = false
  }

  next() {
    if (this.events.length > 0) return Promise.resolve(this.events.shift())
    if (this.dead) return new Promise(() => {})
    return new Promise(resolve => this.waiters.push(resolve))
  }

  emit(event) {
    if (this.dead) return
    const waiter = this.waiters.shift()
    if (waiter !== undefined) waiter(event)
    else this.events.push(event)
  }

  async attach() {
    if (this.dead) throw agentError('This Herdr terminal session was closed.', 'LOCAL_AGENT_EXIT')
    const engine = this.engine
    const address = textOf(engine.spec?.address)
    if (address === '') throw agentError('This Bot is not attached to a Herdr terminal address.', 'LOCAL_AGENT_EXIT')
    const info = await engine.terminalInfo(address)
    this.address = textOf(info?.address) || address
    return this
  }

  enqueue(blocks) {
    if (this.dead) return Promise.resolve()
    const text = promptTextOf(blocks)
    if (text.trim() === '') return Promise.resolve()
    if (this.state !== 'idle') {
      this.pending.push(text)
      return Promise.resolve()
    }
    this.cancelled = false
    this.state = 'queued'
    this.engine.schedule(this, text)
    return Promise.resolve()
  }

  begin() {
    this.controller?.abort()
    this.controller = new AbortController()
    return this.controller.signal
  }

  /** Stop waiting for this turn. The caller decides whether to press the stop key. */
  stop() {
    this.cancelled = true
    this.pending.length = 0
    this.controller?.abort()
  }

  async drive(first) {
    let text = first
    this.state = 'running'
    try {
      for (;;) {
        if (this.stopRequested()) break
        await this.engine.runTurn(this, text)
        if (this.stopRequested()) break
        if (this.pending.length === 0) break
        text = this.pending.splice(0).join('\n\n')
      }
      const stopped = this.stopRequested()
      this.state = 'idle'
      this.pending.length = 0
      if (!stopped) this.emit({ type: 'done', reason: 'stop' })
    } catch (error) {
      this.state = 'idle'
      this.pending.length = 0
      if (this.stopRequested() || error?.code === 'ABORTED') return
      this.emit({ type: 'error', error })
    }
  }

  fail(error) {
    this.state = 'idle'
    this.pending.length = 0
    if (!this.dead && error?.code !== 'ABORTED') this.emit({ type: 'error', error })
  }

  stopRequested() {
    return this.dead || this.cancelled
  }
}
