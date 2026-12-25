// Desktop-only lazy wrapper for queue-dock.js (~13 KB): only downloads when queued rows exist.
import { createElement as h, Suspense, useRef } from 'react'
import { createChunkLoader, createRetryableLazy } from '../retryable-lazy.js'

const OWN_QUEUE_KINDS = new Set(['user', 'schedule', 'user-question-reply'])
const EMPTY_ROWS = Object.freeze([])

export const queueRowText = content => (Array.isArray(content)
  ? content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('')
  : '')

const isRowHidden = (row, ids) => Boolean(
  ids && row && ((typeof row.id === 'string' && ids.has(row.id)) || (row.source?.rpcId && ids.has(row.source.rpcId))),
)

const loadMod = createChunkLoader(
  () => import('../queue-dock.js'),
  /\/queue-dock(?:-[^/?#]+)?\.js(?:$|[?#])/i,
)
const LazyDesktopQueueDock = createRetryableLazy(loadMod, m => m.DesktopQueueDock)

export function DesktopQueueDock(props) {
  const everActiveRef = useRef(false)
  const { sessionId, useSessionQueues, pendingQueue = EMPTY_ROWS, hiddenQueueIds = null, actions, classic = false } = props
  const hasQueued = useSessionQueues?.(map => {
    const rows = map?.[sessionId]
    return Array.isArray(rows) && rows.some(row => row && typeof row.id === 'string' && OWN_QUEUE_KINDS.has(row.source?.kind) && !isRowHidden(row, hiddenQueueIds))
  }) ?? false
  // The same lazy chunk also carries the desktop Task chain dock, which appears
  // above the composer for team chats (including Quest) even with an empty queue;
  // Classic and action-less embeddings keep the queue-only gate.
  const canTaskChain = !classic && typeof actions?.openTaskChain === 'function'
  if (hasQueued || pendingQueue.length > 0 || canTaskChain) everActiveRef.current = true
  if (!everActiveRef.current) return null
  return h(Suspense, { fallback: null }, h(LazyDesktopQueueDock, props))
}
