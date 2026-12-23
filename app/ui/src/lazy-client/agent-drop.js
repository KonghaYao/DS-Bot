// Parsed on demand the first time an agent row is dropped on Chat, keeping the
// drag payload protocol, conversation validation, and composer fallback out of
// the eager bundle.
export function dropAgent(raw, room, bot, insertTextRef, feed, sessionId) {
  let payload
  try { payload = JSON.parse(raw) } catch { return }
  const id = payload?.id
  const name = payload?.name
  if (typeof id !== 'string' || typeof name !== 'string' || name === '') return
  if (room) {
    if (!Array.isArray(room.members) || !room.members.includes(id)) return
  } else if (!bot || bot.id === id) return
  const text = `@${name} `
  try { if (insertTextRef.current?.(text) === true) return } catch { /* fall back to the composer feed */ }
  feed?.emit?.('insert-file-mention', { sessionId, text })
}
