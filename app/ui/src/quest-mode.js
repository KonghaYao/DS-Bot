// Quest mode's per-session switch, kept in sync with the merged ds-bot/quest host
// plugin through its same-origin `/quest/rpc` route. Both the chat header toggle and
// the Quest view subscribe to this store, so one RPC answers both.
import { useEffect, useSyncExternalStore } from 'react'
import {
  getQuestModeState,
  hasQuestModeState,
  resetQuestModeState,
  setQuestModeState,
  subscribeQuestMode,
} from './quest-mode-state.js'

export { getQuestModeState } from './quest-mode-state.js'

const RPC_PATH = 'quest/rpc'
const ARCHIVE_STORAGE_KEY = 'dsh-quest:archived-quests:v1'
const QUEST_ID_RE = /^q_[0-9a-f]{8}$/iu

const modeRequests = new Map()
const putModeState = setQuestModeState

/** Same-origin RPC to the host plugin's `/quest/rpc` route. */
export async function questRpc(method, args = {}, fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== 'function') throw new Error('Quest RPC is unavailable in this window')
  const response = await fetchImpl(RPC_PATH, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method, args: args ?? {} }),
  })
  let payload = null
  if (typeof response?.json === 'function') payload = await response.json().catch(() => null)
  if (!payload || payload.ok !== true) {
    const error = new Error(payload?.error?.message || `Quest RPC failed (${response?.status ?? 'no response'})`)
    error.code = payload?.error?.code
    throw error
  }
  return payload.value
}

export function refreshQuestMode(sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return Promise.resolve(getQuestModeState(sessionId))
  const existing = modeRequests.get(sessionId)
  if (existing !== undefined) return existing
  const previous = getQuestModeState(sessionId)
  putModeState(sessionId, previous.status === 'ready'
    ? { ...previous, busy: true, error: null }
    : { status: 'loading', on: previous.on, busy: false, error: null })
  const request = questRpc('state', { sessionId })
    .then((value) => {
      const next = { status: 'ready', on: value?.on === true, busy: false, error: null }
      putModeState(sessionId, next)
      return next
    })
    .catch((error) => {
      const message = String(error?.message ?? error)
      const next = { status: 'error', on: previous.on, busy: false, error: message }
      putModeState(sessionId, next)
      throw error
    })
    .finally(() => {
      modeRequests.delete(sessionId)
    })
  modeRequests.set(sessionId, request)
  return request
}

export function ensureQuestMode(sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return
  if (hasQuestModeState(sessionId) || modeRequests.has(sessionId)) return
  putModeState(sessionId, { status: 'loading', on: false, busy: false, error: null })
  void refreshQuestMode(sessionId).catch(() => undefined)
}

export function setQuestMode(sessionId, on) {
  if (typeof sessionId !== 'string' || sessionId === '') return Promise.reject(new Error('A session is required'))
  const existing = modeRequests.get(sessionId)
  if (existing !== undefined) return existing
  const previous = getQuestModeState(sessionId)
  putModeState(sessionId, { ...previous, busy: true, error: null })
  const request = questRpc('setMode', { sessionId, on })
    .then((value) => {
      const next = { status: 'ready', on: value?.on === true, busy: false, error: null }
      putModeState(sessionId, next)
      return next
    })
    .catch((error) => {
      putModeState(sessionId, { ...previous, busy: false, error: String(error?.message ?? error) })
      throw error
    })
    .finally(() => {
      modeRequests.delete(sessionId)
    })
  modeRequests.set(sessionId, request)
  return request
}

/** Tell the host which quest a quote inserted from a Quest header belongs to. */
export function reportQuestQuote(sessionId, text, questId) {
  if (typeof sessionId !== 'string' || sessionId === '' || typeof text !== 'string' || text.trim() === '') return Promise.resolve()
  if (typeof questId !== 'string' || !QUEST_ID_RE.test(questId)) return Promise.resolve()
  return questRpc('quoteInserted', { sessionId, text, questId }).catch(() => undefined)
}

/** Per-session switch shared by the header toggle and the Quest view. */
export function useQuestMode(sessionId, enabled = true) {
  const state = useSyncExternalStore(
    subscribeQuestMode,
    () => getQuestModeState(sessionId),
    () => getQuestModeState(sessionId),
  )
  useEffect(() => {
    if (enabled) ensureQuestMode(sessionId)
  }, [sessionId, enabled])
  return state
}

function archiveStorage() {
  try {
    const win = typeof globalThis.window === 'object' && globalThis.window !== null ? globalThis.window : null
    if (win !== null) return win.localStorage ?? null
    // Non-window environments (tests) may still provide a plain storage object.
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    if (descriptor !== undefined && 'value' in descriptor) return descriptor.value ?? null
    return null
  } catch {
    return null
  }
}

/** Archived quest ids for one session, stored browser-locally like the plugin's. */
export function readArchivedQuests(sessionId) {
  const storage = archiveStorage()
  if (!storage) return []
  try {
    const raw = storage.getItem(ARCHIVE_STORAGE_KEY)
    if (raw === null) return []
    const parsed = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return []
    const value = parsed[sessionId]
    if (!Array.isArray(value)) return []
    return [...new Set(value.filter(id => typeof id === 'string' && id !== ''))]
  } catch {
    return []
  }
}

export function writeArchivedQuests(sessionId, archived) {
  const storage = archiveStorage()
  if (!storage) return
  try {
    const raw = storage.getItem(ARCHIVE_STORAGE_KEY)
    let parsed = {}
    if (raw !== null) {
      const value = JSON.parse(raw)
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) parsed = value
    }
    const list = [...archived].filter(id => typeof id === 'string' && id !== '')
    if (list.length === 0) delete parsed[sessionId]
    else parsed[sessionId] = list
    storage.setItem(ARCHIVE_STORAGE_KEY, JSON.stringify(parsed))
  } catch {
    // Archive state remains in memory when localStorage is unavailable.
  }
}

/** Test hook: drop cached mode state and in-flight requests. */
export function resetQuestModeStore() {
  resetQuestModeState()
  modeRequests.clear()
}
