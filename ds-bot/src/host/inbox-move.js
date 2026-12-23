// Marks an inbox message id DS Bot itself is moving between inbox lists (part
// switch, wake reorder, Quest step promotion) while it is removed and reinserted,
// so `agent/inbox/discarded` listeners do not mistake the move for a cancel.
export function installInboxMove(rt) {
  if (typeof rt.withMovingInboxMessage === 'function') return
  const moving = new Set()
  rt.withMovingInboxMessage = (message, run) => {
    const id = typeof message === 'string' ? message : message?.id
    if (id === undefined) return run()
    moving.add(id)
    try {
      return run()
    } finally {
      moving.delete(id)
    }
  }
  rt.isMovingInboxMessage = id => id !== undefined && moving.has(id)
}
