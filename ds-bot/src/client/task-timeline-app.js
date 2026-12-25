// Task timeline Side App: the root task's requirement header plus one chronological
// stream of comments, task status/dispatch events and subagent sessions aggregated
// from the root and every subtask thread. Clicking any task opens its root timeline.
import { createElement as h, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { MarkdownText } from './dsh-primitives.js'
import { dateLocale, hostText, mdLabels, t } from './i18n.js'
import { ArrowUpIcon, CheckIcon, RefreshIcon } from './icons.js'
import { AgentChatIcon } from './side-app-icons.js'
import { assigneeBotOf } from './board-assignee.js'
import { BotMark } from './mark.js'
import { EMPTY_LIVE_ACTIVITY, EMPTY_LIVE_BOTS, isClaimedState, liveElapsedNode, liveIndicatorNode, livePhraseNode, liveStatusForAssignee, useNoActivity, useNoWork } from './board-live-status.js'
import { fetchBoardTaskTimeline, postBoardTaskComment } from './board-tasks-fetch.js'
import { isImeComposing } from './enter-key.js'

export const TASK_TIMELINE_POLL_MS = 5000
export const REQUIREMENT_COLLAPSED_MAX_HEIGHT = 150
const INPUT_MAX_HEIGHT = 160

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

const TASK_EVENT_LABEL_KEY = {
  'task.dispatched': 'Dispatched',
  'task.claimed': 'Claimed',
  'task.completed': 'Completed',
  'task.blocked': 'Blocked',
  'task.canceled': 'Canceled',
  'task.ready': 'Ready',
  'task.released': 'Released',
  'task.expired': 'Expired',
  'task.needs_changed': 'Dependencies changed',
  'task.archived': 'Archived',
}

const DELIVERY_TYPE_KEY = {
  comment: 'Comment',
  event: 'Status change',
  subagent: 'Subagent session',
}

const SUBAGENT_STATE_KEY = {
  started: 'Started',
  running: 'Running',
  ended: 'Ended',
  finished: 'Ended',
  completed: 'Ended',
  failed: 'Ended',
  stopped: 'Ended',
}

const EMPTY_TIMELINE = { rootId: '', requestedId: '', fromSubtask: false, requestedTitle: '', root: null, nodes: [] }

function textOf(value) {
  return typeof value === 'string' ? value : ''
}

function timeOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const ms = Date.parse(value)
    if (Number.isFinite(ms)) return ms
  }
  return 0
}

