// Task chain Side App: status groups of root dependency trees. It reads the Board
// plugin's same-origin read route, nests descendants under their primary dependency
// parent with per-node collapse, lists active agents under their big-task root, opens
// task details in the canonical Dialog, and lists Thread Map to-dos attached to each
// task with inline checkboxes.
import { createElement as h, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { call } from './api.js'
import { MarkdownText, writeClipboard } from './dsh-primitives.js'
import { dateLocale, mdLabels, t } from './i18n.js'
import { CheckIcon, ChevronRightIcon, CopyIcon, RefreshIcon } from './icons.js'
import { Dialog } from './ui/dialog.js'
import { TaskChainIcon } from './side-app-icons.js'
import { assigneeBotOf } from './board-assignee.js'
import { BotMark } from './mark.js'
import { buildTaskChain, buildTaskChainTree, groupTaskChains, groupTodosByTask, normalizeBoardTasks, normalizeLinkedTodos } from '../shared/board-tasks.js'
import { EMPTY_LIVE_ACTIVITY, EMPTY_LIVE_BOTS, isClaimedState, liveElapsedNode, liveIndicatorNode, livePhraseNode, liveStatusForAssignee, useNoActivity, useNoWork } from './board-live-status.js'
import { archiveBoardTask, fetchBoardTasks } from './board-tasks-fetch.js'
import { consumeTaskChainFocus, peekTaskChainFocus, subscribeTaskChainFocus } from './task-chain-focus.js'

export { BOARD_TASKS_ROUTE, BOARD_TASKS_LIMIT, BOARD_TASKS_MAX_PAGES, BOARD_TASKS_MAX_ROWS, BOARD_TASK_ARCHIVE_ROUTE, archiveBoardTask, fetchBoardTasks } from './board-tasks-fetch.js'
export const BOARD_TASKS_POLL_MS = 5000

const TASK_STATE_KEY = {
  ready: 'Ready',
  waiting: 'Waiting',
  claimed: 'Claimed',
  blocked: 'Blocked',
  completed: 'Completed',
  failed: 'Failed',
  canceled: 'Canceled',
  archived: 'Archived',
}

const CLAIMED_GROUP = 'claimed'

// Inline Bot avatar before an assignee name; silent to screen readers (the name is
// already read) and null when no roster Bot matches, so the plain text stays.
const agentAvatar = (name, roster, given = null) => {
  const bot = given ?? assigneeBotOf(name, roster)
  return bot
    ? h('span', { className: 'bt-name-ava', title: bot.name || name, 'aria-hidden': true }, h(BotMark, { bot, size: 15 }))
    : null
}

// Bare green check icon before a completed assignee name; shown even when no roster
// Bot matches, and silent to screen readers because the name text is already read.
const agentCheck = () => h('span', { className: 'bt-name-check', title: t('Completed'), 'aria-hidden': true }, h(CheckIcon))

const TASK_GROUP_LABEL_KEY = {
  'needs-human': 'Needs your decision',
  claimed: 'Claimed & completed',
  ready: 'Ready',
  waiting: 'Waiting',
  failed: 'Failed',
  unknown: 'Other',
  canceled: 'Canceled',
  archived: 'Archived',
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

/** Read every Thread Map to-do linked to a Board task. */
export async function fetchLinkedBoardTodos(signal) {
  const result = await call('chat-map-board-todos', null, signal)
  return normalizeLinkedTodos(Array.isArray(result?.todos) ? result.todos : [])
}

function replyLabelOf(node) {
  if (!(node.replies > 0)) return ''
  return node.replies === 1 ? t('1 reply') : t('{count} replies', { count: node.replies })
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

function LinkedTodoRow({ item, busy, onToggle }) {
  const markLabel = item.done
    ? t('Mark incomplete: {text}', { text: item.text })
    : t('Mark complete: {text}', { text: item.text })
  const tags = []
  if (item.scopeName !== '') tags.push(h('span', { key: 'scope', className: 'bt-cmap-tag' }, item.scopeName))
  if (item.source === 'room') tags.push(h('span', { key: 'shared', className: 'bt-cmap-tag bt-cmap-tag-merge' }, t('Shared')))
  else if (item.source === 'user') tags.push(h('span', { key: 'manual', className: 'bt-cmap-tag' }, t('Manual')))
  return h('label', {
    className: 'bt-cmap-mini-todo bt-tchain-todo',
    'data-checked': item.done || undefined,
  },
  h('input', {
    type: 'checkbox',
    className: 'bt-cmap-cb-in',
    checked: item.done === true,
    disabled: busy,
    'aria-label': markLabel,
    onChange: () => onToggle(item),
  }),
  h('span', { className: 'bt-cmap-cb', 'aria-hidden': true }, item.done ? h(CheckIcon) : null),
  h('span', { className: 'bt-tchain-todo-body' },
    h('span', { className: 'bt-cmap-mini-todo-text' }, item.text),
    tags.length > 0 ? h('span', { className: 'bt-tchain-todo-meta' }, tags) : null))
}

export function TaskDialog({ node, nodeById, childIds, onLocate, linkedTodos = [], todoBusy = false, onToggleTodo = () => {}, onClose, copied = false, onCopy = () => {}, onAcknowledge = null, acknowledgeBusy = false, archiveError = '' }) {
  const stateKey = stateKeyOf(node.state) || 'unknown'
  const stateLabel = stateLabelOf(node.state)
  const fullText = node.text || node.title || `#${node.id}`
  const nodeTitle = node.title || `#${node.id}`
  const replyLabel = replyLabelOf(node)
  const labels = Object.entries(node.labels ?? {})
  const dialogTitle = t('Task {id}: {title}', { id: `#${node.id}`, title: nodeTitle })
  const copyContent = () => onCopy(fullText)
  const metaFields = []
  if (node.assignee !== '') metaFields.push({ key: 'assignee', label: t('Assignee'), value: `@${node.assignee}` })
  if (node.author !== '') metaFields.push({ key: 'author', label: t('Author'), value: node.author })
  if (node.channel !== '') metaFields.push({ key: 'channel', label: t('Channel'), value: node.channel })
  if (node.createdAt > 0) metaFields.push({ key: 'created', label: t('Created'), value: formatWhen(node.createdAt) })
  if (replyLabel !== '') metaFields.push({ key: 'replies', label: t('Replies'), value: replyLabel })
  const markdownLabels = mdLabels()
  const markdown = text => h(MarkdownText, { text, labels: markdownLabels })
  return h(Dialog, {
    open: true,
    title: dialogTitle,
    label: dialogTitle,
    onClose,
    variant: 'modal',
    width: 'min(840px, 100%)',
    maxHeight: 'min(780px, calc(100% - 16px))',
    focusTrap: true,
    portal: true,
    className: 'bt-tchain-dialog',
    dataAttrs: { 'data-task-dialog': node.id },
  },
  h('div', { className: 'bt-tchain-dialog-body bt-tchain-detail', 'data-state': stateKey },
    h('div', { className: 'bt-tchain-detail-top' },
      h('span', { className: 'bt-tchain-badge', 'data-state': stateKey },
        h('span', { className: 'bt-tchain-dot', 'aria-hidden': true }),
        h('span', null, stateLabel)),
      h('div', { className: 'bt-tchain-detail-actions' },
        stateKey === 'completed' && typeof onAcknowledge === 'function'
          ? h('button', {
              type: 'button',
              className: 'bt-soft bt-soft-sm bt-with-icon bt-tchain-ack',
              disabled: acknowledgeBusy,
              'aria-busy': acknowledgeBusy || undefined,
              'aria-label': t('Acknowledge'),
              title: t('Acknowledge'),
              onClick: () => onAcknowledge(node.id),
            }, acknowledgeBusy ? h(CheckIcon) : null, t('Acknowledge'))
          : null,
        h('button', {
          type: 'button',
          className: 'bt-soft bt-soft-sm bt-with-icon bt-tchain-copy',
          'data-copied': copied || undefined,
          'aria-label': copied ? t('Copied') : t('Copy task content'),
          title: copied ? t('Copied') : t('Copy task content'),
          onClick: copyContent,
        },
        copied ? h(CheckIcon) : h(CopyIcon),
        h('span', { 'aria-live': 'polite' }, copied ? t('Copied') : t('Copy'))))),
    archiveError !== ''
      ? h('div', { className: 'bt-tchain-archive-error', role: 'alert' }, `${t('Could not archive task')}: ${archiveError}`)
      : null,
    h('div', { className: 'bt-tchain-desc bt-tchain-md' }, markdown(fullText)),
    metaFields.length > 0
      ? h('dl', { className: 'bt-tchain-meta-grid' },
          metaFields.map(field => h('div', { key: field.key, className: 'bt-tchain-meta-item' },
            h('dt', { className: 'bt-tchain-meta-key' }, field.label),
            h('dd', { className: 'bt-tchain-meta-val' }, field.value))))
      : null,
    linkedTodos.length > 0
      ? h('div', { className: 'bt-tchain-section bt-tchain-todos' },
          h('div', { className: 'bt-tchain-section-key' }, t('Linked to-dos')),
          h('div', { className: 'bt-cmap-detail-todos' },
            linkedTodos.map(item => h(LinkedTodoRow, {
              key: `${item.scopeId}:${item.id}`,
              item,
              busy: todoBusy,
              onToggle: onToggleTodo,
            }))))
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
          h('div', { className: 'bt-tchain-md-block bt-tchain-md', 'data-tone': 'warn' }, markdown(node.blockedReason)))
      : null,
    node.reason !== ''
      ? h('div', { className: 'bt-tchain-section' },
          h('div', { className: 'bt-tchain-section-key' }, t('Reason')),
          h('div', { className: 'bt-tchain-md-block bt-tchain-md' }, markdown(node.reason)))
      : null,
    node.result !== ''
      ? h('div', { className: 'bt-tchain-section' },
          h('div', { className: 'bt-tchain-section-key' }, t('Result')),
          h('div', { className: 'bt-tchain-md-block bt-tchain-md bt-tchain-md-bounded' }, markdown(node.result)))
      : null,
    labels.length > 0
      ? h('div', { className: 'bt-tchain-section' },
          h('div', { className: 'bt-tchain-section-key' }, t('Labels')),
          h('div', { className: 'bt-tchain-links' },
            labels.map(([key, value]) => h('span', { key, className: 'bt-cmap-tag' }, `${key}: ${value}`))))
      : null))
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
  depth = 0,
  parentId = null,
  expanded = false,
  hasChildren = false,
  togglesList = false,
  opensTimeline = false,
  itemsId = null,
  current = false,
  nodeById,
  roster = null,
  linkedTodos = [],
  onActivate,
  onToggle = null,
  registerRow,
  acknowledge = false,
  onAcknowledge = null,
  liveStatus = null,
}) {
  const stateKey = stateKeyOf(node.state) || 'unknown'
  const stateLabel = stateLabelOf(node.state)
  const title = node.title || `#${node.id}`
  const fullText = node.text || title
  const missingLabel = node.missingNeeds.length > 0
    ? t('Missing: {ids}', { ids: node.missingNeeds.map(id => `#${id}`).join(', ') })
    : ''
  const needsLabel = Array.isArray(node.needs) && node.needs.length > 0
    ? t('Needs: {ids}', { ids: node.needs.map(id => `#${id}`).join(', ') })
    : ''
  const needsSummary = needsSummaryOf(node, nodeById)
  const todoLabel = linkedTodos.length === 1
    ? t('1 to-do')
    : linkedTodos.length > 0 ? t('{count} to-dos', { count: linkedTodos.length }) : ''
  const judgment = judgmentOf(node, stateKey, root)
  const tone = stateKey === 'completed' || stateKey === 'claimed' ? 'normal' : 'muted'
  const isCompleted = stateKey === 'completed'
  const assignee = typeof node.assignee === 'string' ? node.assignee.trim() : ''
  const assigneeMark = assignee !== '' ? (isCompleted ? agentCheck() : agentAvatar(assignee, roster)) : null
  const live = root ? null : liveStatus
  const showSubLine = !root && (assignee !== '' || live !== null)
  const chevron = hasChildren
    ? h('button', {
        type: 'button',
        className: 'bt-tchain-chevron',
        'aria-expanded': expanded,
        'aria-controls': itemsId,
        'aria-label': expanded ? t('Collapse task list') : t('Expand task list'),
        title: expanded ? t('Collapse task list') : t('Expand task list'),
        onClick: (event) => {
          event?.preventDefault?.()
          event?.stopPropagation?.()
          if (typeof onToggle === 'function') onToggle()
          else onActivate(node.id)
        },
      }, h(ChevronRightIcon))
    : null
  const actionsNode = root && isCompleted && typeof onAcknowledge === 'function'
    ? h('div', { className: 'bt-tchain-row-actions' },
        h('button', {
          type: 'button',
          className: 'bt-icon-btn bt-tchain-ack',
          disabled: acknowledge,
          'aria-busy': acknowledge || undefined,
          'aria-label': t('Acknowledge'),
          title: t('Acknowledge'),
          onClick: (event) => {
            event?.preventDefault?.()
            event?.stopPropagation?.()
            onAcknowledge(node.id)
          },
        }, h(CheckIcon)))
    : null
  const hintNodes = [
    todoLabel !== '' ? h('span', { key: 'todo', className: 'bt-cmap-tag bt-tchain-todo-flag' }, todoLabel) : null,
    needsSummary,
    missingLabel !== '' ? h('span', { key: 'missing', className: 'bt-tchain-flag', 'data-kind': 'missing' }, missingLabel) : null,
    node.cycle ? h('span', { key: 'cycle', className: 'bt-tchain-flag', 'data-kind': 'cycle' }, t('Cycle')) : null,
  ].filter(Boolean)
  const ariaText = [
    stateLabel,
    assignee !== '' ? `@${assignee}` : '',
    needsLabel,
    todoLabel,
    missingLabel,
    node.cycle ? t('Cycle') : '',
  ].filter(Boolean).join(' · ')
  const lineOne = h('span', { className: 'bt-tchain-row-head' },
    h('span', { className: 'bt-cmap-row-title bt-tchain-title' }, title))
  const rootMeta = root && (assignee !== '' || hintNodes.length > 0)
    ? h('span', { className: 'bt-tchain-meta' },
        assignee !== '' ? h('span', { className: 'bt-tchain-assignee' }, ...(assigneeMark ? [assigneeMark] : []), `@${assignee}`) : null,
        ...hintNodes)
    : null
  const liveNode = live
    ? h('span', {
        className: 'bt-tchain-live',
        role: 'status',
        'data-live-for': node.id,
        'data-live-state': live.status,
      },
      liveIndicatorNode(live),
      h('span', { className: 'bt-tchain-live-phrase', title: live.phrase }, livePhraseNode(live)),
      liveElapsedNode(live, 'bt-tchain-live-time'))
    : null
  const subLine = showSubLine
    ? h('span', { className: 'bt-tchain-sub' },
        assignee !== '' ? h('span', { className: 'bt-tchain-assignee' }, ...(assigneeMark ? [assigneeMark] : []), `@${assignee}`) : null,
        liveNode,
        ...hintNodes)
    : null
  // Right-end trail keeps the id rightmost; a completed root's acknowledge button
  // sits immediately before it (DOM order: actions, then id).
  const trail = h('div', { className: 'bt-tchain-row-trail' },
    actionsNode,
    h('span', {
      className: 'bt-tchain-id',
      'data-state': stateKey,
      title: stateLabel,
      onClick: (event) => {
        event?.preventDefault?.()
        event?.stopPropagation?.()
        onActivate(node.id)
      },
    }, `#${node.id}`))

  return h('div', {
    className: [
      'bt-cmap-row',
      'bt-tchain-row',
      root ? 'bt-tchain-root-body' : '',
      current ? 'is-selected' : '',
    ].filter(Boolean).join(' '),
    'data-task-id': node.id,
    'data-depth': depth,
    'data-parent-id': parentId ?? undefined,
    'data-parent-task': node.parent ? node.parent : undefined,
    'data-root-task': root ? 'true' : undefined,
    'data-has-children': root ? (hasChildren ? 'true' : 'false') : undefined,
    'data-flattened': !root && depth > 1 ? 'true' : undefined,
    'data-state': stateKey,
    'data-tone': tone,
    ref: (el) => registerRow(node.id, el),
  },
  chevron,
  h('button', {
    type: 'button',
    className: 'bt-cmap-row-hit bt-tchain-row-hit',
    'aria-current': current ? 'true' : undefined,
    'aria-expanded': togglesList ? expanded : undefined,
    'aria-controls': togglesList ? itemsId : undefined,
    'aria-haspopup': opensTimeline || (root && hasChildren) ? undefined : 'dialog',
    'aria-label': `${t('Task {id}: {title}', { id: node.id, title })} · ${ariaText}`,
    title: [fullText, stateLabel, needsLabel, todoLabel, missingLabel, node.cycle ? t('Cycle') : ''].filter(Boolean).join(' · '),
    onClick: () => onActivate(node.id),
  },
    lineOne,
    ...(root ? (rootMeta ? [rootMeta] : []) : (subLine ? [subLine] : []))),
  trail,
  judgment)
}

export function BoardTasksView({ visible, actions, roster = null, sessionId = null, useActivity, useWork }) {
  const useReadActivity = useActivity ?? useNoActivity
  const useReadWork = useWork ?? useNoWork
  const activityMap = useReadActivity(map => map ?? EMPTY_LIVE_ACTIVITY)
  const workBots = useReadWork(work => work?.bots ?? EMPTY_LIVE_BOTS)
  const [tasks, setTasks] = useState([])
  const [linkedTodos, setLinkedTodos] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [todosError, setTodosError] = useState('')
  const [todoPending, setTodoPending] = useState(0)
  const [selectedId, setSelectedId] = useState(null)
  const [copiedId, setCopiedId] = useState(null)
  const [archivingIds, setArchivingIds] = useState(() => new Set())
  const [archiveError, setArchiveError] = useState('')
  const archivingRef = useRef(new Set())
  const copyTimerRef = useRef(null)
  const [collapsedNodes, setCollapsedNodes] = useState(() => new Set())
  const [expandedGroups, setExpandedGroups] = useState(() => new Set([CLAIMED_GROUP]))
  const [focusRequest, setFocusRequest] = useState(() => peekTaskChainFocus())
  const appliedFocusRef = useRef(0)
  const loadRef = useRef(null)
  const rowRefs = useRef(new Map())
  const pendingScrollRef = useRef(null)
  const aliveRef = useRef(true)
  const todoBusy = todoPending > 0

  const chain = useMemo(() => buildTaskChain(tasks), [tasks])
  const chainTree = useMemo(() => buildTaskChainTree(chain), [chain])
  const taskGroups = useMemo(() => groupTaskChains(chain.chains), [chain])
  const groupByRootId = useMemo(() => {
    const map = new Map()
    for (const group of taskGroups) for (const entry of group.chains) map.set(entry.rootId, group.key)
    return map
  }, [taskGroups])
  const nodeById = useMemo(() => new Map(chain.nodes.map(node => [node.id, node])), [chain])
  const todosByTaskId = useMemo(() => groupTodosByTask(linkedTodos), [linkedTodos])

  const registerRow = useCallback((id, el) => {
    if (el) rowRefs.current.set(id, el)
    else rowRefs.current.delete(id)
  }, [])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    const off = subscribeTaskChainFocus(setFocusRequest)
    const pending = peekTaskChainFocus()
    if (pending !== null) setFocusRequest(current => current ?? pending)
    return off
  }, [])

  useEffect(() => {
    if (!visible) return undefined
    let disposed = false
    let generation = 0
    let running = false
    let controller = null
    const load = (force = false) => {
      if (disposed) return Promise.resolve()
      if (running && !force) return Promise.resolve()
      if (running && force) {
        generation += 1
        controller?.abort()
        controller = null
        running = false
      }
      running = true
      const own = ++generation
      controller = typeof AbortController === 'function' ? new AbortController() : null
      const signal = controller?.signal
      setLoading(true)
      setError('')
      setTodosError('')
      const stale = () => disposed || own !== generation || signal?.aborted === true
      const tasksDone = fetchBoardTasks(signal).then(
        (rows) => {
          if (stale()) return
          setTasks(normalizeBoardTasks(rows))
          setLoading(false)
        },
        (failure) => {
          if (stale() || failure?.name === 'AbortError') return
          setError(errorMessageOf(failure))
          setLoading(false)
        },
      )
      const todosDone = fetchLinkedBoardTodos(signal).then(
        (rows) => {
          if (stale()) return
          setLinkedTodos(rows)
        },
        (failure) => {
          if (stale() || failure?.name === 'AbortError') return
          setTodosError(errorMessageOf(failure))
        },
      )
      return Promise.all([tasksDone, todosDone]).then(() => {
        if (own !== generation) return
        running = false
        controller = null
      })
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

  useEffect(() => {
    if (selectedId !== null && !nodeById.has(selectedId)) setSelectedId(null)
  }, [selectedId, nodeById])

  const openDetail = (id) => {
    setSelectedId(id)
  }
  const toggleNode = (nodeId) => {
    setCollapsedNodes((previous) => {
      const next = new Set(previous)
      if (next.has(nodeId)) next.delete(nodeId)
      else next.add(nodeId)
      return next
    })
  }
  const isGroupExpanded = (groupKey) => groupKey === CLAIMED_GROUP || expandedGroups.has(groupKey)
  const toggleGroup = (groupKey) => {
    if (groupKey === CLAIMED_GROUP) return
    setExpandedGroups((previous) => {
      const next = new Set(previous)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }
  const locateTask = (id) => {
    pendingScrollRef.current = id
    const rootId = chain.rootOf.get(id)
    if (rootId !== undefined) {
      const groupKey = groupByRootId.get(rootId)
      if (groupKey !== undefined && !isGroupExpanded(groupKey)) {
        setExpandedGroups((previous) => {
          if (previous.has(groupKey)) return previous
          const next = new Set(previous)
          next.add(groupKey)
          return next
        })
      }
      // Every descendant renders flat under its single root list, so only the root
      // can be folded; locating any deep task only needs its root expanded.
      const rootKey = String(rootId)
      setCollapsedNodes((previous) => {
        if (!previous.has(rootKey)) return previous
        const next = new Set(previous)
        next.delete(rootKey)
        return next
      })
    }
    setSelectedId(id)
  }
  // A focus request from the chat dock waits for the first task load, then expands
  // its group/chain, scrolls the row into view, and opens the task detail.
  useEffect(() => {
    if (focusRequest === null || appliedFocusRef.current === focusRequest.seq) return
    if (!visible || tasks.length === 0 || !nodeById.has(focusRequest.taskId)) return
    appliedFocusRef.current = focusRequest.seq
    consumeTaskChainFocus(focusRequest.seq)
    locateTask(focusRequest.taskId)
    setFocusRequest(current => (current !== null && current.seq === focusRequest.seq ? null : current))
  }, [focusRequest, visible, tasks, nodeById])
  const toggleLinkedTodo = async (todo) => {
    if (todoBusy) return
    setTodoPending(count => count + 1)
    try {
      const req = {
        sessionId: todo.scopeId,
        action: 'toggle',
        id: todo.id,
        text: todo.text,
        source: todo.source,
        nodeId: todo.nodeId,
        turn: todo.turn,
        anchorSessionId: todo.anchorSessionId,
        messageId: todo.messageId,
        snippet: todo.snippet,
        syncedRoomTodoId: todo.syncedRoomTodoId,
        done: !todo.done,
      }
      const result = typeof actions?.chatMapTodo === 'function'
        ? await actions.chatMapTodo(req)
        : await call('chat-map-todo', req)
      if (!aliveRef.current) return
      const updated = Array.isArray(result?.todos)
        ? result.todos.find(item => item.id === todo.id && item.dismissed !== true)
        : null
      const nextDone = typeof updated?.done === 'boolean' ? updated.done : !todo.done
      setLinkedTodos(previous => previous.map(item => (
        item.scopeId === todo.scopeId && item.id === todo.id ? { ...item, done: nextDone } : item
      )))
      setTodosError('')
    } catch (failure) {
      if (aliveRef.current) setTodosError(errorMessageOf(failure))
    } finally {
      if (aliveRef.current) setTodoPending(count => Math.max(0, count - 1))
    }
  }
  const todosFor = id => todosByTaskId.get(id) ?? []
  const selectedNode = selectedId !== null ? nodeById.get(selectedId) ?? null : null
  const closeDetail = () => setSelectedId(null)
  const archiveTask = async (id) => {
    const taskId = typeof id === 'string' ? id.trim() : ''
    if (taskId === '' || archivingRef.current.has(taskId)) return
    archivingRef.current.add(taskId)
    setArchivingIds(new Set(archivingRef.current))
    setArchiveError('')
    try {
      await archiveBoardTask(taskId)
      if (!aliveRef.current) return
      setTasks(previous => previous.map(task => (task.id === taskId ? { ...task, state: 'archived' } : task)))
      await loadRef.current?.(true)
    } catch (failure) {
      if (aliveRef.current) setArchiveError(errorMessageOf(failure))
    } finally {
      archivingRef.current.delete(taskId)
      if (aliveRef.current) setArchivingIds(new Set(archivingRef.current))
    }
  }
  const copyTaskContent = (text, id) => {
    void Promise.resolve(writeClipboard(text)).then((ok) => {
      if (!aliveRef.current || ok === false) return
      setCopiedId(id)
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null
        if (aliveRef.current) setCopiedId(null)
      }, 1400)
    })
  }

  const countLabel = tasks.length === 1 ? t('1 task') : t('{count} tasks', { count: tasks.length })
  const showFlow = tasks.length > 0
  const showSkeleton = loading && tasks.length === 0
  const showError = error !== '' && tasks.length === 0
  const showErrorStatus = error !== '' && tasks.length > 0

  const liveStatusForNode = (node) => {
    if (!isClaimedState(node?.state)) return null
    const assignee = typeof node.assignee === 'string' ? node.assignee.trim() : ''
    if (assignee === '') return null
    const status = liveStatusForAssignee({ assignee, roster, workBots, activityMap })
    if (!status.bot || status.botId === null) return null
    const workEntry = workBots?.[status.botId]
    const activityValue = activityMap?.[status.botId]
    const hasWork = workEntry !== undefined && workEntry !== null
    const hasActivity = typeof activityValue === 'string' && activityValue !== '' && activityValue !== 'idle'
    if (!hasWork && !hasActivity) return null
    return status
  }

  // Every descendant of a root renders as a flat listitem in the root's single
  // `.bt-tchain-items`, in pre-order, regardless of its nesting depth.
  const flattenDescendants = (treeNode, out = []) => {
    for (const child of treeNode.children ?? []) {
      out.push(child)
      flattenDescendants(child, out)
    }
    return out
  }

  const renderSubtaskBranch = (treeNode) => {
    const node = treeNode.node
    const depth = treeNode.depth
    const opensTimeline = typeof actions?.openTaskTimeline === 'function'
    const row = h(TaskRow, {
      node,
      root: false,
      depth,
      parentId: treeNode.parentId,
      hasChildren: false,
      togglesList: false,
      opensTimeline,
      expanded: false,
      itemsId: null,
      current: selectedId === node.id,
      nodeById,
      roster,
      linkedTodos: todosFor(node.id),
      onActivate: () => {
        if (opensTimeline) {
          if (sessionId) actions.openTaskTimeline(node.id, sessionId)
          else actions.openTaskTimeline(node.id)
          return
        }
        openDetail(node.id)
      },
      onToggle: null,
      registerRow,
      acknowledge: archivingIds.has(node.id),
      onAcknowledge: archiveTask,
      liveStatus: liveStatusForNode(node),
    })
    return h('div', {
      key: node.id,
      className: 'bt-tchain-node',
      role: 'listitem',
      'data-node-id': node.id,
      'data-parent-task': node.parent ? node.parent : undefined,
      'data-depth': depth,
      'data-flattened': depth > 1 ? 'true' : undefined,
    }, row)
  }

  const renderTreeBranch = (treeNode, root = false) => {
    if (!root) return renderSubtaskBranch(treeNode)
    const node = treeNode.node
    const nodeDepth = treeNode.depth
    const descendants = flattenDescendants(treeNode)
    const hasChildren = descendants.length > 0
    const expanded = !collapsedNodes.has(node.id)
    const itemsId = `task-chain-items-${node.id}`
    const opensTimeline = typeof actions?.openTaskTimeline === 'function'
    const row = h(TaskRow, {
      node,
      root: true,
      depth: nodeDepth,
      parentId: treeNode.parentId,
      hasChildren,
      togglesList: hasChildren && !opensTimeline,
      opensTimeline,
      expanded,
      itemsId,
      current: selectedId === node.id,
      nodeById,
      roster,
      linkedTodos: todosFor(node.id),
      onActivate: () => {
        if (opensTimeline) {
          if (sessionId) actions.openTaskTimeline(node.id, sessionId)
          else actions.openTaskTimeline(node.id)
          return
        }
        if (hasChildren) toggleNode(node.id)
        else openDetail(node.id)
      },
      onToggle: hasChildren ? () => toggleNode(node.id) : null,
      registerRow,
      acknowledge: archivingIds.has(node.id),
      onAcknowledge: archiveTask,
      liveStatus: null,
    })
    const children = hasChildren
      ? h('div', {
          key: `children:${node.id}`,
          id: itemsId,
          className: 'bt-tchain-items',
          role: 'list',
          'data-parent-id': node.id,
          hidden: !expanded,
        }, descendants.map(renderSubtaskBranch))
      : null
    return h('div', {
      key: `root:${node.id}`,
      className: 'bt-tchain-node bt-tchain-node-root',
      'data-node-id': node.id,
      'data-root-task': 'true',
      'data-has-children': hasChildren ? 'true' : 'false',
    }, row, children)
  }

  const renderChain = ({ rootId, descendants }) => {
    const rootTree = chainTree.trees.get(rootId)
    if (!rootTree) return null
    return h('section', {
      key: rootId,
      className: 'bt-tchain-chain',
      'data-root-id': rootId,
    },
      h('div', {
        className: 'bt-tchain-root',
        'data-root-id': rootId,
        'data-root-task': 'true',
        'data-has-children': rootTree.children.length > 0 ? 'true' : 'false',
        'data-descendants': String(descendants),
      }, renderTreeBranch(rootTree, true)))
  }

  const groupSections = taskGroups.map(({ key, chains }) => {
    const expanded = isGroupExpanded(key)
    const bodyId = `task-chain-group-${key}`
    const groupLabel = t(TASK_GROUP_LABEL_KEY[key] || 'Other')
    return h('section', {
      key,
      className: 'bt-tchain-group',
      'data-group': key,
    },
      h('button', {
        type: 'button',
        className: 'bt-tchain-group-head',
        'aria-expanded': expanded,
        'aria-controls': bodyId,
        onClick: () => toggleGroup(key),
      },
        h('span', { className: 'bt-tchain-group-chevron', 'aria-hidden': true }, h(ChevronRightIcon)),
        h('span', { className: 'bt-tchain-group-label' }, `${groupLabel} (${chains.length})`)),
      h('div', {
        id: bodyId,
        className: 'bt-tchain-group-body',
        hidden: !expanded,
      }, chains.map(renderChain)))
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

    todosError !== '' && tasks.length > 0
      ? h('div', { className: 'bt-sapp-status bt-cmap-status', 'data-status': 'error', role: 'status' },
          h('span', { className: 'bt-cmap-status-msg' }, `${t('Could not load linked to-dos')}: ${todosError}`),
          h('button', { type: 'button', className: 'bt-sapp-retry', onClick: () => loadRef.current?.() }, t('Retry')))
      : null,

    archiveError !== ''
      ? h('div', { className: 'bt-sapp-status bt-cmap-status bt-tchain-archive-status', 'data-status': 'error', role: 'alert' },
          h('span', { className: 'bt-cmap-status-msg' }, `${t('Could not archive task')}: ${archiveError}`))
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
              h('div', { className: 'bt-tchain-chains' }, groupSections))
          : h('div', { className: 'bt-sapp-empty bt-tchain-empty' },
              h('span', { className: 'bt-cmap-empty-mark', 'aria-hidden': true }, h(TaskChainIcon)),
              h('div', { className: 'bt-sapp-empty-title' }, t('No Board tasks yet'))),
    selectedNode
      ? h(TaskDialog, {
          node: selectedNode,
          nodeById,
          childIds: chain.childrenOf.get(selectedNode.id) ?? [],
          onLocate: locateTask,
          linkedTodos: todosFor(selectedNode.id),
          todoBusy,
          onToggleTodo: toggleLinkedTodo,
          onClose: closeDetail,
          copied: copiedId === selectedNode.id,
          onCopy: () => copyTaskContent(selectedNode.text || selectedNode.title || `#${selectedNode.id}`, selectedNode.id),
          onAcknowledge: archiveTask,
          acknowledgeBusy: archivingIds.has(selectedNode.id),
          archiveError,
        })
      : null)
}
