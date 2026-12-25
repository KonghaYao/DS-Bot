// Tiny Quest mode state shared by the lazy quest-mode module (RPC, archive
// helpers) and tests. Keeping the store separate lets those modules stay out of
// the first load.
const EMPTY_MODE = Object.freeze({ status: 'loading', on: false, busy: false, error: null })
const modeStates = new Map()
const modeListeners = new Set()

export function getQuestModeState(sessionId) {
  return modeStates.get(sessionId) ?? EMPTY_MODE
}

export function hasQuestModeState(sessionId) {
  return modeStates.has(sessionId)
}

export function setQuestModeState(sessionId, state) {
  modeStates.set(sessionId, state)
  for (const listener of Array.from(modeListeners)) {
    try { listener() } catch { /* a stale subscriber must not break the store */ }
  }
}

export function subscribeQuestMode(listener) {
  modeListeners.add(listener)
  return () => { modeListeners.delete(listener) }
}

export function resetQuestModeState() {
  modeStates.clear()
  modeListeners.clear()
}