function formatWhen(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  try {
    return new Intl.DateTimeFormat(dateLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(ms)
  } catch {
    try { return new Date(ms).toISOString() } catch { return '' }
  }
}

function timeInfoOf(value) {
  const ms = timeOf(value)
  const raw = typeof value === 'string' ? value.trim() : ''
  if (ms <= 0) return { ms: 0, iso: '', label: raw, raw }
  const iso = (() => { try { return new Date(ms).toISOString() } catch { return '' } })()
  return { ms, iso, label: formatWhen(ms) || iso || raw, raw }
}

function clipTitle(text, max = 120) {
  const line = text.split(/\r?\n/).map(part => part.trim()).find(part => part !== '') ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function stateKeyOf(state) {
  const key = String(state ?? '').trim().toLowerCase()
  return Object.hasOwn(TASK_STATE_KEY, key) ? key : ''
}

function stateLabelOf(state) {
  const key = stateKeyOf(state)
  if (key !== '') return t(TASK_STATE_KEY[key])
  return String(state ?? '').trim() || t('Ready')
}

function assigneeOf(value) {
  const raw = textOf(value).trim()
  if (raw === '') return ''
  const plus = raw.lastIndexOf('+')
  return (plus >= 0 ? raw.slice(plus + 1) : raw).trim()
}

function authorNameOf(value) {
  if (typeof value === 'string') return value.trim()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
  const name = textOf(value.author?.name) || textOf(value.author?.handle)
    || textOf(value.by?.name) || textOf(value.by?.handle)
    || textOf(value.name) || textOf(value.handle)
  return name.trim()
}

function authorKindOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
  return (textOf(value.author?.kind) || textOf(value.kind)).trim().toLowerCase()
}

function needsOf(value) {
  if (!Array.isArray(value)) return []
  const out = []
  const seen = new Set()
  for (const raw of value) {
    if (raw === null || raw === undefined) continue
    const id = String(raw).trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function eventDetailOf(type, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return ''
  if (type === 'task.completed') return textOf(payload.result).trim()
  if (type === 'task.blocked' || type === 'task.canceled') return textOf(payload.reason).trim()
  if (type === 'task.needs_changed') {
    const needs = needsOf(payload.needs)
    return needs.length > 0 ? t('Needs: {ids}', { ids: needs.map(id => `#${id}`).join(', ') }) : ''
  }
  if (type === 'task.dispatched') {
    const member = textOf(payload.member).trim()
    return member === '' ? '' : `@${member}`
  }
  return ''
}

function subagentStateOf(raw) {
  const value = textOf(raw).trim()
  if (value === '') return { key: '', label: '' }
  const key = value.toLowerCase()
  const labelKey = SUBAGENT_STATE_KEY[key]
  return { key, label: labelKey ? t(labelKey) : value }
}

function taskInfoTitleOf(text, title) {
  const explicit = title.trim()
  if (explicit !== '') return explicit
  return clipTitle(text)
}

/**
 * Build the root-centered timeline model from the Host's `task-timeline` payload.
 * Accepts the aggregated contract (replies/events/subagentSessions with task fields)
 * and falls back to plain `message`/`replies` thread data when those are all present.
 */
export function buildTaskTimeline(payload, requestedTaskId = '') {
  const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {}
  const rawRoot = data.root && typeof data.root === 'object' && !Array.isArray(data.root) ? data.root : null
  const embeddedRoot = rawRoot?.message && typeof rawRoot.message === 'object' && !Array.isArray(rawRoot.message) ? rawRoot.message : null
  const message = data.message && typeof data.message === 'object' && !Array.isArray(data.message) ? data.message : embeddedRoot
  const rootInfo = embeddedRoot ?? (rawRoot && (rawRoot.task || rawRoot.state || rawRoot.title || rawRoot.text || rawRoot.needs) ? rawRoot : null)
  const requestedFallback = textOf(requestedTaskId).trim()
  const rootId = textOf(data.rootId).trim() || textOf(message?.id).trim() || textOf(rootInfo?.id).trim() || requestedFallback
  const requestedId = textOf(data.requestedId).trim() || requestedFallback || rootId

  const rootText = textOf(message?.text) || textOf(rootInfo?.text)
  const rootTitle = taskInfoTitleOf(
    rootText,
    textOf(message?.task?.title) || textOf(rootInfo?.task?.title) || textOf(rootInfo?.title) || textOf(message?.title),
  ) || `#${rootId}`
  const rootState = textOf(message?.task?.state).trim() || textOf(rootInfo?.task?.state).trim()
    || textOf(rootInfo?.state).trim() || textOf(message?.labels?.['board.task']).trim() || 'ready'
  const rootNeeds = needsOf(message?.task?.needs ?? rootInfo?.task?.needs ?? rootInfo?.needs)
  const rootCreated = message?.createdAt ?? rootInfo?.createdAt
  const root = {
    id: rootId,
    title: rootTitle,
    text: rootText,
    state: rootState,
    stateKey: stateKeyOf(rootState) || 'unknown',
    needs: rootNeeds,
    assignee: assigneeOf(message?.task?.for ?? rootInfo?.task?.for ?? rootInfo?.assignee ?? rootInfo?.for),
    author: authorNameOf(message) || authorNameOf(rootInfo),
    channel: (textOf(message?.channel) || textOf(rootInfo?.channel)).trim(),
    createdAt: timeOf(rootCreated),
    createdTime: timeInfoOf(rootCreated),
  }

  const rootClaimedAt = timeOf(message?.task?.claimedAt ?? rootInfo?.task?.claimedAt ?? rootInfo?.claimedAt)
  const taskInfo = new Map()
  taskInfo.set(rootId, {
    id: rootId,
    title: rootTitle,
    state: rootState,
    needs: rootNeeds,
    parent: textOf(rootInfo?.parent ?? message?.task?.parent).trim(),
    assignee: root.assignee,
    ...(rootClaimedAt > 0 ? { claimedAt: rootClaimedAt } : {}),
  })
  for (const raw of Array.isArray(data.tasks) ? data.tasks : []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const entryMessage = raw.message && typeof raw.message === 'object' && !Array.isArray(raw.message) ? raw.message : null
    const id = (textOf(raw.id) || textOf(entryMessage?.id)).trim()
    if (id === '') continue
    const title = taskInfoTitleOf(
      textOf(raw.text) || textOf(entryMessage?.text),
      textOf(raw.title) || textOf(raw.task?.title) || textOf(entryMessage?.task?.title) || textOf(entryMessage?.title),
    )
    const state = textOf(raw.state).trim() || textOf(raw.task?.state).trim() || textOf(entryMessage?.task?.state).trim()
    const needs = needsOf(raw.needs ?? raw.task?.needs ?? entryMessage?.task?.needs)
    const parent = (textOf(raw.parent) || textOf(raw.task?.parent) || textOf(entryMessage?.task?.parent)).trim()
    const assigneeRaw = [raw.assignee, raw.task?.for, raw.task?.assignee, raw.for, entryMessage?.task?.for, entryMessage?.task?.assignee, entryMessage?.assignee].find(value => typeof value === 'string' && value.trim() !== '')
    const assignee = assigneeOf(assigneeRaw)
    const claimedAt = timeOf(raw.claimedAt ?? raw.task?.claimedAt ?? entryMessage?.task?.claimedAt ?? entryMessage?.claimedAt)
    const previous = taskInfo.get(id)
    taskInfo.set(id, {
      id,
      title: previous?.title || title,
      state: previous?.state || state,
      needs: previous?.needs?.length ? previous.needs : needs,
      parent: previous?.parent || parent,
      assignee: previous?.assignee || assignee,
      ...(previous?.claimedAt || claimedAt ? { claimedAt: previous?.claimedAt || claimedAt } : {}),
    })
  }
  const knownTaskIds = new Set(taskInfo.keys())
  const requestedTitle = requestedId === rootId
    ? rootTitle
    : (textOf(data.requestedTitle).trim() || taskInfo.get(requestedId)?.title || '')

  const nodes = []
  const commentIds = new Set()
  let order = 0

  const addComment = (source, meta, timeValue) => {
    if (!source || typeof source !== 'object' || source.deleted === true) return
    if (source.task && typeof source.task === 'object') return
    const text = textOf(source.text).trim()
    if (text === '') return
    const id = textOf(source.id).trim()
    if (id !== '' && (commentIds.has(id) || knownTaskIds.has(id))) return
    if (id !== '') commentIds.add(id)
    const time = timeInfoOf(timeValue ?? source.createdAt)
    nodes.push({
      kind: 'comment',
      key: `comment:${id || order}`,
      order: order++,
      sortTime: time.ms > 0 ? time.ms : Number.MAX_SAFE_INTEGER,
      time: time.ms,
      iso: time.iso,
      timeLabel: time.label,
      rawTime: time.raw,
      cursor: null,
      taskId: meta.taskId,
      taskTitle: meta.taskTitle,
      taskState: meta.taskState,
      parent: meta.parent || '',
      isSubtask: meta.isSubtask,
      depth: meta.depth,
      author: authorNameOf(source) || meta.author || '—',
      authorKind: authorKindOf(source) || meta.authorKind || '',
      text,
    })
  }

  for (const raw of Array.isArray(data.replies) ? data.replies : []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    if (raw.task && typeof raw.task === 'object') continue
    const explicitTaskId = textOf(raw.taskId).trim()
    const reId = textOf(raw.re).trim()
    const taskId = explicitTaskId || (knownTaskIds.has(reId) ? reId : rootId)
    const info = taskInfo.get(taskId)
    const isSubtask = typeof raw.isSubtask === 'boolean' ? raw.isSubtask : taskId !== rootId
    addComment(raw, {
      taskId,
      taskTitle: textOf(raw.taskTitle).trim() || info?.title || '',
      taskState: textOf(raw.taskState).trim() || info?.state || '',
      parent: textOf(raw.parent).trim() || info?.parent || '',
      isSubtask,
      depth: Number.isFinite(raw.depth) ? raw.depth : (isSubtask ? 1 : 0),
    })
  }

  const subagentEvents = []
  for (const raw of Array.isArray(data.events) ? data.events : []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const type = textOf(raw.type).trim().toLowerCase()
    if (type === '' || type === 'task.created') continue
    const cursorValue = raw.cursor === null || raw.cursor === undefined || raw.cursor === '' ? NaN : Number(raw.cursor)
    const cursor = Number.isFinite(cursorValue) ? cursorValue : null
    if (type === 'task.subagent') {
      subagentEvents.push(raw)
      continue
    }
    if (type === 'message.posted') {
      const posted = raw.message && typeof raw.message === 'object' && !Array.isArray(raw.message) ? raw.message : null
      if (!posted) continue
      const explicitTaskId = textOf(raw.taskId).trim()
      const reId = textOf(posted.re).trim()
      const taskId = explicitTaskId || (knownTaskIds.has(reId) ? reId : rootId)
      const info = taskInfo.get(taskId)
      const isSubtask = typeof raw.isSubtask === 'boolean' ? raw.isSubtask : taskId !== rootId
      addComment(posted, {
        taskId,
        taskTitle: textOf(raw.taskTitle).trim() || info?.title || '',
        taskState: textOf(raw.taskState).trim() || info?.state || '',
        parent: textOf(raw.parent).trim() || info?.parent || '',
        isSubtask,
        depth: Number.isFinite(raw.depth) ? raw.depth : (isSubtask ? 1 : 0),
        author: authorNameOf(raw.actor),
        authorKind: authorKindOf(raw.actor),
      }, raw.createdAt)
      continue
    }
    if (!Object.hasOwn(TASK_EVENT_LABEL_KEY, type)) continue
    const eventMessage = raw.message && typeof raw.message === 'object' && !Array.isArray(raw.message) ? raw.message : null
    const explicitTaskId = textOf(raw.taskId).trim()
    const messageTaskId = eventMessage ? textOf(eventMessage.id).trim() : ''
    const taskId = explicitTaskId || messageTaskId || rootId
    const info = taskInfo.get(taskId)
    const isSubtask = typeof raw.isSubtask === 'boolean' ? raw.isSubtask : taskId !== rootId
    const time = timeInfoOf(raw.createdAt)
    if (type === 'task.claimed' && info && time.ms > 0 && !(info.claimedAt > 0)) info.claimedAt = time.ms
    nodes.push({
      kind: 'event',
      key: `event:${raw.cursor ?? order}:${type}`,
      order: order++,
      sortTime: time.ms > 0 ? time.ms : Number.MAX_SAFE_INTEGER,
      time: time.ms,
      iso: time.iso,
      timeLabel: time.label,
      rawTime: time.raw,
      cursor,
      eventType: type,
      label: t(TASK_EVENT_LABEL_KEY[type]),
      detail: eventDetailOf(type, raw.payload),
      taskId,
      taskTitle: textOf(raw.taskTitle).trim() || info?.title || '',
      taskState: textOf(raw.taskState).trim() || info?.state || '',
      parent: textOf(raw.parent).trim() || info?.parent || '',
      isSubtask,
      depth: Number.isFinite(raw.depth) ? raw.depth : (isSubtask ? 1 : 0),
      author: authorNameOf(raw.actor),
      authorKind: authorKindOf(raw.actor),
    })
  }

  const subagentSeen = new Set()
  const timelineSubagents = []
  const addSubagent = (raw, source) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
    const body = raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload) ? raw.payload : raw
    const sessionId = (textOf(raw.sessionId) || textOf(body.sessionId)).trim()
    if (sessionId !== '' && subagentSeen.has(sessionId)) return
    if (sessionId !== '') subagentSeen.add(sessionId)
    const eventMessage = raw.message && typeof raw.message === 'object' && !Array.isArray(raw.message) ? raw.message : null
    const explicitTaskId = textOf(raw.taskId).trim()
    const messageTaskId = eventMessage ? textOf(eventMessage.id).trim() : ''
    const taskId = explicitTaskId || messageTaskId || rootId
    const info = taskInfo.get(taskId)
    const isSubtask = typeof raw.isSubtask === 'boolean' ? raw.isSubtask : taskId !== rootId
    const time = timeInfoOf(raw.createdAt ?? raw.at ?? body.at ?? body.createdAt ?? body.time)
    const label = (textOf(raw.label) || textOf(raw.name) || textOf(body.label) || textOf(body.name)).trim()
    const stateValue = textOf(raw.state) || textOf(body.state)
    const state = subagentStateOf(stateValue)
    const subagentKey = `subagent:${sessionId || order}`
    const resolvedLabel = label || t('Subagent session')
    const resolvedTaskTitle = textOf(raw.taskTitle).trim() || info?.title || ''
    const resolvedTaskState = textOf(raw.taskState).trim() || info?.state || ''
    timelineSubagents.push({
      key: subagentKey,
      source,
      label: resolvedLabel,
      name: (textOf(raw.name) || textOf(body.name)).trim(),
      sessionId,
      state: state.key,
      taskId,
      taskTitle: resolvedTaskTitle,
      taskState: resolvedTaskState,
      startedAt: time.ms,
    })
    nodes.push({
      kind: 'subagent',
      key: subagentKey,
      order: order++,
      sortTime: time.ms > 0 ? time.ms : Number.MAX_SAFE_INTEGER,
      time: time.ms,
      iso: time.iso,
      timeLabel: time.label,
      rawTime: time.raw,
      cursor: null,
      source,
      label: resolvedLabel,
      sessionId,
      parentSessionId: (textOf(raw.parentSessionId) || textOf(body.parentSessionId)).trim(),
      subState: state.key,
      stateLabel: state.label,
      taskId,
      taskTitle: resolvedTaskTitle,
      taskState: resolvedTaskState,
      parent: textOf(raw.parent).trim() || textOf(body.parent).trim() || info?.parent || '',
      isSubtask,
      depth: Number.isFinite(raw.depth) ? raw.depth : (isSubtask ? 1 : 0),
    })
  }
  for (const raw of Array.isArray(data.subagentSessions) ? data.subagentSessions : []) addSubagent(raw, 'session')
  for (const raw of subagentEvents) addSubagent(raw, 'event')

  nodes.sort((left, right) => (
    left.sortTime - right.sortTime
    || ((left.cursor ?? Number.MAX_SAFE_INTEGER) - (right.cursor ?? Number.MAX_SAFE_INTEGER))
    || (left.order - right.order)
  ))

  return {
    rootId,
    requestedId,
    fromSubtask: requestedId !== '' && rootId !== '' && requestedId !== rootId,
    requestedTitle,
    root,
    tasks: [...taskInfo.values()],
    subagentSessions: timelineSubagents,
    nodes,
  }
}

/**
 * Live rows for the Task timeline: each claimed task in the chain (including a
 * claimed root) and each started subagent session whose task is still claimed.
 */
export function buildTaskLiveRows(timeline, { roster = null, workBots = null, activityMap = null } = {}) {
  const tasks = Array.isArray(timeline?.tasks) ? timeline.tasks : []
  const taskById = new Map(tasks.map(task => [task.id, task]))
  const rows = []
  for (const task of tasks) {
    if (!isClaimedState(task.state)) continue
    const status = liveStatusForAssignee({
      assignee: task.assignee,
      roster,
      workBots,
      activityMap,
      fallbackSince: task.claimedAt,
    })
    rows.push({
      key: `task:${task.id}`,
      kind: 'task',
      taskId: task.id,
      taskTitle: task.title || `#${task.id}`,
      agent: status.agentName,
      bot: status.bot,
      status,
    })
  }
  const subagents = Array.isArray(timeline?.subagentSessions) ? timeline.subagentSessions : []
  for (const subagent of subagents) {
    if (subagent.state !== 'started') continue
    const task = taskById.get(subagent.taskId)
    const taskState = task?.state ?? subagent.taskState
    if (!isClaimedState(taskState)) continue
    const status = liveStatusForAssignee({
      assignee: task?.assignee ?? '',
      roster,
      workBots,
      activityMap,
      fallbackSince: subagent.startedAt,
    })
    rows.push({
      key: `subagent:${subagent.sessionId || subagent.key || subagent.taskId || ''}`,
      kind: 'subagent',
      taskId: task?.id ?? subagent.taskId ?? '',
      taskTitle: task?.title || subagent.taskTitle || '',
      agent: subagent.label || subagent.name || t('Subagent session'),
      bot: status.bot,
      status,
    })
  }
  return rows
}

const agentAvatar = (name, roster, given = null) => {
  const bot = given ?? assigneeBotOf(name, roster)
  return bot
    ? h('span', { className: 'bt-name-ava', title: bot.name || name, 'aria-hidden': true }, h(BotMark, { bot, size: 15 }))
    : null
}

// Bare green check icon before a completed assignee name; shown even when no roster
// Bot matches, and silent to screen readers because the name text is already read.
const agentCheck = () => h('span', { className: 'bt-name-check', title: t('Completed'), 'aria-hidden': true }, h(CheckIcon))

function errorMessageOf(error) {
  if (error && typeof error.message === 'string' && error.message.trim() !== '') return error.message.trim()
  return String(error ?? 'Request failed')
}

function postErrorText(failure) {
  const message = hostText(errorMessageOf(failure))
  return message === '' ? t('Could not post comment') : `${t('Could not post comment')}: ${message}`
}

/**
 * One shared clamp/expand block used by the root requirement and every timeline
 * node content. Overflow is measured from the rendered content; short blocks keep
 * no control, and expanded state is owned by the parent keyed by `blockKey`.
 */
export function ExpandableTimelineBlock({
  blockKey,
  id,
  className,
  wrapperClassName = 'bt-timeline-block',
  expanded = false,
  onExpandedChange = () => {},
  measureKey = '',
  children,
}) {
  const [overflow, setOverflow] = useState(false)
  const bodyRef = useRef(null)
  const measure = useCallback(() => {
    const node = bodyRef.current
    if (!node) {
      setOverflow(false)
      return
    }
    const height = Number(node.scrollHeight) || 0
    setOverflow(height > REQUIREMENT_COLLAPSED_MAX_HEIGHT)
  }, [])

  useLayoutEffect(() => {
    measure()
  }, [measure, blockKey, measureKey])

  useEffect(() => {
    const run = () => measure()
    run()
    const win = typeof window !== 'undefined' ? window : null
    win?.addEventListener?.('resize', run)
    let observer = null
    if (typeof ResizeObserver === 'function' && bodyRef.current) {
      observer = new ResizeObserver(run)
      observer.observe(bodyRef.current)
    }
    return () => {
      win?.removeEventListener?.('resize', run)
      observer?.disconnect?.()
    }
  }, [measure, blockKey, measureKey])

  const collapsed = overflow && !expanded
  const onContentClick = (event) => {
    if (!collapsed) return
    const target = event?.target
    if (target && typeof target.closest === 'function' && target.closest('a,button,input,textarea,select,[role=link],[role=button]')) return
    onExpandedChange(blockKey, true)
  }

  return h('div', {
    className: wrapperClassName,
    'data-block-key': blockKey,
    'data-expanded': expanded ? 'true' : 'false',
    'data-overflow': overflow ? 'true' : 'false',
  },
    h('div', {
      id,
      ref: bodyRef,
      className,
      'data-collapsed': collapsed ? 'true' : undefined,
      'data-overflow': overflow ? 'true' : 'false',
      onClick: onContentClick,
    }, children),
    overflow
      ? h('div', { className: 'bt-timeline-req-toggle-row bt-timeline-block-toggle-row' },
          h('button', {
            type: 'button',
            className: 'bt-timeline-req-toggle bt-timeline-block-toggle',
            'aria-expanded': expanded,
            'aria-controls': id,
            onClick: (event) => {
              event?.preventDefault?.()
              event?.stopPropagation?.()
              onExpandedChange(blockKey, !expanded)
            },
          }, expanded ? t('Show less') : t('Show more')))
      : null)
}

function TimelineNode({ node, markdownLabels, expanded = false, onExpandedChange = () => {}, blockId }) {
  const taskLabel = node.taskTitle ? `#${node.taskId} ${node.taskTitle}` : `#${node.taskId}`
  const deliveryType = DELIVERY_TYPE_KEY[node.kind] || ''
  const marker = node.kind === 'comment'
    ? (node.authorKind === 'agent' ? 'comment-bot' : node.authorKind === 'person' ? 'comment-human' : 'comment-unknown')
    : node.kind === 'event'
      ? `event-${String(node.eventType ?? '').replace(/^task\./, '') || 'unknown'}`
      : 'subagent'
  const timeNode = h('time', {
    className: 'bt-timeline-time',
    dateTime: node.iso || undefined,
    title: node.iso || node.rawTime || undefined,
  }, node.timeLabel || node.rawTime || '—')
  const meta = []
  if (node.kind === 'comment') {
    meta.push(h('span', { key: 'author', className: 'bt-timeline-node-author' }, node.author))
    if (node.authorKind === 'agent') meta.push(h('span', { key: 'kind', className: 'bt-timeline-tag' }, t('Bot')))
  } else if (node.kind === 'event') {
    meta.push(h('span', { key: 'label', className: 'bt-timeline-event-label' }, node.label))
    if (node.author !== '') meta.push(h('span', { key: 'author', className: 'bt-timeline-node-author' }, node.author))
  } else if (node.kind === 'subagent') {
    meta.push(h('span', { key: 'label', className: 'bt-timeline-node-title' }, node.label))
    if (node.stateLabel !== '') {
      meta.push(h('span', { key: 'state', className: 'bt-timeline-substate', 'data-state': node.subState || 'unknown' }, node.stateLabel))
    }
  }
  let content = null
  if (node.kind === 'comment') {
    content = h(ExpandableTimelineBlock, {
      blockKey: node.key,
      id: blockId,
      wrapperClassName: 'bt-timeline-block bt-timeline-node-block',
      className: 'bt-timeline-md bt-timeline-node-md bt-timeline-block-content',
      expanded,
      onExpandedChange,
      measureKey: node.text,
    }, h(MarkdownText, { text: node.text, labels: markdownLabels }))
  } else if (node.kind === 'event') {
    if (node.detail !== '') {
      content = h(ExpandableTimelineBlock, {
        blockKey: node.key,
        id: blockId,
        wrapperClassName: 'bt-timeline-block bt-timeline-node-block',
        className: 'bt-timeline-detail bt-timeline-block-content',
        expanded,
        onExpandedChange,
        measureKey: node.detail,
      }, node.detail)
    }
  } else if (node.sessionId !== '') {
    content = h(ExpandableTimelineBlock, {
      blockKey: node.key,
      id: blockId,
      wrapperClassName: 'bt-timeline-block bt-timeline-node-block',
      className: 'bt-timeline-session bt-timeline-block-content',
      expanded,
      onExpandedChange,
      measureKey: node.sessionId,
    }, node.sessionId)
  }
  return h('article', {
    className: 'bt-timeline-node',
    'data-kind': node.kind,
    'data-delivery': node.isSubtask ? 'subtask' : 'root',
    'data-task-id': node.taskId,
    'data-task-title': node.taskTitle || undefined,
    'data-task-state': node.taskState || undefined,
    'data-parent-task': node.parent || undefined,
    'data-delivery-type': node.kind,
    'data-is-subtask': node.isSubtask ? 'true' : 'false',
    'data-time': node.iso || undefined,
    'data-event-type': node.kind === 'event' ? node.eventType : undefined,
    'data-author-kind': node.kind === 'comment' ? (node.authorKind || 'unknown') : undefined,
    'data-marker': marker,
    'data-substate': node.kind === 'subagent' ? (node.subState || undefined) : undefined,
  },
    h('div', { className: 'bt-timeline-node-head' },
      node.isSubtask ? h('span', { key: 'delivery', className: 'bt-timeline-tag', 'data-kind': 'delivery' }, t('Subtask delivery')) : null,
      node.isSubtask ? h('span', { key: 'subtask', className: 'bt-timeline-subtask', title: taskLabel }, taskLabel) : null,
      node.isSubtask && node.taskState === 'canceled'
        ? h('span', { key: 'state', className: 'bt-timeline-tag', 'data-kind': 'state', 'data-state': 'canceled' }, t('Canceled'))
        : null,
      node.kind === 'subagent'
        ? h('span', { key: 'icon', className: 'bt-timeline-node-icon', 'aria-hidden': true }, h(AgentChatIcon))
        : null,
      h('span', { key: 'type', className: 'bt-timeline-tag', 'data-kind': 'type' }, t(deliveryType)),
      timeNode),
    meta.length > 0 ? h('div', { className: 'bt-timeline-node-meta' }, meta) : null,
    content)
}

export function TaskTimelineView({
  taskId,
  sessionId = null,
  roster = null,
  actions = null,
  visible = true,
  pollMs = TASK_TIMELINE_POLL_MS,
  useActivity,
  useWork,
}) {
  const useReadActivity = useActivity ?? useNoActivity
  const useReadWork = useWork ?? useNoWork
  const activityMap = useReadActivity(map => map ?? EMPTY_LIVE_ACTIVITY)
  const workBots = useReadWork(work => work?.bots ?? EMPTY_LIVE_BOTS)
  const [payload, setPayload] = useState(null)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [expandedBlocks, setExpandedBlocks] = useState(() => new Set())

  const aliveRef = useRef(true)
  const taskRef = useRef(taskId)
  taskRef.current = taskId
  const draftRef = useRef(draft)
  const latestSeqRef = useRef(0)
  const latestRunningRef = useRef(false)
  const latestControllerRef = useRef(null)
  const loadLatestRef = useRef(null)
  const sendingRef = useRef(false)
  const rootIdRef = useRef('')
  const inputRef = useRef(null)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      latestSeqRef.current += 1
      latestControllerRef.current?.abort?.()
      latestControllerRef.current = null
    }
  }, [])

  const setDraftText = useCallback((next) => {
    draftRef.current = next
    setDraft(next)
    setSendError('')
  }, [])

  const loadLatest = useCallback(async ({ quiet = false, force = false } = {}) => {
    if (!taskId || !aliveRef.current) return
    if (latestRunningRef.current && !force) return
    latestControllerRef.current?.abort?.()
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    latestControllerRef.current = controller
    latestRunningRef.current = true
    const seq = latestSeqRef.current + 1
    latestSeqRef.current = seq
    const signal = controller?.signal
    if (!quiet) setError('')
    try {
      const next = await fetchBoardTaskTimeline(taskId, signal)
      if (!aliveRef.current || seq !== latestSeqRef.current || signal?.aborted) return
      setPayload(next)
      setError('')
    } catch (failure) {
      if (signal?.aborted || failure?.name === 'AbortError') return
      if (!aliveRef.current || seq !== latestSeqRef.current) return
      setError(errorMessageOf(failure))
    } finally {
      if (latestSeqRef.current === seq) {
        latestRunningRef.current = false
        if (latestControllerRef.current === controller) latestControllerRef.current = null
      }
    }
  }, [taskId])
  loadLatestRef.current = loadLatest

  useEffect(() => {
    setPayload(null)
    setError('')
    setDraft('')
    draftRef.current = ''
    setSending(false)
    sendingRef.current = false
    setSendError('')
    setExpandedBlocks(new Set())
    if (!taskId) return undefined
    void loadLatestRef.current?.({ quiet: false, force: true })
    return undefined
  }, [taskId])

  useEffect(() => {
    if (!taskId || !visible) return undefined
    let disposed = false
    const poll = () => {
      if (disposed || !aliveRef.current) return
      if (typeof document !== 'undefined' && document.hidden) return
      void loadLatestRef.current?.({ quiet: true })
    }
    const timer = typeof setInterval === 'function' ? setInterval(poll, pollMs) : null
    const onVisibility = () => {
      if (typeof document === 'undefined' || disposed || !aliveRef.current) return
      if (document.hidden) {
        latestSeqRef.current += 1
        latestControllerRef.current?.abort?.()
        latestControllerRef.current = null
        latestRunningRef.current = false
        return
      }
      poll()
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    void loadLatestRef.current?.({ quiet: true })
    return () => {
      disposed = true
      if (timer !== null) clearInterval(timer)
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
      latestSeqRef.current += 1
      latestControllerRef.current?.abort?.()
      latestControllerRef.current = null
      latestRunningRef.current = false
    }
  }, [taskId, visible, pollMs])

  const timeline = useMemo(() => (payload ? buildTaskTimeline(payload, taskId) : EMPTY_TIMELINE), [payload, taskId])
  const liveRows = buildTaskLiveRows(timeline, { roster, workBots, activityMap })
  rootIdRef.current = timeline.rootId
  const root = timeline.root
  const requirementId = `bt-timeline-req-${timeline.rootId || 'root'}`
  const rootBlockKey = timeline.rootId ? `root:${timeline.rootId}` : 'root'
  const blockKeys = useMemo(() => {
    const keys = new Set()
    if (timeline.rootId) keys.add(rootBlockKey)
    for (const node of timeline.nodes) keys.add(node.key)
    return keys
  }, [timeline, rootBlockKey])

  const onExpandedChange = useCallback((key, next) => {
    setExpandedBlocks((previous) => {
      if (previous.has(key) === next) return previous
      const updated = new Set(previous)
      if (next) updated.add(key)
      else updated.delete(key)
      return updated
    })
  }, [])

  useEffect(() => {
    setExpandedBlocks((previous) => {
      if (previous.size === 0) return previous
      let changed = false
      const next = new Set()
      for (const key of previous) {
        if (blockKeys.has(key)) next.add(key)
        else changed = true
      }
      return changed ? next : previous
    })
  }, [blockKeys])

  useLayoutEffect(() => {
    const node = inputRef.current
    if (!node || !node.style) return
    node.style.height = 'auto'
    const next = Math.min(node.scrollHeight || 0, INPUT_MAX_HEIGHT)
    if (next > 0) node.style.height = `${next}px`
  }, [draft, taskId])

  const send = useCallback(() => {
    const raw = draftRef.current ?? ''
    const text = raw.trim()
    const replyTo = rootIdRef.current
    if (text === '' || sendingRef.current || replyTo === '') return
    const target = taskRef.current
    sendingRef.current = true
    setSending(true)
    setSendError('')
    Promise.resolve()
      .then(() => postBoardTaskComment(text, replyTo))
      .then(() => {
        if (!aliveRef.current || taskRef.current !== target) return undefined
        if (draftRef.current === raw) {
          draftRef.current = ''
          setDraft('')
        }
        return loadLatestRef.current?.({ quiet: true, force: true })
      })
      .catch((failure) => {
        if (!aliveRef.current || taskRef.current !== target) return
        setSendError(postErrorText(failure))
      })
      .finally(() => {
        sendingRef.current = false
        if (aliveRef.current && taskRef.current === target) setSending(false)
      })
  }, [])

  const rootStateKey = root ? stateKeyOf(root.state) || 'unknown' : 'unknown'
  const assigneeBot = root && root.assignee !== '' ? assigneeBotOf(root.assignee, roster) : null
  const canChat = Boolean(assigneeBot && typeof actions?.openAgentChat === 'function' && timeline.rootId !== '')
  const labels = mdLabels()
  const sendDisabled = sending || draft.trim() === '' || timeline.rootId === ''
  const placeholder = t('Add a comment…')

  const metaItems = []
  if (root) {
    if (root.assignee !== '') {
      const rootAssigneeMark = rootStateKey === 'completed' ? agentCheck() : agentAvatar(root.assignee, roster, assigneeBot)
      metaItems.push(h('span', { key: 'assignee', className: 'bt-timeline-meta-item' },
        h('span', { className: 'bt-timeline-meta-key' }, t('Assignee')),
        h('span', { className: 'bt-timeline-meta-val' }, ...(rootAssigneeMark ? [rootAssigneeMark] : []), `@${root.assignee}`)))
    }
    if (root.needs.length > 0) {
      metaItems.push(h('span', { key: 'needs', className: 'bt-timeline-meta-item' },
        h('span', { className: 'bt-timeline-meta-key' }, t('Needs')),
        h('span', { className: 'bt-timeline-needs' },
          root.needs.map(id => h('span', { key: id, className: 'bt-timeline-need' }, `#${id}`)))))
    }
    if (root.createdTime.label !== '') {
      metaItems.push(h('span', { key: 'created', className: 'bt-timeline-meta-item' },
        h('span', { className: 'bt-timeline-meta-key' }, t('Created')),
        h('time', {
          className: 'bt-timeline-meta-val',
          dateTime: root.createdTime.iso || undefined,
          title: root.createdTime.iso || root.createdTime.raw || undefined,
        }, root.createdTime.label)))
    }
  }

  const rootHeader = root
    ? h('section', { className: 'bt-timeline-req', 'data-root-id': timeline.rootId, 'data-state': rootStateKey },
        h('div', { className: 'bt-timeline-req-head' },
          h('span', { className: 'bt-timeline-id' }, `#${timeline.rootId}`),
          h('span', { className: 'bt-timeline-state', 'data-state': rootStateKey },
            h('span', { className: 'bt-timeline-dot', 'aria-hidden': true }),
            h('span', null, stateLabelOf(root.state))),
          timeline.fromSubtask
            ? h('span', { className: 'bt-timeline-from' },
                `${t('From subtask #{id}', { id: timeline.requestedId })}${timeline.requestedTitle !== '' ? ` · ${timeline.requestedTitle}` : ''}`)
            : null),
        h('h2', { className: 'bt-timeline-req-title' }, root.title),
        h(ExpandableTimelineBlock, {
          blockKey: rootBlockKey,
          id: requirementId,
          wrapperClassName: 'bt-timeline-req-body bt-timeline-block',
          className: 'bt-timeline-md bt-timeline-req-md bt-timeline-block-content',
          expanded: expandedBlocks.has(rootBlockKey),
          onExpandedChange,
          measureKey: root.text || root.title,
        }, h(MarkdownText, { text: root.text || root.title, labels })),
        metaItems.length > 0 ? h('div', { className: 'bt-timeline-meta' }, metaItems) : null)
    : null

  const openLiveChat = (row) => {
    if (!row.bot || typeof actions?.openAgentChat !== 'function') return
    if (sessionId) actions.openAgentChat(row.bot.id, sessionId)
    else actions.openAgentChat(row.bot.id)
  }
  const liveSection = liveRows.length > 0
    ? h('div', { className: 'bt-timeline-live', 'aria-label': t('Status') },
        liveRows.map((row) => {
          const canChat = Boolean(row.bot && typeof actions?.openAgentChat === 'function')
          const taskLabel = `#${row.taskId}${row.taskTitle !== '' ? ` ${row.taskTitle}` : ''}`
          const rowAvatar = agentAvatar(row.agent, roster, row.kind === 'task' ? row.bot : null)
          const content = [
            h('span', { key: 'agent', className: 'bt-timeline-live-agent', title: row.agent },
              ...(rowAvatar ? [rowAvatar] : []),
              h('span', { className: 'bt-timeline-live-agent-name' }, row.agent)),
            h('span', { key: 'task', className: 'bt-timeline-live-task', title: taskLabel }, taskLabel),
            h('span', { key: 'state', className: 'bt-timeline-live-state', 'data-status': row.status.status },
              liveIndicatorNode(row.status),
              h('span', { key: 'phrase', className: 'bt-timeline-live-phrase', title: row.status.phrase }, livePhraseNode(row.status)),
              liveElapsedNode(row.status, 'bt-timeline-live-time')),
          ]
          const props = {
            key: row.key,
            className: 'bt-timeline-live-row',
            'data-live-kind': row.kind,
            'data-live-state': row.status.status,
            'data-task-id': row.taskId,
            'data-live-id': row.key,
          }
          return canChat
            ? h('button', { ...props, type: 'button', onClick: () => openLiveChat(row) }, content)
            : h('div', props, content)
        }))
    : null

  let body
  if (!taskId) {
    body = h('div', { className: 'bt-sapp-empty' },
      h('div', { className: 'bt-sapp-empty-title' }, t('Task timeline')))
  } else if (error === '' && payload === null) {
    body = h('div', { className: 'bt-sapp-empty', role: 'status' },
      h('span', { className: 'bt-shimmer' }, t('Loading…')))
  } else if (error !== '' && payload === null) {
    body = h('div', { className: 'bt-sapp-empty', role: 'alert' },
      h('div', { className: 'bt-sapp-empty-title' }, t('Could not load timeline')),
      h('div', { className: 'bt-sapp-empty-note' }, hostText(error)),
      h('button', {
        type: 'button',
        className: 'bt-soft bt-soft-sm',
        onClick: () => { void loadLatestRef.current?.({ quiet: false, force: true }) },
      }, t('Retry')))
  } else {
    body = h('div', { className: 'bt-side-scroll bt-timeline-scroll', role: 'log' },
      rootHeader,
      liveSection,
      timeline.nodes.length > 0
        ? h('div', { className: 'bt-timeline-list', role: 'list' },
            timeline.nodes.map(node => h('div', { key: node.key, className: 'bt-timeline-item', role: 'listitem' },
              h(TimelineNode, {
                node,
                markdownLabels: labels,
                expanded: expandedBlocks.has(node.key),
                onExpandedChange,
                blockId: `bt-timeline-node-${String(node.key).replace(/[^A-Za-z0-9_-]+/g, '-')}`,
              }))))
        : h('div', { className: 'bt-timeline-empty', role: 'status' }, t('No timeline entries yet')))
  }

  return h('div', { className: 'bt-timeline', 'data-app': 'task-timeline', 'data-task-id': taskId ?? '', 'aria-label': t('Task timeline') },
    h('div', { className: 'bt-sapp-bar bt-timeline-bar' },
      h('span', { className: 'bt-timeline-heading' }, t('Task timeline')),
      canChat
        ? h('button', {
            type: 'button',
            className: 'bt-soft bt-soft-sm bt-timeline-chat',
            onClick: () => {
              if (sessionId) actions.openAgentChat(assigneeBot.id, sessionId)
              else actions.openAgentChat(assigneeBot.id)
            },
          }, t('Agent chat'))
        : null,
      h('button', {
        type: 'button',
        className: 'bt-icon-btn',
        title: t('Refresh'),
        'aria-label': t('Refresh'),
        disabled: !taskId,
        onClick: () => { void loadLatestRef.current?.({ quiet: false, force: true }) },
      }, h(RefreshIcon))),
    error !== '' && payload !== null
      ? h('div', { className: 'bt-sapp-status', 'data-status': 'error', role: 'alert' },
          h('span', { className: 'bt-sapp-status-path' }, hostText(error)),
          h('button', {
            type: 'button',
            className: 'bt-sapp-retry',
            onClick: () => { void loadLatestRef.current?.({ quiet: false, force: true }) },
          }, t('Retry')))
      : null,
    body,
    taskId
      ? h('div', { className: 'bt-side-form bt-timeline-form' },
          h('textarea', {
            ref: inputRef,
            className: 'bt-side-input',
            rows: 1,
            value: draft,
            disabled: sending,
            placeholder,
            'aria-label': placeholder,
            onChange: (event) => setDraftText(event.target.value),
            onKeyDown: (event) => {
              if (sendingRef.current || isImeComposing(event)) return
              const plainEnter = event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
              if (!plainEnter) return
              event.preventDefault?.()
              send()
            },
          }),
          h('button', {
            type: 'button',
            className: 'bt-side-send',
            'aria-label': t('Send message'),
            title: t('Send message'),
            disabled: sendDisabled,
            'aria-busy': sending || undefined,
            onClick: send,
          }, h(ArrowUpIcon)),
          sendError !== '' ? h('p', { className: 'bt-side-fail', role: 'alert' }, sendError) : null)
      : null)
}
