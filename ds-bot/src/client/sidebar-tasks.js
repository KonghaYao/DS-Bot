// Open Board tasks mapped onto the sidebar's worker Bots, plus the silent 5s poller.
// Loaded only when the sidebar first subscribes so the mapping and fetching stay out of
// the eager bundle; every export is pure/testable without React or the DOM.
import { MAIN_BOT_LOGO } from './main-bot-logo.js'
export { MAIN_BOT_LOGO }

export const TASK_ROUTE = 'api/rs-board.read'
export const TASK_POLL_MS = 5000
export const TASK_OPEN_LIMIT = 200
export const TASK_SHORT_TITLE_MAX = 60

const TASK_PRIORITY = Object.freeze({ blocked: 0, claimed: 1, ready: 2, waiting: 3 })
const OPEN_STATES = new Set(Object.keys(TASK_PRIORITY))

const text = value => (typeof value === 'string' ? value : '')
const firstLine = value => text(value).split(/\r?\n/).map(part => part.trim()).find(part => part !== '') ?? ''
const clip = (value, max = TASK_SHORT_TITLE_MAX) => (value.length > max ? `${value.slice(0, max - 1)}…` : value)
const timeOf = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const ms = Date.parse(value)
    if (Number.isFinite(ms)) return ms
  }
  return 0
}

// Board actors are `<principal>+<name>`; a task matches a Bot by either the actor's
// name or the delegate_work label.
export function taskActorName(value) {
  const raw = text(value).trim()
  if (raw === '') return ''
  const plus = raw.lastIndexOf('+')
  return (plus >= 0 ? raw.slice(plus + 1) : raw).trim()
}

function nameKeys(value) {
  const base = taskActorName(value).toLowerCase()
  if (base === '') return []
  return [...new Set([base, base.replace(/\s+/g, '-'), base.replace(/-/g, ' ')])]
}

function blockedReasonOf(task) {
  if (text(task?.blockedReason).trim() !== '') return task.blockedReason.trim()
  const blocked = task?.blocked
  if (typeof blocked === 'string') return blocked.trim()
  if (blocked && typeof blocked === 'object') return (text(blocked.reason) || text(blocked.message)).trim()
  return ''
}

function normalizeRow(row) {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) return null
  const source = row.message && typeof row.message === 'object' && !Array.isArray(row.message) ? row.message : row
  const task = source.task && typeof source.task === 'object' && !Array.isArray(source.task) ? source.task : source
  const idRaw = source.id ?? row.id ?? task.id
  const id = idRaw === null || idRaw === undefined ? '' : String(idRaw).trim()
  if (id === '') return null
  const state = text(task.state).trim().toLowerCase()
  if (!OPEN_STATES.has(state)) return null
  const labels = source.labels && typeof source.labels === 'object' && !Array.isArray(source.labels)
    ? source.labels
    : (task.labels && typeof task.labels === 'object' && !Array.isArray(task.labels) ? task.labels : {})
  const body = text(source.text)
  const rawTitle = text(task.title).trim() || text(source.title).trim() || firstLine(body) || `#${id}`
  const fullTitle = text(task.title).trim() || text(source.title).trim() || body.trim() || rawTitle
  const reason = blockedReasonOf(task)
  const blocked = state === 'blocked' || reason !== '' || task.blocked === true
  const matches = new Set()
  for (const value of [task.for, source.assignee, task.claim?.actor, source.claim?.actor, source.claimant, labels.bot]) {
    for (const key of nameKeys(value)) matches.add(key)
  }
  const createdAt = timeOf(source.createdAt ?? row.createdAt ?? task.createdAt)
  const tooltip = [fullTitle, reason && reason !== fullTitle ? reason : ''].filter(Boolean).join('\n') || rawTitle
  return {
    id,
    title: clip(rawTitle),
    state,
    blocked,
    ...(reason !== '' ? { blockedReason: reason } : {}),
    full: fullTitle,
    tooltip,
    createdAt,
    matches: [...matches],
  }
}

/** Normalize Board open-task rows to open states only (ready/waiting/claimed/blocked). */
export function normalizeOpenTasks(rows) {
  const list = Array.isArray(rows) ? rows : (Array.isArray(rows?.tasks) ? rows.tasks : [])
  const seen = new Set()
  const out = []
  for (const row of list) {
    const task = normalizeRow(row)
    if (task === null || seen.has(task.id)) continue
    seen.add(task.id)
    out.push(task)
  }
  return out
}

export function taskPriority(task) {
  if (task?.blocked === true) return 0
  return TASK_PRIORITY[task?.state] ?? 9
}

