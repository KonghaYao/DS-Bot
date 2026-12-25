// A locate request from the chat's Task chain dock to the right-hand Task chain
// Side App. Each request carries a fresh sequence so clicking the same task
// again is observable; consuming clears a request once applied, so reopening
// the panel later does not replay an old locate.
let seq = 0
let pending = null
const listeners = new Set()

export function requestTaskChainFocus(taskId) {
  const id = taskId === null || taskId === undefined ? '' : String(taskId).trim()
  if (id === '') return null
  pending = { taskId: id, seq: ++seq }
  for (const listener of Array.from(listeners)) listener(pending)
  return pending
}

export function peekTaskChainFocus() {
  return pending
}

export function consumeTaskChainFocus(seqValue) {
  if (pending !== null && pending.seq === seqValue) pending = null
}

export function subscribeTaskChainFocus(listener) {
  if (typeof listener !== 'function') return () => {}
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function resetTaskChainFocusForTests() {
  seq = 0
  pending = null
  listeners.clear()
}
