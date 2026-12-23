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
 * The name a herdr terminal gives its new Bot: the agent it runs, then the terminal's
 * address, so two terminals of one agent do not start with the same name.
 */
export function herdrBotName(roster, agent) {
  const address = cleanNamePart(agent?.address)
  const segments = cleanNamePart(agent?.name).split(/\s*·\s*/u)
  const agentName = cleanNamePart(segments[segments.length - 1])
  // A name that is only "Herdr · <address>" would repeat the address: herdr stands in.
  const label = agentName === '' || agentName === address ? 'herdr' : agentName
  // The address is the unique handle, so a long agent name is what gets cut.
  const room = address === '' ? HERDR_NAME_BASE_MAX : HERDR_NAME_BASE_MAX - HERDR_NAME_SEP.length - address.length
  const shortLabel = label.slice(0, Math.max(1, room))
  const base = (address === '' ? shortLabel : `${shortLabel}${HERDR_NAME_SEP}${address}`).slice(0, HERDR_NAME_BASE_MAX)
  // A lone mention word ("everyone") is refused as a Bot name even when an agent is called that.
  const safe = nameProblem(base) === undefined
    ? base
    : (address === '' ? 'herdr' : `herdr${HERDR_NAME_SEP}${address}`).slice(0, HERDR_NAME_BASE_MAX)
  return freshBotName(roster, safe)
}
