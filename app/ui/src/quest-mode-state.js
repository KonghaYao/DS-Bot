// Tiny eager-side Quest mode state. The RPC, archive and button code live in the
// lazy quest-mode / quest-mode-button chunks; Chat only needs to read the
// current switch value without pulling those modules into the first load.
import { useSyncExternalStore } from 'react'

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

export function useQuestModeState(sessionId) {
  return useSyncExternalStore(
    subscribeQuestMode,
    () => getQuestModeState(sessionId),
    () => getQuestModeState(sessionId),
  )
}
