function source(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set(next) {
      if (Object.is(next, value)) return
      value = next
      for (const listener of listeners) listener()
    },
  }
}

export function createClassicSessionData(sessionId) {
  const stats = source(null)
  const cursor = source(null)
  return {
    stats,
    cursor,
    setCursor: cursor.set,
    onStats(event) {
      if (event === null) {
        stats.set(null)
        return
      }
      if (event?.sessionId !== sessionId || !Number.isSafeInteger(event.asOfSeq) || !event.values) return
      const { kind, asOfSeq, values } = event
      const previous = stats.getSnapshot()
      if (kind === 'snapshot') stats.set({ asOfSeq, values })
      if (kind === 'delta' && previous && asOfSeq > previous.asOfSeq) {
        stats.set({ asOfSeq, values: { ...previous.values, ...values } })
      }
    },
  }
}