function betterTask(left, right) {
  const byPriority = taskPriority(left) - taskPriority(right)
  if (byPriority !== 0) return byPriority < 0
  const byTime = (right?.createdAt ?? 0) - (left?.createdAt ?? 0)
  if (byTime !== 0) return byTime < 0
  const leftId = Number(left?.id)
  const rightId = Number(right?.id)
  if (Number.isFinite(leftId) && Number.isFinite(rightId) && leftId !== rightId) return leftId > rightId
  return String(left?.id ?? '') > String(right?.id ?? '')
}

function asTasks(input) {
  const list = Array.isArray(input) ? input : (Array.isArray(input?.tasks) ? input.tasks : [])
  return list.map((entry) => {
    if (entry && typeof entry === 'object' && Array.isArray(entry.matches)) return entry
    return normalizeRow(entry)
  }).filter(Boolean)
}

/** Best open task for a Bot name/handle (case- and space-insensitive). */
export function selectTaskForBot(input, bot) {
  const keys = new Set(nameKeys(typeof bot === 'string' ? bot : bot?.name ?? bot?.handle ?? ''))
  if (keys.size === 0) return null
  let best = null
  for (const task of asTasks(input)) {
    if (!task.matches.some(key => keys.has(key))) continue
    if (best === null || betterTask(task, best)) best = task
  }
  return best
}

/** Map every Bot match key to its best open task. */
export function mapOpenTasksByBot(input) {
  const out = {}
  for (const task of asTasks(input)) {
    for (const key of task.matches) {
      const current = out[key]
      if (current === undefined || betterTask(task, current)) out[key] = task
    }
  }
  return out
}

export function taskLine(task, label = 'Task') {
  if (task === null || task === undefined) return ''
  return task.title ? `${label} #${task.id} · ${task.title}` : `${label} #${task.id}`
}

/**
 * Task rows for a collapsed sidebar section, rendered into the section box below its
 * head (outside the lazily unmounted body). Only worker members (never the Main Bot)
 * with a current open task get a row, in section member order.
 */
export function renderSectionTasks(h, bots, roster, botTasks, t, actions) {
  const rows = bots
    .filter(bot => !(roster.mainBotId === bot.id || roster.mainBotIds?.includes(bot.id)))
    .map(bot => ({ bot, task: botTasks?.[bot.name?.trim().toLowerCase()] }))
    .filter(row => row.task)
  if (rows.length === 0) return null
  return h('div', { className: 'bt-sec-tasks' },
    rows.map(({ bot, task }) => {
      const label = `${bot.name} · ${t('Task')} #${task.id} · ${task.full}`
      return h('button', {
        type: 'button', className: 'bt-sec-task', 'data-task': task.id, title: label, 'aria-label': label,
        onClick: (event) => { event.stopPropagation(); actions.openSession(bot.id) },
        onKeyDown: (event) => event.stopPropagation(),
      },
      h('span', { className: 'bt-row-preview bt-row-task' },
        h('span', { className: 'bt-row-task-id' }, `${t('Task')} #${task.id}`),
        ' ',
        h('span', { className: 'bt-row-task-title' }, task.title),
        h('span', { className: 'bt-sec-task-bot' }, bot.name)))
    }))
}

/** Read open Board tasks through the Board plugin's read route. */
export async function fetchOpenBoardTasks(signal, fetchImpl) {
  const request = fetchImpl ?? (typeof fetch === 'function' ? fetch : null)
  if (typeof request !== 'function') throw new Error('fetch is unavailable')
  const params = new URLSearchParams({ view: 'tasks', state: 'open', limit: String(TASK_OPEN_LIMIT) })
  const response = await request(`${TASK_ROUTE}?${params}`, {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { accept: 'application/json' },
    signal,
  })
  if (!response || response.ok !== true) throw new Error(`HTTP ${response?.status ?? 0}`)
  const data = await response.json()
  return normalizeOpenTasks(Array.isArray(data?.tasks) ? data.tasks : [])
}

/**
 * Poll open tasks while subscribed: 5s timer, pause and abort while the page is hidden,
 * keep the last result on any failure, and clean up the timer/listener on unsubscribe.
 */
export function watchSidebarTasks(listener, options = {}) {
  const fetchTasks = options.fetchTasks ?? fetchOpenBoardTasks
  const intervalMs = options.intervalMs ?? TASK_POLL_MS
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
  const notify = tasks => listener({ ...tasks, __logo: MAIN_BOT_LOGO })
  const refresh = async () => {
    if (stopped || loading || doc?.hidden === true) return
    loading = true
    const own = ++generation
    const ctrl = Abort ? new Abort() : null
    controller = ctrl
    try {
      const rows = await fetchTasks(ctrl?.signal)
      if (stopped || own !== generation) return
      const next = mapOpenTasksByBot(rows)
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        current = next
        notify(current)
      }
    } catch {
      // The Board plugin may be absent or briefly unavailable: keep the last snapshot.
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
  notify(current)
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
