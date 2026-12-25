// Board task assignees resolve to a Team Bot by its name, id or handle.
const normalize = value => String(value ?? '').trim().replace(/^@+/, '').replace(/\s+/g, ' ').toLowerCase()
const MATCH_FIELDS = ['name', 'id', 'handle']

/** The normalized key an assignee or Bot identity matches on. */
export function assigneeKey(value) {
  return normalize(value)
}

/** The roster Bot named by an assignee, or null when no Bot matches. */
export function assigneeBotOf(assignee, roster) {
  const key = normalize(assignee)
  if (key === '') return null
  const listed = Array.isArray(roster?.bots) ? roster.bots : []
  const bots = listed.length > 0 ? listed : [...new Set(Object.values(roster?.byId ?? {}))]
  for (const field of MATCH_FIELDS) {
    for (const bot of bots) {
      if (bot && typeof bot === 'object' && typeof bot[field] === 'string' && normalize(bot[field]) === key) return bot
    }
  }
  return null
}
