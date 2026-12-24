// Task chain Side App: read-only roots with a flat collapsible list of descendants.
// It reads the Board plugin's same-origin read route and expands task details inline.
import { createElement as h, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { dateLocale, t } from './i18n.js'
import { ChevronRightIcon, RefreshIcon } from './icons.js'
import { TaskChainIcon } from './side-app-icons.js'
import { buildTaskChain, normalizeBoardTasks } from '../shared/board-tasks.js'

export const BOARD_TASKS_ROUTE = 'api/rs-board.read'
export const BOARD_TASKS_LIMIT = 200
export const BOARD_TASKS_MAX_PAGES = 10
export const BOARD_TASKS_MAX_ROWS = 2000
export const BOARD_TASKS_POLL_MS = 5000

const TASK_STATE_KEY = {
  ready: 'Ready',
  waiting: 'Waiting',
  claimed: 'Claimed',
  blocked: 'Blocked',
  completed: 'Completed',
  failed: 'Failed',
  canceled: 'Canceled',
}

const stateKeyOf = (state) => {
  const key = String(state ?? '').trim().toLowerCase()
  return Object.hasOwn(TASK_STATE_KEY, key) ? key : ''
}
const stateLabelOf = (state) => {
  const key = stateKeyOf(state)
  if (key !== '') return t(TASK_STATE_KEY[key])
  return String(state ?? '').trim() || t('Ready')
}

function errorMessageOf(error) {
  if (error && typeof error.message === 'string' && error.message.trim() !== '') return error.message.trim()
  return String(error ?? 'Request failed')
}

function formatWhen(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  try {
    return new Intl.DateTimeFormat(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(ms)
  } catch {
    try { return new Date(ms).toISOString() } catch { return '' }
  }
}

/** Read every page of Board tasks (up to 10 pages / 2000 rows) from the Board plugin. */
export async function fetchBoardTasks(signal) {
  if (typeof fetch !== 'function') throw new Error('fetch is unavailable')
  const rows = []
  const seen = new Set()
  let cursor = null
  for (let page = 0; page < BOARD_TASKS_MAX_PAGES; page += 1) {
    const params = new URLSearchParams({ view: 'tasks', state: 'all', limit: String(BOARD_TASKS_LIMIT) })
    if (cursor !== null) params.set('cursor', cursor)
    const response = await fetch(`${BOARD_TASKS_ROUTE}?${params}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal,
    })
    if (!response || response.ok !== true) throw new Error(`HTTP ${response?.status ?? 0}`)
    let data
    try {
      data = await response.json()
    } catch {
      throw new Error('Invalid JSON')
    }
    const tasks = Array.isArray(data?.tasks) ? data.tasks : []
    for (const row of tasks) {
      const rawId = row?.message?.id
      if (rawId === null || rawId === undefined) continue
      const id = String(rawId)
      if (seen.has(id)) continue
      seen.add(id)
      rows.push(row)
      if (rows.length >= BOARD_TASKS_MAX_ROWS) break
    }
    if (rows.length >= BOARD_TASKS_MAX_ROWS) break
    const rawCursor = data?.cursor
    const next = rawCursor === null || rawCursor === undefined || rawCursor === '' ? null : String(rawCursor)
    if (tasks.length !== BOARD_TASKS_LIMIT || next === null || next === cursor) break
    cursor = next
  }
  return rows
}

function replyLabelOf(node) {
  if (!(node.replies > 0)) return ''
  return node.replies === 1 ? t('1 reply') : t('{count} replies', { count: node.replies })
}

function Field({ label, value }) {
  return h('div', { className: 'bt-tchain-field' },
    h('span', { className: 'bt-tchain-field-key' }, label),
    h('span', { className: 'bt-tchain-field-val' }, value))
}

function linkChip(id, keyPrefix, nodeById, onLocate) {
  return nodeById.has(id)
    ? h('button', {
        key: `${keyPrefix}:${id}`,
        type: 'button',
        className: 'bt-cmap-tag-btn bt-tchain-link',
        onClick: (event) => { event?.stopPropagation?.(); onLocate(id) },
      }, `#${id}`)
    : h('span', { key: `${keyPrefix}:${id}`, className: 'bt-tchain-missing' }, `#${id}`)
}

function TaskDetail({ node, nodeById, childIds, onLocate }) {
  const stateKey = stateKeyOf(node.state) || 'unknown'
  const stateLabel = stateLabelOf(node.state)
  const fullText = node.text || node.title || `#${node.id}`
  const replyLabel = replyLabelOf(node)
  const labels = Object.entries(node.labels ?? {})
  return h('div', { className: 'bt-cmap-detail bt-tchain-detail', 'data-state': stateKey },
    h('div', { className: 'bt-tchain-detail-state' },
      h('span', { className: 'bt-tchain-dot', 'aria-hidden': true }),
      h('span', null, stateLabel)),
    h('p', { className: 'bt-tchain-text' }, fullText),
    (node.assignee !== '' || node.author !== '' || node.channel !== '' || node.createdAt > 0 || replyLabel !== '')
      ? h('div', { className: 'bt-tchain-fields' },
          node.assignee !== '' ? h(Field, { label: t('Assignee'), value: `@${node.assignee}` }) : null,
          node.author !== '' ? h(Field, { label: t('Author'), value: node.author }) : null,
          node.channel !== '' ? h(Field, { label: t('Channel'), value: node.channel }) : null,
          node.createdAt > 0 ? h(Field, { label: t('Created'), value: formatWhen(node.createdAt) }) : null,
          replyLabel !== '' ? h(Field, { label: t('Replies'), value: replyLabel }) : null)
      : null,
    node.needs.length > 0
      ? h('div', { className: 'bt-tchain-section' },
          h('div', { className: 'bt-tchain-section-key' }, t('Needs')),
          h('div', { className: 'bt-tchain-links' }, node.needs.map(id => linkChip(id, 'need', nodeById, onLocate))))
      : null,
    childIds.length > 0
      ? h('div', { className: 'bt-tchain-section' },
          h('div', { className: 'bt-tchain-section-key' }, t('Children')),
          h('div', { className: 'bt-tchain-links' }, childIds.map(id => linkChip(id, 'child', nodeById, onLocate))))
      : null,
    node.blockedReason !== ''
      ? h('div', { className: 'bt-tchain-section' },
          h('div', { className: 'bt-tchain-section-key' }, t('Blocked')),
          h('div', { className: 'bt-tchain-text' }, node.blockedReason))
      : null,
    node.reason !== ''
      ? h('div', { className: 'bt-tchain-section' },
          h('div', { className: 'bt-tchain-section-key' }, t('Reason')),
          h('div', { className: 'bt-tchain-text' }, node.reason))
      : null,
    node.result !== ''
      ? h('div', { className: 'bt-tchain-section' },
          h('div', { className: 'bt-tchain-section-key' }, t('Result')),
          h('pre', { className: 'bt-tchain-pre' }, node.result))
      : null,
    labels.length > 0
      ? h('div', { className: 'bt-tchain-section' },
          h('div', { className: 'bt-tchain-section-key' }, t('Labels')),
          h('div', { className: 'bt-tchain-links' },
            labels.map(([key, value]) => h('span', { key, className: 'bt-cmap-tag' }, `${key}: ${value}`))))
      : null)
}

function needsSummaryOf(node, nodeById) {
  if (!Array.isArray(node.needs) || node.needs.length === 0) return null
  const [prefix = '', suffix = ''] = t('Needs: {ids}', { ids: '__TASK_NEEDS__' }).split('__TASK_NEEDS__')
  return h('span', { className: 'bt-tchain-needs' },
    prefix,
    node.needs.flatMap((id, index) => [
      index > 0 ? ', ' : null,
      h('span', {
        key: id,
        className: nodeById.has(id) ? 'bt-tchain-need' : 'bt-tchain-need is-missing',
      }, `#${id}`),
    ]),
    suffix)
}

function judgmentOf(node, stateKey, root) {
  if (!root || (stateKey !== 'blocked' && node.blockedReason === '')) return null
  if (node.blockedReason === '') {
    return h('div', {
      className: 'bt-tchain-judgment',
      role: 'note',
      'data-kind': 'decision',
    },
      h('span', { className: 'bt-tchain-judgment-label' }, t('Needs your decision')))
  }
  const [prefix = '', suffix = ''] = t('Needs your decision: {reason}', { reason: '__TASK_REASON__' }).split('__TASK_REASON__')
  return h('div', {
    className: 'bt-tchain-judgment',
    role: 'note',
    'data-kind': 'decision',
  },
    h('span', { className: 'bt-tchain-judgment-label' }, prefix),
    h('span', { className: 'bt-tchain-judgment-reason' }, node.blockedReason),
    suffix !== '' ? h('span', { className: 'bt-tchain-judgment-label' }, suffix) : null)
}

function TaskRow({
  node,
  root = false,
  toggle = null,
  selected,
  nodeById,
  childIds,
  onSelect,
  onLocate,
  registerRow,
}) {
  const stateKey = stateKeyOf(node.state) || 'unknown'
  const stateLabel = stateLabelOf(node.state)
  const title = node.title || `#${node.id}`
  const fullText = node.text || title
  const replyLabel = replyLabelOf(node)
  const missingLabel = node.missingNeeds.length > 0
    ? t('Missing: {ids}', { ids: node.missingNeeds.map(id => `#${id}`).join(', ') })
    : ''
  const needsSummary = needsSummaryOf(node, nodeById)
  const judgment = judgmentOf(node, stateKey, root)
  const tone = stateKey === 'completed' || stateKey === 'claimed' ? 'normal' : 'muted'

  return h('div', {
    role: root ? undefined : 'listitem',
    className: [
      'bt-cmap-row',
      'bt-tchain-row',
      root ? 'bt-tchain-root-body' : '',
      root && toggle ? 'has-toggle' : '',
      selected ? 'is-selected' : '',
    ].filter(Boolean).join(' '),
    'data-task-id': node.id,
    'data-state': stateKey,
    'data-tone': tone,
    ref: (el) => registerRow(node.id, el),
  },
  toggle,
  h('button', {
    type: 'button',
    className: 'bt-cmap-row-hit bt-tchain-row-hit',
    'aria-current': selected ? 'true' : undefined,
    'aria-expanded': selected,
    'aria-label': `${t('Task {id}: {title}', { id: node.id, title })} · ${stateLabel}`,
    title: fullText,
    onClick: () => onSelect(node.id),
  },
    h('span', { className: 'bt-tchain-row-head' },
      h('span', { className: 'bt-tchain-id' }, `#${node.id}`),
      h('span', { className: 'bt-tchain-state' },
        h('span', { className: 'bt-tchain-dot', 'aria-hidden': true }),
        h('span', null, stateLabel)),
      replyLabel !== '' ? h('span', { className: 'bt-tchain-replies' }, replyLabel) : null),
    h('span', { className: 'bt-cmap-row-title bt-tchain-title' }, title),
    node.assignee !== '' || needsSummary !== null || missingLabel !== '' || node.cycle
      ? h('span', { className: 'bt-tchain-meta' },
          node.assignee !== '' ? h('span', { className: 'bt-tchain-assignee' }, `@${node.assignee}`) : null,
          needsSummary,
          missingLabel !== '' ? h('span', { className: 'bt-tchain-flag', 'data-kind': 'missing' }, missingLabel) : null,
          node.cycle ? h('span', { className: 'bt-tchain-flag', 'data-kind': 'cycle' }, t('Cycle')) : null)
      : null),
  judgment,
  selected
    ? h(TaskDetail, { node, nodeById, childIds, onLocate })
    : null)
}

export function BoardTasksView({ visible }) {
  const [tasks, setTasks] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [selectedId, setSelectedId] = useState(null)
  const [collapsedRoots, setCollapsedRoots] = useState(() => new Set())
  const loadRef = useRef(null)
  const rowRefs = useRef(new Map())
  const pendingScrollRef = useRef(null)

  const chain = useMemo(() => buildTaskChain(tasks), [tasks])
  const nodeById = useMemo(() => new Map(chain.nodes.map(node => [node.id, node])), [chain])

  const registerRow = useCallback((id, el) => {
    if (el) rowRefs.current.set(id, el)
    else rowRefs.current.delete(id)
  }, [])

  useEffect(() => {
    if (!visible) return undefined
    let disposed = false
    let generation = 0
    let running = false
    let controller = null
    const load = () => {
      if (disposed || running) return
      running = true
      const own = ++generation
      controller = typeof AbortController === 'function' ? new AbortController() : null
      const signal = controller?.signal
      setLoading(true)
      setError('')
      fetchBoardTasks(signal).then(
        (rows) => {
          if (disposed || own !== generation) return
          running = false
          controller = null
          setTasks(normalizeBoardTasks(rows))
          setLoading(false)
        },
        (failure) => {
          if (disposed || own !== generation) return
          running = false
          controller = null
          if (failure?.name === 'AbortError' || signal?.aborted) return
          setError(errorMessageOf(failure))
          setLoading(false)
        },
      )
    }
    loadRef.current = load
    const abortCurrent = () => {
      generation += 1
      running = false
      controller?.abort()
      controller = null
    }
    const onVisibility = () => {
      if (disposed) return
      if (document?.hidden) {
        abortCurrent()
        setLoading(false)
      } else {
        loadRef.current?.()
      }
    }
    if (document && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', onVisibility)
    const timer = typeof setInterval === 'function'
      ? setInterval(() => { if (!document?.hidden) loadRef.current?.() }, BOARD_TASKS_POLL_MS)
      : null
    loadRef.current()
    return () => {
      disposed = true
      generation += 1
      controller?.abort()
      controller = null
      if (timer !== null) clearInterval(timer)
      if (document && typeof document.removeEventListener === 'function') document.removeEventListener('visibilitychange', onVisibility)
      if (loadRef.current === load) loadRef.current = null
    }
  }, [visible])

  useEffect(() => {
    const pending = pendingScrollRef.current
    if (pending === null) return
    pendingScrollRef.current = null
    rowRefs.current.get(pending)?.scrollIntoView?.({ block: 'nearest' })
  })

  const selectTask = (id) => {
    setSelectedId(previous => (previous === id ? null : id))
  }
  const toggleRoot = (rootId) => {
    setCollapsedRoots((previous) => {
      const next = new Set(previous)
      if (next.has(rootId)) next.delete(rootId)
      else next.add(rootId)
      return next
    })
  }
  const locateTask = (id) => {
    pendingScrollRef.current = id
    const rootId = chain.rootOf.get(id)
    if (rootId !== undefined && rootId !== id && collapsedRoots.has(rootId)) {
      setCollapsedRoots((previous) => {
        if (!previous.has(rootId)) return previous
        const next = new Set(previous)
        next.delete(rootId)
        return next
      })
    }
    setSelectedId(id)
  }

  const countLabel = tasks.length === 1 ? t('1 task') : t('{count} tasks', { count: tasks.length })
  const showFlow = tasks.length > 0
  const showSkeleton = loading && tasks.length === 0
  const showError = error !== '' && tasks.length === 0
  const showErrorStatus = error !== '' && tasks.length > 0

  const chainSections = chain.chains.map(({ rootId, root, items, descendants }) => {
    const expanded = !collapsedRoots.has(rootId)
    const itemsId = `task-chain-items-${rootId}`
    const followingLabel = descendants === 1 ? t('1 following task') : t('{count} following tasks', { count: descendants })
    const toggleLabel = `${expanded ? t('Collapse task list') : t('Expand task list')} ${followingLabel}`
    const toggle = descendants > 0
      ? h('button', {
          type: 'button',
          className: 'bt-tchain-toggle',
          'aria-expanded': expanded,
          'aria-controls': itemsId,
          'aria-label': toggleLabel,
          title: toggleLabel,
          onClick: () => toggleRoot(rootId),
        },
          h(ChevronRightIcon),
          h('span', { className: 'bt-tchain-following' }, followingLabel))
      : null
    return h('section', {
      key: rootId,
      className: 'bt-tchain-chain',
      'data-root-id': rootId,
    },
      h('div', { className: 'bt-tchain-root' },
        h(TaskRow, {
          node: root,
          root: true,
          toggle,
          selected: selectedId === rootId,
          nodeById,
          childIds: chain.childrenOf.get(rootId) ?? [],
          onSelect: selectTask,
          onLocate: locateTask,
          registerRow,
        })),
      descendants > 0
        ? h('div', {
            id: itemsId,
            className: 'bt-tchain-items',
            role: 'list',
            hidden: !expanded,
          }, items.map(node => h(TaskRow, {
            key: node.id,
            node,
            selected: selectedId === node.id,
            nodeById,
            childIds: chain.childrenOf.get(node.id) ?? [],
            onSelect: selectTask,
            onLocate: locateTask,
            registerRow,
          })))
        : null)
  })

  return h('div', { className: 'bt-sapp bt-cmap bt-tchain' },
    h('div', { className: 'bt-sapp-bar bt-cmap-bar bt-tchain-bar' },
      h('span', { className: 'bt-tchain-heading' }, t('Task chain')),
      h('span', { className: 'bt-tchain-count' }, countLabel),
      h('div', { className: 'bt-cmap-bar-end' },
        h('button', {
          type: 'button',
          className: 'bt-icon-btn',
          title: t('Refresh'),
          'aria-label': t('Refresh'),
          disabled: loading,
          onClick: () => loadRef.current?.(),
        }, h(RefreshIcon)))),

    showErrorStatus
      ? h('div', { className: 'bt-sapp-status bt-cmap-status', 'data-status': 'error', role: 'alert' },
          h('span', { className: 'bt-cmap-status-msg' }, `${t('Could not load Board tasks')}: ${error}`),
          h('button', { type: 'button', className: 'bt-sapp-retry', onClick: () => loadRef.current?.() }, t('Retry')))
      : null,

    showSkeleton
      ? h('div', { className: 'bt-cmap-skel', 'aria-busy': true },
          h('div', { className: 'bt-cmap-skel-card' }),
          [0, 1, 2, 3].map(index => h('div', { key: index, className: 'bt-cmap-skel-row' },
            h('span', { className: 'bt-cmap-skel-dot' }),
            h('span', { className: 'bt-cmap-skel-lines' },
              h('span', { className: 'bt-cmap-skel-bar', style: { width: `${68 - index * 7}%` } }),
              h('span', { className: 'bt-cmap-skel-bar is-sub', style: { width: `${46 + (index % 2) * 18}%` } })))))
      : showError
        ? h('div', { className: 'bt-sapp-empty bt-tchain-empty', role: 'alert' },
            h('span', { className: 'bt-cmap-empty-mark', 'aria-hidden': true }, h(TaskChainIcon)),
            h('div', { className: 'bt-sapp-empty-title' }, t('Could not load Board tasks')),
            h('div', { className: 'bt-sapp-empty-note' }, error),
            h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => loadRef.current?.() }, t('Retry')))
        : showFlow
          ? h('div', { className: 'bt-cmap-scroll bt-tchain-scroll' },
              h('div', { className: 'bt-tchain-chains' }, chainSections))
          : h('div', { className: 'bt-sapp-empty bt-tchain-empty' },
              h('span', { className: 'bt-cmap-empty-mark', 'aria-hidden': true }, h(TaskChainIcon)),
              h('div', { className: 'bt-sapp-empty-title' }, t('No Board tasks yet'))))
}
