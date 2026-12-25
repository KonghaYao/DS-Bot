// Desktop Task chain dock above the composer: the Board's claimed root chains,
// two-state collapsible with localStorage persistence, read from the Board
// plugin's same-origin read route. Clicking a row opens the right-hand Task chain
// side app on that task and asks it to locate it.
import { createElement as h, useEffect, useId, useState } from 'react'
import { ChevronRightIcon } from '../../../ds-bot/src/client/icons.js'
import { t } from '../../../ds-bot/src/client/i18n.js'
import { TaskChainIcon } from '../../../ds-bot/src/client/side-app-icons.js'
import { requestTaskChainFocus } from '../../../ds-bot/src/client/task-chain-focus.js'
import { fetchBoardTasks } from '../../../ds-bot/src/client/board-tasks-fetch.js'
import { buildTaskChain, groupTaskChains, normalizeBoardTasks } from '../../../ds-bot/src/shared/board-tasks.js'

export const TASK_CHAIN_DOCK_POLL_MS = 5000
export const TASK_CHAIN_DOCK_COLLAPSED_KEY = 'dsb.task-chain-dock.collapsed.v1'

/** The Board's claimed root chains, in the Task chain side app's claimed-group order. */
export function claimedTaskChains(rows) {
  const chain = buildTaskChain(normalizeBoardTasks(rows))
  const group = groupTaskChains(chain.chains).find(entry => entry.key === 'claimed')
  return group ? group.chains : []
}

function readCollapsed() {
  try {
    return globalThis.localStorage?.getItem(TASK_CHAIN_DOCK_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

function writeCollapsed(collapsed) {
  try {
    globalThis.localStorage?.setItem(TASK_CHAIN_DOCK_COLLAPSED_KEY, collapsed ? '1' : '0')
  } catch { /* storage unavailable */ }
}

const followingLabelOf = descendants => (descendants > 0
  ? (descendants === 1 ? t('1 following task') : t('{count} following tasks', { count: descendants }))
  : '')

export function TaskChainDock({ sessionId, actions, pollMs = TASK_CHAIN_DOCK_POLL_MS }) {
  const [chains, setChains] = useState([])
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const listId = useId()
  // Only poll where the host can actually open the right-hand Task chain; views
  // without that action (Classic, embedded previews, focused unit tests) stay quiet.
  const canOpen = typeof actions?.openTaskChain === 'function'

  useEffect(() => {
    if (!canOpen) return undefined
    let disposed = false
    let generation = 0
    let running = false
    let controller = null
    const load = () => {
      if (disposed || running) return
      if (typeof document !== 'undefined' && document?.hidden) return
      running = true
      const own = ++generation
      controller = typeof AbortController === 'function' ? new AbortController() : null
      const signal = controller?.signal
      const current = () => !disposed && own === generation && signal?.aborted !== true
      fetchBoardTasks(signal).then(
        (rows) => { if (current()) setChains(claimedTaskChains(rows)) },
        () => { /* keep the last claimed chains on failure */ },
      ).finally(() => {
        if (own === generation) { running = false; controller = null }
      })
    }
    const abortCurrent = () => {
      generation += 1
      controller?.abort()
      controller = null
      running = false
    }
    const onVisibility = () => {
      if (disposed) return
      if (document?.hidden) abortCurrent()
      else load()
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    const timer = typeof setInterval === 'function'
      ? setInterval(() => { if (typeof document === 'undefined' || !document.hidden) load() }, pollMs)
      : null
    load()
    return () => {
      disposed = true
      generation += 1
      controller?.abort()
      controller = null
      if (timer !== null) clearInterval(timer)
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [pollMs, canOpen])

  if (chains.length === 0) return null

  const toggle = () => setCollapsed((previous) => {
    const next = !previous
    writeCollapsed(next)
    return next
  })
  const openTask = (taskId) => {
    actions?.openTaskChain?.(taskId, sessionId)
    requestTaskChainFocus(taskId)
  }

  return h('div', { className: 'bt-tcd', 'data-task-chain-dock': '' },
    h('div', { className: 'bt-tcd-panel' },
      h('button', {
        type: 'button',
        className: 'bt-tcd-head',
        'aria-controls': listId,
        'aria-expanded': !collapsed,
        onClick: toggle,
      },
        h('span', { className: 'bt-tcd-chev', 'aria-hidden': true }, h(ChevronRightIcon)),
        h('span', { className: 'bt-tcd-lead', 'aria-hidden': true }, h(TaskChainIcon)),
        h('span', { className: 'bt-tcd-title' }, t('Task chain')),
        h('span', { className: 'bt-tcd-count' }, t('Claimed {count}', { count: chains.length }))),
      h('ul', { id: listId, className: 'bt-tcd-list', hidden: collapsed },
        chains.map(({ rootId, root, descendants }) => {
          const title = root.title || `#${root.id}`
          const following = followingLabelOf(descendants)
          return h('li', { key: rootId, className: 'bt-tcd-row', 'data-task-id': root.id },
            h('button', {
              type: 'button',
              className: 'bt-tcd-row-hit',
              title: root.text || title,
              'aria-label': `${t('Task {id}: {title}', { id: `#${root.id}`, title })} · ${t('Claimed')}`,
              onClick: () => openTask(root.id),
            },
              h('span', { className: 'bt-tcd-id' }, `${t('Task')} #${root.id}`),
              h('span', { className: 'bt-tcd-row-title' }, title),
              root.assignee !== '' || following !== ''
                ? h('span', { className: 'bt-tcd-row-meta' },
                    root.assignee !== '' ? h('span', { className: 'bt-tcd-assignee' }, `@${root.assignee}`) : null,
                    following !== '' ? h('span', { className: 'bt-tcd-following' }, following) : null)
                : null))
        })))
  )
}
