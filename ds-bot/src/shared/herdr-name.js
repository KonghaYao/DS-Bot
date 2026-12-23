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

// `<terminal> · <harness>`: the terminal is the unique handle, so it is kept whole
// (as far as the budget allows) and a long harness name is what gets cut.
function autoBaseName(agent) {
  const address = cleanNamePart(agent?.address)
  const terminal = herdrTerminalOf(address)
  if (terminal === '') return 'herdr'
  const harness = harnessOf(agent, address, terminal)
  const maxTerminal = HERDR_NAME_BASE_MAX - HERDR_NAME_SEP.length - 1
  const shortTerminal = terminal.slice(0, Math.max(1, maxTerminal))
  const room = HERDR_NAME_BASE_MAX - shortTerminal.length - HERDR_NAME_SEP.length
  const shortHarness = harness.slice(0, Math.max(1, room))
  const base = `${shortTerminal}${HERDR_NAME_SEP}${shortHarness}`.slice(0, HERDR_NAME_BASE_MAX)
  if (nameProblem(base) === undefined) return base
  return `${shortTerminal}${HERDR_NAME_SEP}herdr`.slice(0, HERDR_NAME_BASE_MAX)
}

/**
 * The name a herdr terminal gives its new Bot: the terminal's own segment, then the
 * agent harness it runs, so the name reads as the terminal first without the machine
 * prefix.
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

/** Both old automatic base names (full address, then terminal-only), deduplicated. */
export function herdrLegacyBaseNames(agent) {
  const address = cleanNamePart(agent?.address)
  const names = []
  for (const handle of [address, herdrTerminalOf(address)]) {
    const base = legacyBaseFor(agent, handle)
    if (!names.includes(base)) names.push(base)
  }
  return names
}

/** The first old automatic base name (the full-address shape), kept for compatibility. */
export function herdrLegacyBaseName(agent) {
  return herdrLegacyBaseNames(agent)[0]
}
