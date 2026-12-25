// Live terminal status for the Herdr (Servers) rows, pushed from the host's
// read-only `herdr-live` endpoint and polled silently. Loaded only when the sidebar
// first subscribes, so the polling and mapping stay out of the eager bundle.
import { call } from './api.js'

export const HERDR_LIVE_POLL_MS = 5000
const ALERT_STATUSES = new Set(['blocked', 'error', 'failed', 'cancelled', 'canceled'])

/** Map a herdr terminal status to a sidebar status kind. */
export function herdrStatusKind(status) {
  const text = typeof status === 'string' ? status.trim().toLowerCase() : ''
  if (text === 'working') return 'working'
  if (ALERT_STATUSES.has(text)) return 'alert'
  return 'idle'
}

// Numeric kinds keep the eager lookup and comparisons tiny: 0 alert, 1 working, 2 idle.
const kindRank = kind => (kind === 'alert' ? 0 : kind === 'working' ? 1 : 2)

/**
 * Flatten `herdr-live` terminals into a lookup by route and address, so a Herdr Bot
 * can match whichever it carries. Missing/offline terminals simply have no key (idle).
 */
export function normalizeHerdrLive(value) {
  const out = {}
  for (const terminal of Array.isArray(value?.terminals) ? value.terminals : []) {
    const rank = kindRank(herdrStatusKind(terminal?.status))
    for (const key of [terminal?.route, terminal?.address]) {
      const text = typeof key === 'string' ? key.trim() : ''
      if (text !== '') out[text] = rank
    }
  }
  return out
}

/** Read live terminal status through the host's `herdr-live` endpoint. */
export async function fetchHerdrLive(signal, callImpl = call) {
  return normalizeHerdrLive(await callImpl('herdr-live', undefined, signal))
}

/**
 * Poll `herdr-live` while subscribed: 5s timer, pause and abort while the page is
 * hidden, resume on visible, keep the last snapshot on any failure, and clean up on
 * unsubscribe. An absent endpoint (host not restarted yet) degrades to an empty map.
 */
export function watchHerdrLive(listener, options = {}) {
  const fetchLive = options.fetchLive ?? fetchHerdrLive
  const intervalMs = options.intervalMs ?? HERDR_LIVE_POLL_MS
  const doc = options.document ?? (typeof document === 'undefined' ? null : document)
  const setTimer = options.setInterval ?? (typeof setInterval === 'function' ? setInterval : null)
  const clearTimer = options.clearInterval ?? (typeof clearInterval === 'function' ? clearInterval : null)
  const Abort = options.AbortController ?? (typeof AbortController === 'function' ? AbortController : null)
  let stopped = false
  let loading = false
  let controller = null
  let timer = null
  let generation = 0
  let current = {}
  const refresh = async () => {
    if (stopped || loading || doc?.hidden === true) return
    loading = true
    const own = ++generation
    const ctrl = Abort ? new Abort() : null
    controller = ctrl
    try {
      const next = await fetchLive(ctrl?.signal)
      if (stopped || own !== generation) return
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        current = next
        listener(current)
      }
    } catch {
      // Endpoint absent or temporarily failing: keep the last snapshot.
    } finally {
      if (own === generation) {
        loading = false
        controller = null
      }
    }
  }
  const onVisibility = () => {
    if (stopped) return
    if (doc?.hidden === true) {
      generation += 1
      loading = false
      controller?.abort?.()
      controller = null
    } else {
      void refresh()
    }
  }
  if (typeof doc?.addEventListener === 'function') doc.addEventListener('visibilitychange', onVisibility)
  if (setTimer) timer = setTimer(() => { if (doc?.hidden !== true) void refresh() }, intervalMs)
  void refresh()
  return () => {
    if (stopped) return
    stopped = true
    generation += 1
    loading = false
    controller?.abort?.()
    controller = null
    if (timer !== null && clearTimer) clearTimer(timer)
    if (typeof doc?.removeEventListener === 'function') doc.removeEventListener('visibilitychange', onVisibility)
  }
}
