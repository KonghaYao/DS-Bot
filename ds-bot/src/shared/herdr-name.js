// The name a herdr terminal gives its Bot, shared by the Create Bot form and the
// host's herdr sync so both pick the same name for a terminal.
import { nameProblem } from './mentions.js'

// The Name input takes 40 characters; leave room for the " 2"…" 999" freshBotName adds
// when the name is taken.
const HERDR_NAME_MAX = 40
const HERDR_NAME_BASE_MAX = HERDR_NAME_MAX - 4
const HERDR_NAME_SEP = ' · '

const cleanNamePart = value => String(value ?? '').replace(/[@`\r\n]/g, '').replace(/\s+/g, ' ').trim()

function freshBotName(roster, base = 'New Bot') {
  const taken = new Set((roster?.bots ?? []).map(bot => String(bot?.name ?? '').toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  let index = 2
  while (taken.has(`${base.toLowerCase()} ${index}`)) index += 1
  return `${base} ${index}`
}

/**
 * The terminal segment of a herdr address: `pclab2/t2d` is terminal `t2d` on machine
 * `pclab2`, while a local address like `t4` stays as it is.
 */
export function herdrTerminalOf(address) {
  const text = cleanNamePart(address)
  const at = text.lastIndexOf('/')
  return at === -1 ? text : text.slice(at + 1)
}

function harnessOf(agent, address, terminal) {
  const segments = cleanNamePart(agent?.name).split(/\s*·\s*/u)
  const agentName = cleanNamePart(segments[segments.length - 1])
  // A name without its own agent segment, or one that would repeat the terminal,
  // stands in with herdr instead.
  if (agentName === '' || agentName === address || agentName === terminal) return 'herdr'
  return agentName
}

/**
 * Split a herdr `where` label (`code / 2`, `~ / 1`, `cos-infer / cos infer`) into
 * its space and tab parts. Anything else (empty, no ` / `, or one empty side) is
 * not usable as a name prefix.
 */
export function whereParts(where) {
  const text = cleanNamePart(where)
  if (text === '') return null
  const at = text.indexOf(' / ')
  if (at === -1) return null
  const space = cleanNamePart(text.slice(0, at))
  const tab = cleanNamePart(text.slice(at + 3))
  if (space === '' || tab === '') return null
  return { space, tab }
}

// `<terminal> · <harness>`: the terminal is the unique handle, so it is kept whole
// (as far as the budget allows) and a long harness name is what gets cut.
function terminalFirstBase(terminal, harness) {
  if (terminal === '') return 'herdr'
  const maxTerminal = HERDR_NAME_BASE_MAX - HERDR_NAME_SEP.length - 1
  const shortTerminal = terminal.slice(0, Math.max(1, maxTerminal))
  const room = HERDR_NAME_BASE_MAX - shortTerminal.length - HERDR_NAME_SEP.length
  const shortHarness = harness.slice(0, Math.max(1, room))
  const base = `${shortTerminal}${HERDR_NAME_SEP}${shortHarness}`.slice(0, HERDR_NAME_BASE_MAX)
  if (nameProblem(base) === undefined) return base
  return `${shortTerminal}${HERDR_NAME_SEP}herdr`.slice(0, HERDR_NAME_BASE_MAX)
}

// `<space> <tab> · <harness>`: the herdr where label names the place, and the
// whole prefix is kept while a long harness name is cut.
function prefixedBase(prefix, harness) {
  const cleanPrefix = cleanNamePart(prefix)
  if (cleanPrefix === '') return 'herdr'
  const maxPrefix = HERDR_NAME_BASE_MAX - HERDR_NAME_SEP.length - 1
  const shortPrefix = cleanPrefix.slice(0, Math.max(1, maxPrefix))
  const room = HERDR_NAME_BASE_MAX - shortPrefix.length - HERDR_NAME_SEP.length
  const shortHarness = (cleanNamePart(harness) || 'herdr').slice(0, Math.max(1, room))
  const base = `${shortPrefix}${HERDR_NAME_SEP}${shortHarness}`.slice(0, HERDR_NAME_BASE_MAX)
  if (nameProblem(base) === undefined) return base
  const fallback = `${shortPrefix}${HERDR_NAME_SEP}herdr`.slice(0, HERDR_NAME_BASE_MAX)
  return nameProblem(fallback) === undefined ? fallback : 'herdr'
}

function autoBaseName(agent) {
  const address = cleanNamePart(agent?.address)
  const terminal = herdrTerminalOf(address)
  const harness = harnessOf(agent, address, terminal)
  const parts = whereParts(agent?.where)
  if (parts !== null) return prefixedBase(`${parts.space} ${parts.tab}`, harness)
  return terminalFirstBase(terminal, harness)
}

/**
 * The name a herdr terminal gives its new Bot: the terminal's `where` label when it
 * can be parsed (`code 2 · peri`), otherwise the terminal's own segment, then the
 * agent harness it runs (`t4y · peri`), without the machine prefix.
 */
export function herdrBotName(roster, agent) {
  return freshBotName(roster, autoBaseName(agent))
}

// Older automatic names used the opposite order (`<harness> · <handle>`), with the
// full address first and then only the terminal segment. Reproduce those exact rules
// so the sync can tell an old automatic name from a name the user chose.
function legacyBaseFor(agent, handle) {
  const address = cleanNamePart(agent?.address)
  const segments = cleanNamePart(agent?.name).split(/\s*·\s*/u)
  const agentName = cleanNamePart(segments[segments.length - 1])
  const label = agentName === '' || agentName === address ? 'herdr' : agentName
  const room = handle === '' ? HERDR_NAME_BASE_MAX : HERDR_NAME_BASE_MAX - HERDR_NAME_SEP.length - handle.length
  const shortLabel = label.slice(0, Math.max(1, room))
  const base = (handle === '' ? shortLabel : `${shortLabel}${HERDR_NAME_SEP}${handle}`).slice(0, HERDR_NAME_BASE_MAX)
  return nameProblem(base) === undefined
    ? base
    : (handle === '' ? 'herdr' : `herdr${HERDR_NAME_SEP}${handle}`).slice(0, HERDR_NAME_BASE_MAX)
}

/**
 * Every older automatic base name, in order: the two harness-first shapes (full
 * address, then terminal-only) and the terminal-first shape before `where` became
 * the prefix, deduplicated.
 */
export function herdrLegacyBaseNames(agent) {
  const address = cleanNamePart(agent?.address)
  const terminal = herdrTerminalOf(address)
  const names = []
  for (const handle of [address, terminal]) {
    const base = legacyBaseFor(agent, handle)
    if (!names.includes(base)) names.push(base)
  }
  const terminalFirst = terminalFirstBase(terminal, harnessOf(agent, address, terminal))
  if (!names.includes(terminalFirst)) names.push(terminalFirst)
  return names
}

/** The first old automatic base name (the full-address shape), kept for compatibility. */
export function herdrLegacyBaseName(agent) {
  return herdrLegacyBaseNames(agent)[0]
}
