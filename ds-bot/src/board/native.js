// DSH-native Board store. No HTTP board, no VB binary, no API URL.
// The store is a thin, testable layer over the DSH storage-domain tables.

import { randomUUID as nodeRandomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { userInfo } from 'node:os'
import { buildTaskChain, normalizeBoardTasks } from '../shared/board-tasks.js'

export const BOARD_TABLES = [
  'messages',
  'events',
  'mirror',
  'attachments',
  'inbox',
  'follows',
  'schedules',
  'watchers',
  'schemas',
  'grants',
  'members',
  'meta',
]

const COLLECTION_TABLES = [
  ['inbox', () => ({})],
  ['follows', () => []],
  ['schedules', () => ({})],
  ['watchers', () => []],
  ['schemas', () => []],
  ['grants', () => []],
  ['members', () => []],
]

const MAX_TEXT = 10_000
export const BOARD_MAX_TEXT = MAX_TEXT
const MAX_TITLE = 120
const MAX_TASK_TITLE = 200
const LEASE_MS = 15 * 60_000
const OPEN_STATES = new Set(['ready', 'waiting', 'claimed', 'blocked'])
const TERMINAL_STATES = new Set(['completed', 'failed', 'canceled', 'archived'])
const TASK_STATUS_ORDER = ['ready', 'waiting', 'claimed', 'blocked', 'completed', 'failed', 'canceled', 'archived']
const TASK_STATUS_RANK = new Map(TASK_STATUS_ORDER.map((status, index) => [status, index]))
const SESSION_STATUS_RANK = 8
const MESSAGE_STATUS_RANK = 9

const ISO = (value) => new Date(value).toISOString()
const array = (value) => (Array.isArray(value) ? value : [])
const object = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})
const cleanTitle = (value, max = MAX_TITLE) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max).trim() : ''
const cleanChannel = (value) => (typeof value === 'string' ? value.trim().replace(/^#\s*/, '') : '')
const cleanText = (value) => (typeof value === 'string' ? value : '')
const titleOfMessage = (message) => {
  const taskTitle = typeof message?.task?.title === 'string' ? message.task.title.trim() : ''
  if (taskTitle) return taskTitle
  return typeof message?.title === 'string' ? message.title.trim() : ''
}
const compareTime = (a, b) => Date.parse(a) - Date.parse(b)
const normalizeSort = (view, sort) => {
  const value = String(sort || '')
  if (value === 'status' || value === 'status-desc') return value
  if (value === 'time' || value === 'latest') return 'time'
  return view === 'tasks' ? 'status' : 'time'
}
const rowRoot = (row) => row.first || row.message
const rowActivity = (row) => row.last?.createdAt || rowRoot(row)?.createdAt || ''
const statusRank = (message) => {
  if (message?.task) return TASK_STATUS_RANK.get(message.task.state) ?? 97
  return message?.labels?.kind === 'dsh-session' ? SESSION_STATUS_RANK : MESSAGE_STATUS_RANK
}
const sortBoardRows = (rows, view, sort) => {
  const effective = normalizeSort(view, sort)
  const statusMode = effective === 'status' || effective === 'status-desc'
  const direction = effective === 'status-desc' ? -1 : 1
  rows.sort((a, b) => {
    const aRoot = rowRoot(a)
    const bRoot = rowRoot(b)
    if (statusMode) {
      // Non-task threads stay last in both status directions: sorting is for
      // grouping task states, not for mixing ordinary messages into them.
      if (Boolean(aRoot?.task) !== Boolean(bRoot?.task)) return aRoot?.task ? -1 : 1
      if (aRoot?.task && bRoot?.task) {
        const byStatus = (statusRank(aRoot) - statusRank(bRoot)) * direction
        if (byStatus) return byStatus
      } else if (!aRoot?.task && !bRoot?.task) {
        const byKind = statusRank(aRoot) - statusRank(bRoot)
        if (byKind) return byKind
      }
    }
    if (view === 'inbox') {
      return Date.parse(b.at || 0) - Date.parse(a.at || 0) || String(b.thread || '').localeCompare(String(a.thread || ''))
    }
    if (view === 'tasks') {
      return Number(b.message?.id || 0) - Number(a.message?.id || 0)
    }
    return (
      compareTime(rowActivity(b), rowActivity(a)) ||
      Number(b.message?.id || b.first?.id || 0) - Number(a.message?.id || a.first?.id || 0)
    )
  })
  return rows
}

export function defaultMe(username = defaultUsername()) {
  const principal = `local:user:${username}`
  return {
    actor: principal,
    principal,
    kind: 'person',
    handle: username,
    name: username,
    avatar: null,
    profile: null,
    can: { '*': ['read', 'post', 'react', 'label', 'sync', 'manage'] },
  }
}

function defaultUsername() {
  try {
    return userInfo().username || process.env.USER || process.env.USERNAME || 'dsh'
  } catch {
    return process.env.USER || process.env.USERNAME || 'dsh'
  }
}

export function channelForCwd(cwd) {
  const name = typeof cwd === 'string' && cwd.trim() ? basename(cwd.trim()) : ''
  return name ? `dsh/${name.replace(/\s+/g, '-')}` : 'dsh'
}

export function textOfContent(content) {
  return array(content)
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

export function boardTaskPrompt(message, member = {}) {
  const task = message?.task || {}
  const id = message?.id ?? task.id ?? ''
  const handle = member.handle || 'agent'
  const name = member.name || handle
  const title = titleOfMessage(message)
  return [
    `你是 Board 成员「${name}」（DSH agent 名：${handle}）。`,
    member.role ? `角色：${member.role}` : '',
    member.instructions ? `成员说明：\n${member.instructions}` : '',
    '',
    `Board 任务 #${id} 已指派给你。`,
    title ? `任务标题：${title}` : '',
    `任务内容：${message?.text || ''}`,
    '',
    '请使用 Board 工具执行：',
    `1. 先调用 board_task({ action: "claim", id: "${id}" })，不要传 as；Board 会按你的 DSH agent 名识别。`,
    '2. 完成工作后调用 board_task({ action: "complete", id: "...", result: "..." })。',
    '3. 如果不能完成，使用 block 说明原因，不要把任务转交其他成员。',
  ]
    .filter(Boolean)
    .join('\n')
}

export function parseDuration(value, now = Date.now()) {
  if (typeof value !== 'string' || !value.trim()) return null
  const text = value.trim()
  const instant = Date.parse(text)
  if (Number.isFinite(instant)) return new Date(instant).toISOString()
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/i.exec(text)
  if (!match) return null
  const factor = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[
    match[2].toLowerCase()
  ]
  return new Date(now + Number(match[1]) * factor).toISOString()
}

export function createBoardStore({
  tables,
  me = defaultMe(),
  now = () => new Date(),
  uuid = () => nodeRandomUUID(),
}) {
  if (!tables) throw new Error('createBoardStore: tables are required')
  for (const name of BOARD_TABLES) {
    if (!tables[name]) throw new Error(`createBoardStore: missing table ${name}`)
  }

  const t = tables
  let state
  let queue = Promise.resolve()

  const enqueue = (fn) => {
    const run = queue.then(fn, fn)
    queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }
  const nowIso = () => ISO(now())
  const currentMs = () => {
    const value = now()
    return value instanceof Date ? value.getTime() : new Date(value).getTime()
  }
  const nextMessageId = () => {
    const id = String(state.nextId)
    state.nextId += 1
    return id
  }
  const nextEventCursor = () => {
    state.seq += 1
    return String(state.seq)
  }
  const saveState = () => t.meta.put('state', state)
  const collection = (name) => t[name].get('all')
  const saveCollection = (name, value) => t[name].put('all', value)

  function cleanMemberHandle(value) {
    const handle = String(value || '').trim().toLowerCase()
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(handle)) {
      throw new Error('成员句柄需为 1-32 位小写字母/数字/中划线，且以字母开头')
    }
    return handle
  }

  function cleanAgentOptions(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const out = {}
    for (const key of ['provider', 'model', 'reasoningEffort']) {
      if (typeof value[key] === 'string' && value[key].trim()) out[key] = value[key].trim()
    }
    if (Number.isFinite(value.maxTokens) && value.maxTokens > 0) out.maxTokens = Math.floor(value.maxTokens)
    return Object.keys(out).length ? out : null
  }

  function memberList() {
    return array(collection('members'))
      .filter((member) => member && typeof member.handle === 'string')
      .sort((a, b) => String(a.name || a.handle).localeCompare(String(b.name || b.handle), 'zh-CN') || a.handle.localeCompare(b.handle))
  }

  function memberByHandle(value) {
    const handle = String(value || '').trim().toLowerCase()
    return memberList().find((member) => member.handle === handle) || null
  }

  function memberActorId(handle) {
    return `${state.me.principal}+${handle}`
  }

  function actorFor(profile) {
    const name = typeof profile === 'string' ? profile.trim() : ''
    const principal = state.me.principal
    if (!name) {
      return {
        by: { actor: principal, principal, profile: null },
        author: {
          kind: 'person',
          handle: state.me.handle,
          name: state.me.name,
          avatar: null,
          verified: true,
        },
        eventActor: {
          id: principal,
          kind: 'person',
          handle: state.me.handle,
          name: state.me.name,
          avatar: null,
          verified: true,
        },
      }
    }
    const display = name === 'dsh' ? 'DSH' : name
    const id = `${principal}+${name}`
    return {
      by: { actor: id, principal, profile: name },
      author: {
        kind: 'agent',
        handle: `${state.me.handle}/${name}`,
        name: display,
        avatar: null,
        via: { name: state.me.handle, environment: null },
        verified: true,
      },
      eventActor: {
        id,
        kind: 'agent',
        handle: `${state.me.handle}/${name}`,
        name: display,
        avatar: null,
        via: { name: state.me.handle, environment: null },
        verified: true,
      },
    }
  }

  const isLegacyDshAuthor = (message) => {
    const author = object(message?.author)
    const by = object(message?.by)
    const labels = object(message?.labels)
    if (labels['relay.role'] !== undefined || labels['relay.from'] !== undefined) return false
    return author.kind === 'agent' && (author.name === 'DSH' || by.profile === 'dsh')
  }

  function makeMessage({
    id,
    channel,
    text,
    re = null,
    replyTo = null,
    thread,
    labels = {},
    by,
    author,
    createdAt,
    origin = null,
    task,
    attachments = [],
    blocks = [],
  }) {
    const numeric = /^\d+$/.test(String(id)) ? Number(id) : null
    return {
      channel,
      text,
      re,
      replyTo,
      thread,
      labels,
      reactions: {},
      by,
      noSync: false,
      origin,
      from: null,
      createdAt,
      editedAt: null,
      deleted: false,
      undelivered: {},
      attachments,
      links: [],
      blocks,
      id: String(id),
      version: numeric || 1,
      revision: numeric || 1,
      author,
      ...(task ? { task } : {}),
    }
  }

  async function pushEvent(type, payload, actor, message, createdAt = nowIso(), taskId) {
    const cursor = nextEventCursor()
    const resolvedTaskId = taskId ?? (message?.task ? String(message.id) : undefined)
    const event = {
      cursor,
      type,
      createdAt,
      payload,
      ...(actor ? { actor } : {}),
      ...(resolvedTaskId !== undefined ? { taskId: resolvedTaskId } : {}),
      ...(message ? { message } : {}),
    }
    await t.events.put(cursor, event)
    return event
  }

  function messageById(id) {
    const key = String(id ?? '')
    if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error('无效的消息 ID')
    const message = t.messages.get(key)
    if (!message) throw new Error(`消息 ${key} 不存在`)
    return message
  }

  function rootOf(message) {
    if (!message.re) return message
    const parent = t.messages.get(String(message.re))
    return parent || message
  }

  function threadMessages(root) {
    return [...t.messages.entries()]
      .map(([, message]) => message)
      .filter((message) => message.thread === root.thread)
      .sort((a, b) => {
        if (a.id === root.id) return -1
        if (b.id === root.id) return 1
        const time = compareTime(a.createdAt, b.createdAt)
        return time || Number(a.id) - Number(b.id)
      })
  }

  function summary(root) {
    const messages = threadMessages(root)
    const replies = messages.filter((m) => m.id !== root.id && !m.deleted)
    return {
      message: root,
      replies: replies.length,
      last: replies.at(-1) || null,
    }
  }

  function claimExpired(task, at = currentMs()) {
    return (
      task?.state === 'claimed' &&
      Boolean(task.claim?.until) &&
      Date.parse(task.claim.until) <= at
    )
  }

  function effectiveTaskMessage(message) {
    if (!claimExpired(message?.task)) return message
    return {
      ...message,
      task: { ...message.task, state: 'ready', claim: null, dispatch: null },
      labels: { ...object(message.labels), 'board.task': 'ready' },
    }
  }

  function addTasksNeedsState(task, needs) {
    task.needs = needs
    if (TERMINAL_STATES.has(task.state) || task.state === 'blocked') return task.state
    if (task.state === 'claimed') return task.state
    const waiting = needs.some((id) => {
      const target = t.messages.get(String(id))
      return !target?.task || target.task.state !== 'completed'
    })
    task.state = waiting ? 'waiting' : 'ready'
    return task.state
  }

  function taskMessage(id) {
    const message = messageById(id)
    const root = rootOf(message)
    if (!root.task) throw new Error(`消息 ${root.id} 不是任务`)
    return root
  }

  function findDelegatedTaskMessage(workRef) {
    const ref = cleanText(workRef).trim().replace(/^#\s*/, '').toLowerCase()
    if (!ref) return null
    let found = null
    for (const [, message] of t.messages.entries()) {
      if (!message?.task || message.deleted) continue
      if (message.labels?.source !== 'delegate_work') continue
      const label = cleanText(message.labels?.work).trim().replace(/^#\s*/, '').toLowerCase()
      if (label !== ref) continue
      if (found === null || Number(message.id) > Number(found.id)) found = message
    }
    return found
  }

  function writeTaskState(message, task, stateName) {
    task.state = stateName
    message.task = task
    message.labels = { ...object(message.labels), 'board.task': stateName }
    message.version = (Number(message.version) || 0) + 1
    message.revision = (Number(message.revision) || 0) + 1
  }

  const TASK_PARENT_ID_RE = /^[A-Za-z0-9_-]+$/
  const cleanTaskParent = (value) => {
    if (value === undefined || value === null) return ''
    if (typeof value !== 'string') throw new Error('父任务 ID 必须是字符串')
    return value.trim()
  }
  const validateTaskParent = (value, selfId) => {
    const parentId = cleanTaskParent(value)
    if (parentId === '') return ''
    if (!TASK_PARENT_ID_RE.test(parentId)) throw new Error('无效的父任务 ID')
    if (selfId !== undefined && parentId === selfId) throw new Error('父任务不能是任务自身')
    const target = t.messages.get(parentId)
    if (!target || target.deleted) throw new Error(`父任务 ${parentId} 不存在`)
    if (!target.task) throw new Error(`父任务 ${parentId} 不是任务`)
    if (selfId !== undefined) {
      const seen = new Set()
      let cursor = parentId
      while (cursor !== undefined && cursor !== null && cursor !== '') {
        if (cursor === selfId) throw new Error('父子关系不能成环')
        if (seen.has(cursor)) break
        seen.add(cursor)
        const message = t.messages.get(String(cursor))
        if (!message?.task) break
        cursor = typeof message.task.parent === 'string' ? message.task.parent.trim() : ''
      }
    }
    return parentId
  }

  function followMatches(follow, root) {
    return (
      follow?.thread === root.id ||
      (typeof follow?.channel === 'string' &&
        (root.channel === follow.channel || root.channel.startsWith(`${follow.channel}/`)))
    )
  }

  function inboxItems() {
    return object(collection('inbox'))
  }

  function lastVisibleMessage(root) {
    const messages = threadMessages(root).filter((message) => !message.deleted)
    return messages.at(-1) || root
  }

  async function updateInbox(root, { unread = 0, reasons = [], snoozed } = {}) {
    const items = inboxItems()
    const existing = items[root.id]
    const now = nowIso()
    const item = {
      reader: state.me.principal,
      thread: root.id,
      message: null,
      reasons: [...new Set([...(existing?.reasons || []), ...reasons])],
      unread: Math.max(0, (existing?.unread || 0) + unread),
      unreadFrom: existing?.unreadFrom || null,
      unreadTask: existing?.unreadTask || null,
      snoozed: snoozed !== undefined ? snoozed : existing?.snoozed || null,
      at: now,
      version: (existing?.version || 0) + 1,
    }
    items[root.id] = item
    await saveCollection('inbox', items)
  }

  async function notifyInbox(message) {
    const root = rootOf(message)
    const items = inboxItems()
    const follows = array(collection('follows'))
    const self = message.by?.actor === state.me.actor
    const followed = follows.some((follow) => followMatches(follow, root))
    const hasItem = !!items[root.id]
    if (!hasItem && !followed) return
    const unread = self ? 0 : 1
    await updateInbox(root, {
      unread,
      reasons: root.task ? ['task'] : followed ? ['channel'] : ['thread'],
    })
  }

  function actorList() {
    const me = state.me
    const actors = new Map()
    const add = (id, kind, handle, name, avatar, via) => {
      if (!id) return
      if (!actors.has(id)) {
        actors.set(id, {
          id,
          kind,
          handle,
          name,
          avatar: avatar ?? null,
          ...(via ? { via } : {}),
          verified: true,
        })
      }
    }
    add(me.actor, me.kind, me.handle, me.name, me.avatar)
    const addAssigned = (id) => {
      if (typeof id !== 'string' || !id.startsWith(`${me.principal}+`)) return
      const profile = id.slice(me.principal.length + 1)
      if (!profile) return
      const context = actorFor(profile)
      add(id, context.author.kind, context.author.handle, context.author.name, context.author.avatar, context.author.via)
    }
    for (const [, message] of t.messages.entries()) {
      const author = message.author || {}
      const by = message.by || {}
      const id = by.actor || (author.kind === 'person' ? by.principal : null)
      if (id) add(id, author.kind || 'agent', author.handle, author.name, author.avatar, author.via)
      if (message.task) {
        addAssigned(message.task.for)
        addAssigned(message.task.claim?.actor)
      }
    }
    return [...actors.values()].sort((a, b) =>
      (a.name || '').localeCompare(b.name || '', 'zh-CN') || (a.handle || '').localeCompare(b.handle || ''),
    )
  }

  function channelList() {
    const channels = new Map()
    for (const [, message] of t.messages.entries()) {
      if (!message.channel) continue
      const row = channels.get(message.channel) || { path: message.channel, threads: new Set(), messages: 0 }
      row.threads.add(message.thread)
      row.messages += 1
      channels.set(message.channel, row)
    }
    return [...channels.values()]
      .map((row) => ({ path: row.path, threads: row.threads.size, messages: row.messages }))
      .sort((a, b) => a.path.localeCompare(b.path))
  }

  function messageActorId(message) {
    const by = object(message?.by)
    const author = object(message?.author)
    if (typeof by.actor === 'string' && by.actor.trim()) return by.actor.trim()
    if (author.kind === 'person' && typeof by.principal === 'string' && by.principal.trim()) return by.principal.trim()
    if (typeof author.handle === 'string' && author.handle.trim()) return author.handle.trim()
    if (typeof author.name === 'string' && author.name.trim()) return author.name.trim()
    return ''
  }

  // Aggregate one channel (group) in a single pass over the message table: no per-thread
  // table scans, no schema change, and old messages without task/title fields still work.
  function channelSummary(channel) {
    const target = typeof channel === 'string' ? channel.trim() : ''
    if (!target) throw new Error('频道不能为空')
    const membersByActor = new Map(memberList().map((member) => [memberActorId(member.handle), member]))
    const descriptors = new Map()
    const actorDescriptor = (id, hint = null) => {
      const key = typeof id === 'string' ? id.trim() : ''
      if (!key) return null
      if (descriptors.has(key)) return descriptors.get(key)
      const member = membersByActor.get(key) || null
      const isMe = key === state.me.actor || key === state.me.principal
      const profile = key.startsWith(`${state.me.principal}+`) ? key.slice(state.me.principal.length + 1) : ''
      const contextAuthor = !isMe && profile ? actorFor(profile).author : null
      const hintAuthor = hint && typeof hint === 'object' && !Array.isArray(hint) ? hint : null
      const kindRaw = isMe ? state.me.kind : (contextAuthor?.kind || hintAuthor?.kind || 'agent')
      const handle = member?.handle || contextAuthor?.handle || hintAuthor?.handle || (isMe ? state.me.handle : profile || key)
      const name = member?.name || contextAuthor?.name || hintAuthor?.name || (isMe ? state.me.name || state.me.handle : profile || handle || key)
      const descriptor = {
        id: key,
        kind: kindRaw === 'person' ? 'person' : 'agent',
        handle: typeof handle === 'string' ? handle : '',
        name: typeof name === 'string' && name ? name : key,
        role: member?.role || '',
      }
      descriptors.set(key, descriptor)
      return descriptor
    }
    const stats = new Map()
    const statsFor = (id) => {
      let entry = stats.get(id)
      if (!entry) {
        entry = { messages: 0, tasks: 0, threads: new Set() }
        stats.set(id, entry)
      }
      return entry
    }
    const threads = new Map()
    const threadParticipants = new Map()
    const joinThread = (id, threadId) => {
      if (!id) return
      let set = threadParticipants.get(threadId)
      if (!set) {
        set = new Set()
        threadParticipants.set(threadId, set)
      }
      set.add(id)
      statsFor(id).threads.add(threadId)
    }
    let messagesTotal = 0
    for (const [, message] of t.messages.entries()) {
      if (!message || message.channel !== target) continue
      messagesTotal += 1
      const threadId = message.thread
      let bucket = threads.get(threadId)
      if (!bucket) {
        bucket = { root: null, messages: [] }
        threads.set(threadId, bucket)
      }
      bucket.messages.push(message)
      if (!message.re) bucket.root = message
      const authorId = messageActorId(message)
      if (authorId) {
        actorDescriptor(authorId, message.author)
        statsFor(authorId).messages += 1
        joinThread(authorId, threadId)
      }
      if (message.task) {
        const taskActors = new Set([
          typeof message.task.for === 'string' ? message.task.for : '',
          typeof message.task.claim?.actor === 'string' ? message.task.claim.actor : '',
        ].filter(Boolean))
        for (const id of taskActors) {
          actorDescriptor(id)
          statsFor(id).tasks += 1
          joinThread(id, threadId)
        }
      }
    }
    const threadRows = []
    for (const [threadId, bucket] of threads) {
      const rootRaw = bucket.root
      if (!rootRaw || rootRaw.deleted) continue
      const root = effectiveTaskMessage(rootRaw)
      const sorted = bucket.messages.slice().sort((a, b) => {
        if (a.id === root.id) return -1
        if (b.id === root.id) return 1
        return compareTime(a.createdAt, b.createdAt) || Number(a.id) - Number(b.id)
      })
      const replies = sorted.filter((message) => message.id !== root.id && !message.deleted)
      const last = replies.at(-1) || null
      const authorId = messageActorId(root)
      const author = authorId ? actorDescriptor(authorId, root.author) : null
      const assigneeId = typeof root.task?.for === 'string' ? root.task.for : ''
      const claimantId = typeof root.task?.claim?.actor === 'string' ? root.task.claim.actor : ''
      const assignee = assigneeId ? actorDescriptor(assigneeId) : null
      const claimant = claimantId ? actorDescriptor(claimantId) : null
      const kind = root.task ? 'task' : root.labels?.kind === 'dsh-session' ? 'session' : 'discussion'
      const title = titleOfMessage(root) || cleanTitle(root.text, 120) || `#${root.id}`
      const summary = cleanTitle(root.text, 240)
      threadRows.push({
        id: root.id,
        thread: root.thread,
        message: root,
        kind,
        title,
        summary,
        author,
        owner: root.task ? (assignee || claimant || null) : author,
        assignee,
        claimant,
        replies: replies.length,
        last,
        lastAt: last?.createdAt || root.createdAt || '',
        participants: [...(threadParticipants.get(threadId) || [])].sort(),
        taskState: root.task?.state || null,
        parent: root.task?.parent || null,
        needs: root.task ? array(root.task.needs) : [],
        taskTitle: root.task?.title || '',
      })
    }
    threadRows.sort((a, b) => (
      (Date.parse(b.lastAt) || 0) - (Date.parse(a.lastAt) || 0)
      || Number(b.id) - Number(a.id)
    ))
    const participantRows = [...stats.entries()].map(([id, entry]) => ({
      ...actorDescriptor(id),
      messages: entry.messages,
      tasks: entry.tasks,
      threads: entry.threads.size,
    }))
    participantRows.sort((a, b) => (
      String(a.name || a.handle || '').localeCompare(String(b.name || b.handle || ''), 'zh-CN')
      || String(a.handle || '').localeCompare(String(b.handle || ''))
      || String(a.id).localeCompare(String(b.id))
    ))
    return {
      channel: target,
      totals: {
        threads: threads.size,
        messages: messagesTotal,
        participants: participantRows.length,
      },
      participants: participantRows,
      threads: threadRows,
    }
  }

  const TIMELINE_MAX_EVENTS = 800
  const SUBAGENT_TASK_STATES = new Set(['claimed', 'ready', 'waiting'])

  const parseTime = (value) => {
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value !== 'string' || value.trim() === '') return 0
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : 0
  }

  const compareTimeThenId = (a, b) => {
    const time = parseTime(a?.createdAt) - parseTime(b?.createdAt)
    if (time !== 0) return time
    const left = String(a?.id ?? '')
    const right = String(b?.id ?? '')
    const leftNumber = /^\d+$/.test(left) ? Number(left) : null
    const rightNumber = /^\d+$/.test(right) ? Number(right) : null
    if (leftNumber !== null && rightNumber !== null && leftNumber !== rightNumber) return leftNumber - rightNumber
    if (leftNumber !== null && rightNumber === null) return -1
    if (leftNumber === null && rightNumber !== null) return 1
    return left.localeCompare(right)
  }

  const nameKeys = (value) => {
    const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
    if (raw === '') return []
    const slug = raw.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    return slug !== '' && slug !== raw ? [raw, slug] : [raw]
  }

  const matchesNameKeys = (value, keys) => nameKeys(value).some((key) => keys.has(key))

  const eventTaskId = (event) => {
    if (event?.taskId !== undefined) return String(event.taskId)
    if (event?.message?.task) return String(event.message.id)
    return undefined
  }

  const taskActivityTimes = () => {
    const times = new Map()
    for (const [, event] of t.events.entries()) {
      const taskId = eventTaskId(event)
      if (taskId === undefined) continue
      const at = parseTime(event.createdAt)
      if (at > (times.get(taskId) ?? 0)) times.set(taskId, at)
    }
    return times
  }

  const taskActivityAt = (message, eventTimes) => Math.max(
    eventTimes.get(String(message.id)) ?? 0,
    parseTime(message.task?.dispatch?.at),
    parseTime(message.task?.claim?.until),
    parseTime(message.editedAt),
    parseTime(message.createdAt),
  )

  // Resolve the task a subagent session belongs to: an explicit dispatch session,
  // its recorded parent subagent, or a Bot private chat's newest unfinished task.
  const resolveSubagentTask = ({ sessionId, parentSessionId, owner }) => {
    const probes = [sessionId, parentSessionId].filter((value, index, list) => (
      typeof value === 'string' && value !== '' && list.indexOf(value) === index
    ))
    const dispatchMatches = []
    for (const [, message] of t.messages.entries()) {
      if (!message?.task || message.deleted) continue
      const dispatch = message.task.dispatch
      if (!dispatch || typeof dispatch.sessionId !== 'string') continue
      if (!probes.includes(dispatch.sessionId)) continue
      dispatchMatches.push({ message, at: parseTime(dispatch.at) || parseTime(message.createdAt) })
    }
    for (const member of memberList()) {
      const memberSessionIds = [member.sessionId, member.lastDispatch?.sessionId].filter(Boolean)
      if (!memberSessionIds.some((value) => probes.includes(value))) continue
      const taskId = member.lastDispatch?.taskId
      if (!taskId) continue
      const message = t.messages.get(String(taskId))
      if (!message?.task || message.deleted) continue
      dispatchMatches.push({ message, at: parseTime(member.lastDispatch?.at) || parseTime(message.createdAt) })
    }
    if (dispatchMatches.length > 0) {
      dispatchMatches.sort((a, b) => (
        b.at - a.at
        || (Number(b.message.id) || 0) - (Number(a.message.id) || 0)
      ))
      return String(dispatchMatches[0].message.id)
    }
    if (typeof parentSessionId === 'string' && parentSessionId !== '') {
      let inherited = null
      for (const [, event] of t.events.entries()) {
        if (event?.type !== 'task.subagent' || event.payload?.sessionId !== parentSessionId) continue
        const taskId = eventTaskId(event)
        if (taskId !== undefined && t.messages.get(taskId)?.task) inherited = taskId
      }
      if (inherited !== null) return inherited
    }
    if (!owner || typeof owner !== 'object' || owner.roomId !== undefined) return null
    const keys = new Set([...nameKeys(owner.botId), ...nameKeys(owner.name)])
    if (keys.size === 0) return null
    const eventTimes = taskActivityTimes()
    const candidates = []
    for (const [, message] of t.messages.entries()) {
      if (!message?.task || message.deleted) continue
      if (!SUBAGENT_TASK_STATES.has(message.task.state)) continue
      const assignee = typeof message.task.for === 'string' ? message.task.for.split('+').pop() : ''
      if (!matchesNameKeys(assignee, keys) && !matchesNameKeys(message.labels?.bot, keys)) continue
      candidates.push({ message, activity: taskActivityAt(message, eventTimes) })
    }
    if (candidates.length === 0) return null
    candidates.sort((a, b) => (
      b.activity - a.activity
      || (Number(b.message.id) || 0) - (Number(a.message.id) || 0)
    ))
    return String(candidates[0].message.id)
  }

  const readTaskTimeline = (query) => {
    const requestedMessage = taskMessage(query.id)
    const requestedId = String(requestedMessage.id)
    const allRows = [...t.messages.entries()]
      .map(([, message]) => message)
      .filter((message) => message.task && !message.deleted)
      .map(effectiveTaskMessage)
      .map((message) => summary(message))
    const chain = buildTaskChain(normalizeBoardTasks(allRows))
    const rootId = String(chain.rootOf.get(requestedId) ?? requestedId)
    const chainNodes = chain.nodes.filter((node) => String(chain.rootOf.get(node.id) ?? node.id) === rootId)
    const nodeById = new Map(chainNodes.map((node) => [node.id, node]))
    if (!nodeById.has(requestedId) && !nodeById.has(rootId)) {
      const fallback = normalizeBoardTasks([summary(requestedMessage)])[0]
      if (fallback) {
        const node = { ...fallback, parents: [], depth: 0 }
        chainNodes.push(node)
        nodeById.set(node.id, node)
      }
    }
    const nodeSummary = (node) => {
      const raw = t.messages.get(String(node.id))
      const message = raw ? effectiveTaskMessage(raw) : undefined
      return {
        id: node.id,
        title: node.title,
        state: node.state,
        parent: typeof node.parent === 'string' && node.parent !== '' ? node.parent : null,
        needs: Array.isArray(node.needs) ? node.needs : [],
        parents: Array.isArray(node.parents) ? node.parents : [],
        createdAt: typeof message?.createdAt === 'string' ? message.createdAt : null,
        depth: Number.isInteger(node.depth) ? node.depth : 0,
        isSubtask: node.id !== rootId,
        ...(node.assignee ? { assignee: node.assignee } : {}),
      }
    }
    const tasks = chainNodes.map(nodeSummary)
    const rootNode = nodeById.get(rootId) ?? chainNodes[0]
    const root = rootNode ? nodeSummary(rootNode) : null
    const rootMessageRaw = t.messages.get(rootId) ?? requestedMessage
    const message = effectiveTaskMessage(rootMessageRaw)

    const replies = []
    for (const node of chainNodes) {
      const raw = t.messages.get(String(node.id))
      if (!raw?.task) continue
      const taskRoot = effectiveTaskMessage(raw)
      for (const reply of threadMessages(taskRoot)) {
        if (reply.id === taskRoot.id) continue
        replies.push({
          ...reply,
          taskId: node.id,
          taskTitle: node.title,
          taskState: node.state,
          parent: typeof node.parent === 'string' && node.parent !== '' ? node.parent : null,
          isSubtask: node.id !== rootId,
          depth: Number.isInteger(node.depth) ? node.depth : 0,
        })
      }
    }
    replies.sort(compareTimeThenId)

    const taskByThread = new Map()
    const taskByRootId = new Map()
    for (const node of chainNodes) {
      const raw = t.messages.get(String(node.id))
      if (!raw) continue
      taskByRootId.set(String(node.id), node)
      if (raw.thread) taskByThread.set(raw.thread, node)
    }
    const ownerOfEvent = (event) => {
      if (event?.taskId !== undefined) {
        const node = taskByRootId.get(String(event.taskId))
        if (node) return node
      }
      if (!event?.message) return undefined
      return taskByRootId.get(String(event.message.id)) ?? taskByThread.get(event.message.thread)
    }
    const allEvents = []
    for (const [cursor, stored] of t.events.entries()) {
      const node = ownerOfEvent(stored)
      if (!node) continue
      allEvents.push({
        cursor: stored.cursor ?? String(cursor),
        type: stored.type,
        payload: stored.payload ?? null,
        ...(stored.actor !== undefined ? { actor: stored.actor } : {}),
        createdAt: stored.createdAt,
        messageId: stored.message?.id !== undefined ? String(stored.message.id) : null,
        taskId: node.id,
        taskTitle: node.title,
        taskState: node.state,
        parent: typeof node.parent === 'string' && node.parent !== '' ? node.parent : null,
        isSubtask: node.id !== rootId,
        depth: Number.isInteger(node.depth) ? node.depth : 0,
      })
    }
    allEvents.sort((a, b) => {
      const time = parseTime(a.createdAt) - parseTime(b.createdAt)
      if (time !== 0) return time
      return (Number(a.cursor) || 0) - (Number(b.cursor) || 0)
    })
    const events = allEvents.slice(-TIMELINE_MAX_EVENTS)

    const subagents = new Map()
    for (const event of allEvents) {
      if (event.type !== 'task.subagent') continue
      const payload = event.payload && typeof event.payload === 'object' ? event.payload : {}
      const sessionId = typeof payload.sessionId === 'string' && payload.sessionId.trim() ? payload.sessionId.trim() : ''
      if (!sessionId) continue
      const startedAt = typeof payload.at === 'string' && payload.at
        ? payload.at
        : (typeof payload.startedAt === 'string' && payload.startedAt ? payload.startedAt : event.createdAt)
      const existing = subagents.get(sessionId)
      if (existing === undefined) {
        subagents.set(sessionId, {
          sessionId,
          parentSessionId: typeof payload.parentSessionId === 'string' && payload.parentSessionId ? payload.parentSessionId : null,
          label: payload.label ?? payload.name ?? null,
          name: payload.name ?? null,
          state: typeof payload.state === 'string' && payload.state ? payload.state : 'started',
          startedAt,
          ...(typeof payload.endedAt === 'string' && payload.endedAt ? { endedAt: payload.endedAt } : {}),
          taskId: event.taskId,
          taskTitle: event.taskTitle,
          taskState: event.taskState,
          parent: event.parent ?? null,
          isSubtask: event.isSubtask,
          depth: event.depth,
        })
      } else {
        if (typeof payload.state === 'string' && payload.state) existing.state = payload.state
        if (typeof payload.endedAt === 'string' && payload.endedAt) existing.endedAt = payload.endedAt
        if (existing.label == null && (payload.label ?? payload.name) != null) existing.label = payload.label ?? payload.name
        if (existing.name == null && payload.name != null) existing.name = payload.name
      }
    }
    const subagentSessions = [...subagents.values()].sort((a, b) => (
      parseTime(a.startedAt) - parseTime(b.startedAt)
      || String(a.sessionId).localeCompare(String(b.sessionId))
    ))

    return {
      rootId,
      requestedId,
      message,
      root,
      tasks,
      replies,
      events,
      subagentSessions,
    }
  }

  return {
    async init() {
      const existing = t.meta.get('state')
      if (!existing) {
        state = { seq: 0, nextId: 1, me: { ...me } }
        await t.meta.put('state', state)
      } else {
        state = {
          ...existing,
          seq: Number(existing.seq) || 0,
          nextId: Number(existing.nextId) || 1,
          me: existing.me || { ...me },
        }
        if (!existing.me) await t.meta.put('state', state)
      }
      for (const [name, fallback] of COLLECTION_TABLES) {
        if (t[name].get('all') === undefined) await t[name].put('all', fallback())
      }
      if (!state.membersSeeded) {
        if (memberList().length === 0) {
          const prefix = `${state.me.principal}+`
          const seeded = []
          for (const actor of actorList()) {
            if (actor.kind !== 'agent' || !actor.id?.startsWith(prefix)) continue
            const handle = actor.id.slice(prefix.length)
            if (!/^[a-z][a-z0-9-]{0,31}$/.test(handle)) continue
            seeded.push({
              handle,
              name: actor.name || handle,
              role: handle,
              instructions: '',
              agentPreset: null,
              agentOptions: null,
              sessionId: null,
              source: 'seed',
              createdAt: nowIso(),
              updatedAt: nowIso(),
              createdBy: actor,
            })
          }
          await t.members.put('all', seeded)
        }
        state.membersSeeded = true
        await t.meta.put('state', state)
      }
    },

    async postMessage({
      channel,
      text,
      replyTo,
      labels,
      as,
      createdAt,
      origin = null,
      notify = true,
      blocks = [],
      attachments = [],
    }) {
      return enqueue(async () => {
        const body = cleanText(text)
        if (!body.trim()) throw new Error('消息内容不能为空')
        if (body.length > MAX_TEXT) throw new Error('消息内容太长')
        const context = actorFor(as)
        let root
        let thread
        let replyToId = null
        let ch
        if (replyTo !== undefined && replyTo !== null && replyTo !== '') {
          const target = messageById(replyTo)
          root = rootOf(target)
          thread = root.thread
          ch = root.channel
          replyToId = target.id === root.id ? null : target.id
        } else {
          ch = cleanChannel(channel)
          if (!ch) throw new Error('频道不能为空')
          thread = uuid()
        }
        const id = nextMessageId()
        const message = makeMessage({
          id,
          channel: ch,
          text: body,
          re: root ? root.id : null,
          replyTo: replyToId,
          thread,
          labels: object(labels),
          by: context.by,
          author: context.author,
          createdAt: createdAt || nowIso(),
          origin,
          attachments,
          blocks,
        })
        await t.messages.put(message.id, message)
        if (notify) await notifyInbox(message)
        await pushEvent(
          'message.posted',
          {
            from: message.from,
            channel: message.channel,
            text: message.text,
            re: message.re,
            replyTo: message.replyTo,
            thread: message.thread,
            labels: message.labels,
            noSync: message.noSync,
            by: message.by,
            origin: message.origin,
          },
          context.eventActor,
          message,
          message.createdAt,
          root?.task ? String(root.id) : undefined,
        )
        await saveState()
        return message
      })
    },

    async createTask({ channel, text, title, as, tags, needs = [], assignee, parent, notify = true, createdAt }) {
      return enqueue(async () => {
        const body = cleanText(text)
        if (!body.trim()) throw new Error('任务内容不能为空')
        const ch = cleanChannel(channel)
        if (!ch) throw new Error('任务频道不能为空')
        const context = actorFor(as)
        const assigned = typeof assignee === 'string' ? assignee.trim().toLowerCase() : ''
        if (assigned && !memberByHandle(assigned)) {
          throw new Error(`成员 ${assigned} 不存在，请先用 board_member 创建`)
        }
        const parentId = validateTaskParent(parent, undefined)
        const assigneeContext = assigned ? actorFor(assigned) : null
        const id = nextMessageId()
        const taskTitle = cleanTitle(title, MAX_TASK_TITLE)
        const task = {
          ...(taskTitle ? { title: taskTitle } : {}),
          ...(parentId ? { parent: parentId } : {}),
          state: 'ready',
          owner: state.me.principal,
          by: context.by.actor,
          for: assigneeContext ? assigneeContext.by.actor : null,
          assignedBy: context.eventActor,
          needs: [...needs],
          needsBy: null,
          epoch: 0,
          claim: null,
          blocked: null,
          result: null,
          reason: null,
          dispatch: null,
        }
        addTasksNeedsState(task, needs)
        const message = makeMessage({
          id,
          channel: ch,
          text: body,
          thread: uuid(),
          labels: { ...object(tags), 'board.task': task.state },
          by: context.by,
          author: context.author,
          createdAt: createdAt || nowIso(),
          task,
        })
        await t.messages.put(message.id, message)
        if (notify) {
          await updateInbox(message, { unread: 0, reasons: ['task'] })
          await notifyInbox(message)
        }
        await pushEvent(
          'task.created',
          { task: task.state, by: message.by, labels: message.labels },
          context.eventActor,
          message,
          message.createdAt,
        )
        await saveState()
        return message
      })
    },

    async createDelegatedTask({ channel, text, title, as, assignee, tags, needs = [], parent, createdAt }) {
      return enqueue(async () => {
        const body = cleanText(text)
        if (!body.trim()) throw new Error('任务内容不能为空')
        const ch = cleanChannel(channel)
        if (!ch) throw new Error('任务频道不能为空')
        const assigneeProfile = typeof assignee === 'string' ? assignee.trim() : ''
        if (!assigneeProfile) throw new Error('被委派 Bot 不能为空')
        const context = actorFor(as)
        const parentId = validateTaskParent(parent, undefined)
        const assigneeContext = actorFor(assigneeProfile)
        const id = nextMessageId()
        const taskTitle = cleanTitle(title, MAX_TASK_TITLE)
        const task = {
          ...(taskTitle ? { title: taskTitle } : {}),
          ...(parentId ? { parent: parentId } : {}),
          state: 'claimed',
          owner: state.me.principal,
          by: context.by.actor,
          for: assigneeContext.by.actor,
          assignedBy: context.eventActor,
          needs: [...needs],
          needsBy: null,
          epoch: 0,
          claim: { actor: assigneeContext.by.actor, until: null },
          blocked: null,
          result: null,
          reason: null,
          dispatch: null,
        }
        const message = makeMessage({
          id,
          channel: ch,
          text: body,
          thread: uuid(),
          labels: { ...object(tags), 'board.task': task.state },
          by: context.by,
          author: context.author,
          createdAt: createdAt || nowIso(),
          task,
        })
        await t.messages.put(message.id, message)
        await pushEvent(
          'task.created',
          { task: task.state, by: message.by, labels: message.labels },
          context.eventActor,
          message,
          message.createdAt,
        )
        await saveState()
        return message
      })
    },

    async bindDelegatedTask({ id, assignee, tags, workRef, parent }) {
      return enqueue(async () => {
        const message = taskMessage(id)
        const task = { ...message.task }
        const assigneeProfile = typeof assignee === 'string' ? assignee.trim() : ''
        if (!assigneeProfile) throw new Error('被委派 Bot 不能为空')
        const parentProvided = parent !== undefined
        const nextParent = parentProvided ? validateTaskParent(parent, String(message.id)) : ''
        const currentParent = typeof task.parent === 'string' ? task.parent.trim() : ''
        const parentChanged = parentProvided && nextParent !== currentParent
        if (parentChanged) {
          if (nextParent === '') delete task.parent
          else task.parent = nextParent
        }
        const assigneeContext = actorFor(assigneeProfile)
        const previous = task.state
        const linkLabels = { ...object(tags) }
        delete linkLabels['board.task']
        if (typeof workRef === 'string' && workRef.trim()) linkLabels.work = workRef.trim()
        let changed = false
        let bumped = false
        const claimed = task.state === 'ready'
        if (claimed) {
          task.for = assigneeContext.by.actor
          task.claim = { actor: assigneeContext.by.actor, until: null }
          writeTaskState(message, task, 'claimed')
          changed = true
          bumped = true
        }
        if (parentChanged) {
          message.task = task
          changed = true
        }
        const nextLabels = { ...object(message.labels), ...linkLabels, 'board.task': task.state }
        if (JSON.stringify(nextLabels) !== JSON.stringify(message.labels)) {
          message.labels = nextLabels
          changed = true
        }
        if (changed && !bumped) {
          message.version = (Number(message.version) || 0) + 1
          message.revision = (Number(message.revision) || 0) + 1
        }
        if (changed) {
          message.editedAt = nowIso()
          await t.messages.put(message.id, message)
        }
        if (claimed) await pushEvent('task.claimed', { by: task.claim }, assigneeContext.eventActor, message)
        if (parentChanged) {
          await pushEvent('task.parent_changed', { parent: task.parent ?? null }, assigneeContext.eventActor, message)
        }
        await saveState()
        return { message, task: message.task, previous, changed }
      })
    },

    findDelegatedTask(workRef) {
      const message = findDelegatedTaskMessage(workRef)
      return message === null ? null : effectiveTaskMessage(message)
    },

    async updateDelegatedTask({ id, workRef, outcome, result, reason }) {
      return enqueue(async () => {
        const explicitId = id === undefined || id === null ? '' : String(id).trim()
        const message = explicitId ? taskMessage(explicitId) : findDelegatedTaskMessage(workRef)
        if (!message) return null
        const task = { ...message.task }
        const previous = task.state
        const action = outcome === 'done' || outcome === 'complete' || outcome === 'completed'
          ? 'complete'
          : outcome === 'failed' || outcome === 'block' || outcome === 'blocked'
            ? 'block'
            : 'cancel'
        const assigneeProfile = typeof task.for === 'string' && task.for.startsWith(`${state.me.principal}+`)
          ? task.for.slice(state.me.principal.length + 1)
          : undefined
        const context = actorFor(assigneeProfile)
        let changed = false
        if (action === 'complete') {
          if (TERMINAL_STATES.has(task.state)) return { message, task: message.task, previous, changed: false }
          task.result = cleanText(result) || null
          task.claim = null
          writeTaskState(message, task, 'completed')
          await pushEvent('task.completed', { result: task.result }, context.eventActor, message)
          for (const [, candidate] of t.messages.entries()) {
            if (!candidate.task || candidate.id === message.id) continue
            if (!array(candidate.task.needs).includes(message.id)) continue
            const copy = { ...candidate.task }
            const next = addTasksNeedsState(copy, array(copy.needs))
            if (candidate.task.state === 'waiting' && next === 'ready') {
              writeTaskState(candidate, copy, next)
              await t.messages.put(candidate.id, candidate)
              await pushEvent('task.ready', { needs: copy.needs }, context.eventActor, candidate)
            }
          }
          changed = true
        } else if (action === 'block') {
          if (TERMINAL_STATES.has(task.state)) return { message, task: message.task, previous, changed: false }
          const nextReason = cleanText(reason) || null
          if (task.state === 'blocked' && task.blocked?.reason === nextReason && task.claim === null) {
            return { message, task: message.task, previous, changed: false }
          }
          task.blocked = { kind: null, reason: nextReason }
          task.claim = null
          writeTaskState(message, task, 'blocked')
          await pushEvent('task.blocked', { reason: task.blocked.reason }, context.eventActor, message)
          changed = true
        } else {
          if (task.state === 'completed' || task.state === 'canceled' || task.state === 'archived') {
            return { message, task: message.task, previous, changed: false }
          }
          const nextReason = cleanText(reason) || null
          if (task.state === 'canceled' && task.reason === nextReason) {
            return { message, task: message.task, previous, changed: false }
          }
          task.reason = nextReason
          task.claim = null
          task.blocked = null
          writeTaskState(message, task, 'canceled')
          await pushEvent('task.canceled', { reason: task.reason }, context.eventActor, message)
          changed = true
        }
        if (changed) await t.messages.put(message.id, message)
        await saveState()
        return { message, task: message.task, previous, changed }
      })
    },

    async taskAction({ action, id, as, result, reason, needs, parent }) {
      return enqueue(async () => {
        const message = taskMessage(id)
        const task = { ...message.task }
        const context = actorFor(as)
        const actorId = context.by.actor
        let previous = task.state
        if (action !== 'parent' && claimExpired(task)) {
          task.claim = null
          task.dispatch = null
          writeTaskState(message, task, 'ready')
          await t.messages.put(message.id, message)
          await pushEvent('task.expired', { epoch: task.epoch }, context.eventActor, message)
          await saveState()
          previous = 'ready'
        }
        switch (action) {
          case 'claim': {
            if (task.state !== 'ready') throw new Error(`任务状态 ${task.state} 不能认领`)
            if (task.for && task.for !== actorId) {
              throw new Error(`任务已指派给 ${String(task.for).split('+').pop()}`)
            }
            task.claim = { actor: actorId, until: ISO(currentMs() + LEASE_MS) }
            writeTaskState(message, task, 'claimed')
            await pushEvent('task.claimed', { by: task.claim }, context.eventActor, message)
            break
          }
          case 'complete': {
            if (task.state !== 'claimed' || task.claim?.actor !== actorId) {
              throw new Error('只有认领者可以完成任务')
            }
            task.result = cleanText(result) || null
            task.claim = null
            writeTaskState(message, task, 'completed')
            await pushEvent('task.completed', { result: task.result }, context.eventActor, message)
            for (const [, candidate] of t.messages.entries()) {
              if (!candidate.task || candidate.id === message.id) continue
              if (!array(candidate.task.needs).includes(message.id)) continue
              const copy = { ...candidate.task }
              const next = addTasksNeedsState(copy, array(copy.needs))
              if (candidate.task.state === 'waiting' && next === 'ready') {
                writeTaskState(candidate, copy, next)
                await t.messages.put(candidate.id, candidate)
                await pushEvent('task.ready', { needs: copy.needs }, context.eventActor, candidate)
              }
            }
            break
          }
          case 'block': {
            if (task.state === 'completed' || task.state === 'canceled' || task.state === 'archived') throw new Error('任务已结束')
            task.blocked = { kind: null, reason: cleanText(reason) || null }
            task.claim = null
            writeTaskState(message, task, 'blocked')
            await pushEvent('task.blocked', { reason: task.blocked.reason }, context.eventActor, message)
            break
          }
          case 'cancel': {
            if (task.state === 'completed' || task.state === 'archived') throw new Error('完成的任务不能取消')
            task.reason = cleanText(reason) || null
            task.claim = null
            task.blocked = null
            writeTaskState(message, task, 'canceled')
            await pushEvent('task.canceled', { reason: task.reason }, context.eventActor, message)
            break
          }
          case 'release': {
            if (task.state !== 'claimed' || task.claim?.actor !== actorId) throw new Error('只有认领者可以释放')
            task.claim = null
            task.dispatch = null
            writeTaskState(message, task, 'ready')
            await pushEvent('task.released', {}, context.eventActor, message)
            break
          }
          case 'needs': {
            if (task.state === 'completed' || task.state === 'canceled' || task.state === 'archived') throw new Error('任务已结束')
            const next = array(needs)
            const stateName = addTasksNeedsState(task, next)
            task.state = stateName
            task.dispatch = null
            writeTaskState(message, task, stateName)
            await pushEvent('task.needs_changed', { needs: next }, context.eventActor, message)
            break
          }
          case 'parent': {
            if (task.state === 'archived') throw new Error('已归档的任务不能修改父任务')
            const nextParent = validateTaskParent(parent, String(message.id))
            if (nextParent === '') delete task.parent
            else task.parent = nextParent
            writeTaskState(message, task, task.state)
            await pushEvent('task.parent_changed', { parent: nextParent === '' ? null : nextParent }, context.eventActor, message)
            break
          }
          default:
            throw new Error(`未知任务动作：${action}`)
        }
        await t.messages.put(message.id, message)
        await saveState()
        return { message, task, previous }
      })
    },

    // Acceptance-only archive: ordinary task actions can reach completed but never
    // archived, so this method is the single way into the archived state.
    async archiveTask(id) {
      return enqueue(async () => {
        const message = taskMessage(id)
        const task = { ...message.task }
        const previous = task.state
        if (previous === 'archived') return { message, task: message.task, previous, changed: false }
        if (previous !== 'completed') {
          const error = new Error('只有已完成的任务可以归档')
          error.statusCode = 409
          throw error
        }
        writeTaskState(message, task, 'archived')
        await t.messages.put(message.id, message)
        await pushEvent('task.archived', { state: 'archived' }, actorFor().eventActor, message)
        await saveState()
        return { message, task: message.task, previous, changed: true }
      })
    },

    async inboxAction({ action, thread, channel, unread, until }) {
      return enqueue(async () => {
        const now = nowIso()
        const items = inboxItems()
        if (action === 'follow' || action === 'unfollow') {
          const follows = array(collection('follows')).filter(
            (follow) =>
              !(thread ? follow.thread === String(thread) : follow.channel === cleanChannel(channel)),
          )
          if (action === 'follow') {
            if (thread) follows.push({ thread: String(thread), at: now, by: 'asked' })
            else {
              const ch = cleanChannel(channel)
              if (!ch) throw new Error('关注需要频道或消息')
              follows.push({ channel: ch, at: now, by: 'asked' })
            }
          }
          await saveCollection('follows', follows)
          return { follows }
        }
        const target = thread ? rootOf(messageById(thread)) : null
        if (!target) throw new Error('收件箱操作需要消息或线程')
        if (action === 'remove') {
          delete items[target.id]
          await saveCollection('inbox', items)
          return { thread: target.id, removed: true }
        }
        if (action === 'snooze') {
          const when = parseDuration(until, currentMs())
          if (!when) throw new Error('until 需要 ISO 时间或 3h/2d 这样的时长')
          await updateInbox(target, { snoozed: when })
          return { thread: target.id, snoozed: when }
        }
        if (action === 'unsnooze') {
          await updateInbox(target, { snoozed: null })
          return { thread: target.id, snoozed: null }
        }
        if (action === 'mark' || action === 'unread') {
          await updateInbox(target, { unread: action === 'unread' ? 1 : -Number(items[target.id]?.unread || 0) })
          return { thread: target.id, unread: items[target.id]?.unread || 0 }
        }
        if (action === 'add') {
          await updateInbox(target, { unread: unread ? 1 : 0, reasons: ['added'] })
          return { thread: target.id }
        }
        throw new Error(`未知收件箱动作：${action}`)
      })
    },

    async ensureSessionRoot({ sessionId, title, channel, createdAt, owner }) {
      return enqueue(async () => {
        const ownerName = typeof owner === 'string' && owner.trim() ? owner.trim() : ''
        const key = `${sessionId}-root`
        const existingId = t.mirror.get(key)
        if (existingId) {
          const existing = t.messages.get(String(existingId))
          if (existing) {
            let changed = false
            if (title && existing.text !== cleanTitle(title)) {
              existing.text = cleanTitle(title) || existing.text
              existing.editedAt = nowIso()
              existing.revision = (Number(existing.revision) || 0) + 1
              changed = true
            }
            if (ownerName && isLegacyDshAuthor(existing)) {
              const context = actorFor(ownerName)
              existing.by = context.by
              existing.author = context.author
              existing.editedAt = nowIso()
              existing.revision = (Number(existing.revision) || 0) + 1
              changed = true
            }
            if (changed) await t.messages.put(existing.id, existing)
            return existing
          }
        }
        const id = nextMessageId()
        const context = actorFor(ownerName || 'dsh')
        const text = cleanTitle(title) || 'DSH 会话'
        const message = makeMessage({
          id,
          channel: channel || 'dsh',
          text,
          thread: `dsh-${sessionId}`,
          labels: { kind: 'dsh-session' },
          by: context.by,
          author: context.author,
          createdAt: createdAt || nowIso(),
          origin: 'dsh',
        })
        await t.messages.put(message.id, message)
        await t.mirror.put(key, message.id)
        await pushEvent(
          'message.posted',
          {
            from: null,
            channel: message.channel,
            text: message.text,
            re: null,
            replyTo: null,
            thread: message.thread,
            labels: message.labels,
            noSync: false,
            by: message.by,
            origin: message.origin,
          },
          context.eventActor,
          message,
          message.createdAt,
        )
        await saveState()
        return message
      })
    },

    async updateSessionTitle(sessionId, title) {
      if (!cleanTitle(title)) return null
      const rootId = t.mirror.get(`${sessionId}-root`)
      if (!rootId) return null
      return enqueue(async () => {
        const message = t.messages.get(String(rootId))
        if (!message || message.text === cleanTitle(title)) return message
        message.text = cleanTitle(title)
        message.editedAt = nowIso()
        message.revision = (Number(message.revision) || 0) + 1
        await t.messages.put(message.id, message)
        await pushEvent('message.edited', { text: message.text }, actorFor('dsh').eventActor, message)
        await saveState()
        return message
      })
    },

    async mirrorSessionMessage({ sessionId, seq, role, text, time, channel, title, author, labels }) {
      const body = cleanText(text).trim()
      if (!body) return null
      return enqueue(async () => {
        const key = `${sessionId}-${seq}`
        const existingId = t.mirror.get(key)
        if (existingId) return t.messages.get(String(existingId)) || null
        const rootKey = `${sessionId}-root`
        let rootId = t.mirror.get(rootKey)
        if (!rootId) {
          // The caller normally ensures the root first; create a minimal root if not.
          const rootActor = actorFor(role === 'relay' && author ? author : 'dsh')
          const root = makeMessage({
            id: nextMessageId(),
            channel: channel || 'dsh',
            text: cleanTitle(title) || 'DSH 会话',
            thread: `dsh-${sessionId}`,
            labels: { kind: 'dsh-session' },
            by: rootActor.by,
            author: rootActor.author,
            createdAt: time || nowIso(),
            origin: 'dsh',
          })
          await t.messages.put(root.id, root)
          await t.mirror.put(rootKey, root.id)
          await pushEvent(
            'message.posted',
            {
              from: null,
              channel: root.channel,
              text: root.text,
              re: null,
              replyTo: null,
              thread: root.thread,
              labels: root.labels,
              noSync: false,
              by: root.by,
              origin: root.origin,
            },
            rootActor.eventActor,
            root,
            root.createdAt,
          )
          rootId = root.id
        }
        const root = t.messages.get(String(rootId))
        const authorName = typeof author === 'string' && author.trim() ? author.trim() : ''
        const context = role === 'user' && !authorName ? actorFor(null) : actorFor(authorName || 'dsh')
        const id = nextMessageId()
        const message = makeMessage({
          id,
          channel: root?.channel || channel || 'dsh',
          text: body,
          re: root?.id || null,
          thread: root?.thread || `dsh-${sessionId}`,
          labels: object(labels),
          by: context.by,
          author: context.author,
          createdAt: time || nowIso(),
          origin: 'dsh',
        })
        await t.messages.put(message.id, message)
        await t.mirror.put(key, message.id)
        await pushEvent(
          'message.posted',
          {
            from: null,
            channel: message.channel,
            text: message.text,
            re: message.re,
            replyTo: null,
            thread: message.thread,
            labels: message.labels,
            noSync: false,
            by: message.by,
            origin: message.origin,
          },
          context.eventActor,
          message,
          message.createdAt,
        )
        await saveState()
        return message
      })
    },

    // One-time/idempotent repair for threads mirrored before owners were known: DSH was
    // shown as the author of both the root and every assistant reply.
    async relabelSession({ sessionId, owner }) {
      const ownerName = typeof owner === 'string' && owner.trim() ? owner.trim() : ''
      if (typeof sessionId !== 'string' || !sessionId || !ownerName) return { updated: 0 }
      return enqueue(async () => {
        const context = actorFor(ownerName)
        let updated = 0
        const thread = `dsh-${sessionId}`
        for (const [, message] of t.messages.entries()) {
          if (!message || message.thread !== thread || !isLegacyDshAuthor(message)) continue
          message.by = context.by
          message.author = context.author
          message.editedAt = nowIso()
          message.revision = (Number(message.revision) || 0) + 1
          await t.messages.put(message.id, message)
          updated += 1
        }
        if (updated > 0) await saveState()
        return { updated }
      })
    },

    mirroredSessionIds() {
      const ids = new Set()
      for (const [key] of t.mirror.entries()) {
        if (typeof key !== 'string' || !key.endsWith('-root')) continue
        if (key.startsWith('room-')) continue
        const sessionId = key.slice(0, -'-root'.length)
        if (sessionId) ids.add(sessionId)
      }
      return [...ids]
    },

    // DS Bot rooms mirror each room as one discussion thread. Every line is deduplicated
    // by `room-<roomId>-<seq>` independently from session mirror keys.
    async mirrorRoomLine({ roomId, title, channel, seq, text, time, author }) {
      const roomKey = typeof roomId === 'string' ? roomId.trim() : ''
      const body = cleanText(text).trim()
      if (!roomKey || !body || !Number.isInteger(seq)) return null
      return enqueue(async () => {
        const key = `room-${roomKey}-${seq}`
        const existingId = t.mirror.get(key)
        if (existingId) return t.messages.get(String(existingId)) || null
        const rootKey = `room-${roomKey}-root`
        let rootId = t.mirror.get(rootKey)
        let root = rootId === undefined ? null : t.messages.get(String(rootId))
        if (root) {
          if (title && root.text !== cleanTitle(title)) {
            root.text = cleanTitle(title) || root.text
            root.editedAt = nowIso()
            root.revision = (Number(root.revision) || 0) + 1
            await t.messages.put(root.id, root)
          }
        } else {
          const rootContext = actorFor('room')
          const id = nextMessageId()
          root = makeMessage({
            id,
            channel: channel || 'dsh/DS-Bot',
            text: cleanTitle(title) || '群组聊天',
            thread: `room-${roomKey}`,
            labels: {},
            by: rootContext.by,
            author: rootContext.author,
            createdAt: time || nowIso(),
            origin: 'dsh',
          })
          await t.messages.put(root.id, root)
          await t.mirror.put(rootKey, root.id)
          await pushEvent(
            'message.posted',
            {
              from: null,
              channel: root.channel,
              text: root.text,
              re: null,
              replyTo: null,
              thread: root.thread,
              labels: root.labels,
              noSync: false,
              by: root.by,
              origin: root.origin,
            },
            rootContext.eventActor,
            root,
            root.createdAt,
          )
        }
        const authorName = typeof author === 'string' && author.trim() ? author.trim() : ''
        const context = authorName ? actorFor(authorName) : actorFor(null)
        const id = nextMessageId()
        const message = makeMessage({
          id,
          channel: root.channel,
          text: body,
          re: root.id,
          thread: root.thread,
          labels: {},
          by: context.by,
          author: context.author,
          createdAt: time || nowIso(),
          origin: 'dsh',
        })
        await t.messages.put(message.id, message)
        await t.mirror.put(key, message.id)
        await pushEvent(
          'message.posted',
          {
            from: null,
            channel: message.channel,
            text: message.text,
            re: message.re,
            replyTo: null,
            thread: message.thread,
            labels: message.labels,
            noSync: false,
            by: message.by,
            origin: message.origin,
          },
          context.eventActor,
          message,
          message.createdAt,
        )
        await saveState()
        return message
      })
    },

    sessionInfo(sessionId) {
      if (!sessionId) return null
      const rootId = t.mirror.get(`${sessionId}-root`)
      if (!rootId) return null
      const root = t.messages.get(String(rootId))
      if (!root) return null
      return {
        sessionId,
        rootId: root.id,
        thread: root.thread,
        channel: root.channel,
        title: root.text,
      }
    },

    async saveMember({ handle, name, role, instructions, agentPreset, agentOptions, as, create = false }) {
      return enqueue(async () => {
        const normalized = cleanMemberHandle(handle)
        const context = actorFor(as)
        const members = memberList()
        const index = members.findIndex((member) => member.handle === normalized)
        if (create && index >= 0) throw new Error(`成员 ${normalized} 已存在`)
        if (!create && index < 0) throw new Error(`成员 ${normalized} 不存在，请先 create`)
        const previous = index >= 0 ? members[index] : null
        const next = {
          ...(previous || {}),
          handle: normalized,
          name: name === undefined ? (previous?.name || normalized) : (cleanTitle(name) || normalized),
          role: role === undefined ? (previous?.role || normalized) : (cleanText(role).trim().slice(0, 120) || normalized),
          instructions: instructions === undefined ? (previous?.instructions || '') : cleanText(instructions).slice(0, MAX_TEXT),
          agentPreset: agentPreset === undefined ? (previous?.agentPreset || null) : (typeof agentPreset === 'string' && agentPreset.trim() ? agentPreset.trim().slice(0, 120) : null),
          agentOptions: agentOptions === undefined ? (previous?.agentOptions || null) : cleanAgentOptions(agentOptions),
          sessionId: previous?.sessionId || null,
          source: previous?.source || 'manual',
          createdAt: previous?.createdAt || nowIso(),
          updatedAt: nowIso(),
          createdBy: previous?.createdBy || context.eventActor,
        }
        const nextList = [...members]
        if (index >= 0) nextList[index] = next
        else nextList.push(next)
        await t.members.put('all', nextList)
        await pushEvent(
          index >= 0 ? 'member.updated' : 'member.created',
          { handle: normalized, role: next.role, agentPreset: next.agentPreset },
          context.eventActor,
          null,
        )
        return { ...next, actor: memberActorId(normalized) }
      })
    },

    async removeMember({ handle, as }) {
      return enqueue(async () => {
        const normalized = cleanMemberHandle(handle)
        if (normalized === 'lead') throw new Error('lead 是 Board root，不能移除')
        const members = memberList()
        const target = members.find((member) => member.handle === normalized)
        if (!target) throw new Error(`成员 ${normalized} 不存在`)
        const actor = memberActorId(normalized)
        const open = [...t.messages.entries()].map(([, message]) => message)
          .map(effectiveTaskMessage)
          .filter((message) => message.task && message.task.for === actor && OPEN_STATES.has(message.task.state))
        if (open.length) throw new Error(`成员 ${normalized} 还有 ${open.length} 个未完成任务`)
        const context = actorFor(as)
        await t.members.put('all', members.filter((member) => member.handle !== normalized))
        await pushEvent('member.removed', { handle: normalized }, context.eventActor, null)
        return target
      })
    },

    async recordMemberDispatch({ handle, sessionId, taskId, mode, messageId, error, at }) {
      return enqueue(async () => {
        const normalized = cleanMemberHandle(handle)
        const members = memberList()
        const index = members.findIndex((member) => member.handle === normalized)
        if (index < 0) return null
        const member = {
          ...members[index],
          ...(sessionId ? { sessionId } : {}),
          lastDispatch: {
            at: at || nowIso(),
            taskId: taskId || null,
            mode: mode || null,
            messageId: messageId || null,
            error: error || null,
          },
        }
        const nextList = [...members]
        nextList[index] = member
        await t.members.put('all', nextList)
        return member
      })
    },

    async recordTaskDispatch({ id, dispatch }) {
      return enqueue(async () => {
        const message = taskMessage(id)
        const task = { ...message.task, dispatch: dispatch || null }
        writeTaskState(message, task, task.state)
        await t.messages.put(message.id, message)
        const member = typeof dispatch?.member === 'string' && dispatch.member.trim() ? dispatch.member.trim() : undefined
        const context = actorFor(member || 'dsh')
        await pushEvent(
          'task.dispatched',
          {
            member: dispatch?.member ?? null,
            sessionId: dispatch?.sessionId ?? null,
            mode: dispatch?.mode ?? null,
            messageId: dispatch?.messageId ?? null,
          },
          context.eventActor,
          message,
        )
        await saveState()
        return { message, task }
      })
    },

    async recordSubagentSession({ sessionId, parentSessionId, owner, label, name, at } = {}) {
      return enqueue(async () => {
        const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
        if (!sid) return null
        for (const [, event] of t.events.entries()) {
          if (event?.type !== 'task.subagent' || event.payload?.sessionId !== sid) continue
          const taskId = eventTaskId(event)
          return { changed: false, event, message: event.message ?? null, taskId: taskId ?? null }
        }
        const parent = typeof parentSessionId === 'string' && parentSessionId.trim() ? parentSessionId.trim() : null
        const taskId = resolveSubagentTask({ sessionId: sid, parentSessionId: parent, owner })
        if (taskId === null) return null
        const message = t.messages.get(String(taskId))
        if (!message?.task) return null
        const recordAt = typeof at === 'string' && at ? at : nowIso()
        const dispatchMember = typeof message.task.dispatch?.member === 'string' && message.task.dispatch.member
          ? message.task.dispatch.member
          : null
        const ownerName = typeof owner?.name === 'string' && owner.name.trim() ? owner.name.trim() : null
        const resolvedLabel = typeof label === 'string' && label.trim()
          ? label.trim()
          : (titleOfMessage(message) || null)
        const resolvedName = typeof name === 'string' && name.trim()
          ? name.trim()
          : (dispatchMember ?? ownerName ?? null)
        const context = actorFor(resolvedName ?? ownerName ?? undefined)
        const event = await pushEvent(
          'task.subagent',
          {
            sessionId: sid,
            parentSessionId: parent,
            label: resolvedLabel,
            name: resolvedName,
            state: 'started',
            at: recordAt,
          },
          context.eventActor,
          message,
          recordAt,
        )
        await saveState()
        return { changed: true, event, message, taskId }
      })
    },

    async updateSubagentSession({ sessionId, state = 'ended', endedAt } = {}) {
      return enqueue(async () => {
        const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
        if (!sid) return null
        for (const [cursor, event] of t.events.entries()) {
          if (event?.type !== 'task.subagent' || event.payload?.sessionId !== sid) continue
          if (event.payload?.state === state) return { changed: false, event }
          const next = {
            ...event,
            payload: {
              ...event.payload,
              state,
              ...(typeof endedAt === 'string' && endedAt ? { endedAt } : {}),
            },
          }
          await t.events.put(cursor, next)
          return { changed: true, event: next }
        }
        return null
      })
    },

    read(query = {}) {
      const view = String(query.view || '')
      const limit = Math.max(1, Math.min(200, Number(query.limit) || 50))
      switch (view) {
        case 'status':
          return { native: true }
        case 'threads': {
          const channel = cleanChannel(query.channel)
          const text = typeof query.text === 'string' ? query.text.trim().toLowerCase() : ''
          const roots = [...t.messages.entries()]
            .map(([, message]) => message)
            .filter((message) => !message.re && !message.deleted)
            .map(effectiveTaskMessage)
            .map((root) => summary(root))
            .filter((row) => {
              if (channel && !(row.message.channel === channel || row.message.channel.startsWith(`${channel}/`))) {
                return false
              }
              if (!text) return true
              const messages = threadMessages(row.message)
              return messages.some((message) => (
                `${String(message.text || '')}\n${titleOfMessage(message)}`.toLowerCase().includes(text)
              ))
            })
          sortBoardRows(roots, 'threads', query.sort)
          const offset = Math.max(0, Number(query.cursor) || 0)
          const page = roots.slice(offset, offset + limit)
          return {
            cursor: String(state.seq),
            older: offset + limit < roots.length ? String(offset + limit) : null,
            threads: page,
          }
        }
        case 'thread': {
          const message = messageById(query.id)
          const root = effectiveTaskMessage(rootOf(message))
          return {
            message: root,
            replies: threadMessages(root)
              .filter((m) => m.id !== root.id)
              .sort((a, b) => compareTime(a.createdAt, b.createdAt) || Number(a.id) - Number(b.id)),
            schedules: Object.values(object(collection('schedules'))).filter((schedule) => schedule.re === root.id),
          }
        }
        case 'task-timeline':
          return readTaskTimeline(query)
        case 'attachment': {
          const key = String(query.id || '')
          if (!/^[A-Za-z0-9_-]+$/.test(key)) throw new Error('无效的附件 ID')
          const file = t.attachments.get(key)
          if (!file) throw new Error('附件不存在')
          return { data: file.data, type: file.type, name: file.name }
        }
        case 'channels': {
          const rows = channelList()
          const offset = Math.max(0, Number(query.cursor) || 0)
          const page = rows.slice(offset, offset + limit)
          return { channels: page, next: offset + limit < rows.length ? String(offset + limit) : null }
        }
        case 'channel':
          return channelSummary(query.channel)
        case 'actors': {
          const rows = actorList().filter((actor) => actor.kind === 'agent')
          const offset = Math.max(0, Number(query.cursor) || 0)
          const page = rows.slice(offset, offset + limit)
          return { actors: page, next: offset + limit < rows.length ? String(offset + limit) : null }
        }
        case 'members': {
          const rows = memberList().map((member) => {
            const actor = memberActorId(member.handle)
            const tasks = [...t.messages.entries()].map(([, message]) => message)
              .map(effectiveTaskMessage)
              .filter((message) => message.task && message.task.for === actor && OPEN_STATES.has(message.task.state)).length
            return { ...member, actor, tasks }
          })
          const offset = Math.max(0, Number(query.cursor) || 0)
          const page = rows.slice(offset, offset + limit)
          return { members: page, next: offset + limit < rows.length ? String(offset + limit) : null }
        }
        case 'tasks': {
          const channel = cleanChannel(query.channel)
          const stateFilter = String(query.state || 'all')
          const rows = [...t.messages.entries()]
            .map(([, message]) => message)
            .filter((message) => message.task && !message.deleted)
            .map(effectiveTaskMessage)
            .filter((message) => !channel || message.channel === channel || message.channel.startsWith(`${channel}/`))
            .filter((message) => {
              const taskState = message.task.state
              if (stateFilter === 'all') return true
              if (stateFilter === 'open') return OPEN_STATES.has(taskState)
              return taskState === stateFilter
            })
            .map(summary)
          sortBoardRows(rows, 'tasks', query.sort)
          const offset = Math.max(0, Number(query.cursor) || 0)
          const page = rows.slice(offset, offset + limit)
          return { tasks: page, cursor: String(offset + page.length) }
        }
        case 'inbox': {
          const kind = String(query.kind || 'all')
          const items = Object.values(inboxItems())
            .map((item) => {
              const root = t.messages.get(String(item.thread))
              if (!root) return null
              const last = lastVisibleMessage(root)
              return { ...item, first: effectiveTaskMessage(root), last }
            })
            .filter(Boolean)
            .filter((item) => {
              const sleeping = item.snoozed !== null && item.snoozed !== undefined
              if (kind === 'snoozed') return sleeping
              if (sleeping) return false
              if (kind === 'unread') return item.unread > 0
              if (kind === 'read') return item.unread === 0
              return true
            })
          sortBoardRows(items, 'inbox', query.sort)
          return { items, cursor: String(state.seq) }
        }
        case 'follows':
          return { follows: array(collection('follows')), older: null }
        case 'schedules': {
          const channel = cleanChannel(query.channel)
          return {
            schedules: Object.values(object(collection('schedules')))
              .filter((schedule) => !channel || schedule.channel === channel)
              .sort((a, b) => Date.parse(a.next || a.first || 0) - Date.parse(b.next || b.first || 0)),
          }
        }
        case 'events': {
          const channel = cleanChannel(query.channel)
          const text = typeof query.text === 'string' ? query.text.trim().toLowerCase() : ''
          const rows = [...t.events.entries()]
            .map(([, event]) => event)
            .filter((event) => {
              if (channel && event.message?.channel !== channel) return false
              if (!text) return true
              return `${String(event.message?.text || event.payload?.text || '')}\n${titleOfMessage(event.message)}`
                .toLowerCase()
                .includes(text)
            })
            .sort((a, b) => Number(a.cursor) - Number(b.cursor))
          if (String(query.kind || 'latest') === 'history') {
            const after = Number(query.cursor) || 0
            const remaining = rows.filter((event) => Number(event.cursor) > after)
            const page = remaining.slice(0, 200)
            return {
              events: page,
              cursor: remaining.length > 200 ? page.at(-1)?.cursor || String(after) : String(after),
            }
          }
          const last = Math.max(1, Math.min(100, Number(query.last) || 100))
          return { events: rows.slice(-last), cursor: String(state.seq) }
        }
        case 'syncs':
          return { sources: [], syncs: [], managed: false }
        case 'schemas':
          return { schemas: array(collection('schemas')) }
        case 'watchers':
          return { watchers: array(collection('watchers')) }
        case 'grants':
          return { grants: array(collection('grants')) }
        case 'me':
          return state.me
        default:
          throw new Error('未知的 Board 视图')
      }
    },


    async fireSchedule(id, atMs = null) {
      return enqueue(async () => {
        const nowMs = atMs ?? currentMs()
        const schedules = object(collection('schedules'))
        const schedule = schedules[id]
        if (!schedule) throw new Error('定时消息不存在')
        const due = Date.parse(schedule.next || schedule.first || 0)
        if (!Number.isFinite(due) || due > nowMs) return null
        const context = actorFor(schedule.by?.profile || 'dsh')
        let target = null
        if (schedule.re) {
          try {
            target = rootOf(messageById(schedule.re))
          } catch {
            schedule.next = null
            schedule.state = 'canceled'
            schedule.canceled = { by: context.by, reason: 'dropped' }
            schedules[id] = schedule
            await saveCollection('schedules', schedules)
            return { schedule, message: null }
          }
        }
        const idMessage = nextMessageId()
        const message = makeMessage({
          id: idMessage,
          channel: target?.channel || schedule.channel,
          text: schedule.text,
          re: target?.id || null,
          thread: target?.thread || schedule.thread || uuid(),
          labels: object(schedule.labels),
          by: context.by,
          author: context.author,
          createdAt: ISO(nowMs),
          origin: 'schedule',
        })
        await t.messages.put(message.id, message)
        schedule.sent = (Number(schedule.sent) || 0) + 1
        schedule.last = ISO(nowMs)
        if (schedule.every) {
          const every = Number(schedule.every)
          if (!Number.isFinite(every) || every <= 0) {
            schedule.next = null
            schedule.state = 'canceled'
            schedule.canceled = { by: context.by, reason: 'invalid-every' }
          } else {
            const periods = Math.max(1, Math.floor(Math.max(0, nowMs - due) / every) + 1)
            const next = new Date(due + every * periods).toISOString()
            const until = schedule.until ? Date.parse(schedule.until) : Infinity
            const times = schedule.times == null ? Infinity : Number(schedule.times)
            schedule.next = next
            if (schedule.sent >= times || Date.parse(next) > until) {
              schedule.state = 'completed'
              schedule.next = null
            }
          }
        } else {
          schedule.next = null
          schedule.state = 'completed'
        }
        schedules[id] = schedule
        await notifyInbox(message)
        await saveCollection('schedules', schedules)
        await pushEvent(
          'message.posted',
          {
            from: null,
            channel: message.channel,
            text: message.text,
            re: message.re,
            replyTo: null,
            thread: message.thread,
            labels: message.labels,
            noSync: false,
            by: message.by,
            origin: message.origin,
          },
          context.eventActor,
          message,
          message.createdAt,
          target?.task ? String(target.id) : undefined,
        )
        await saveState()
        return { schedule, message }
      })
    },

    nextSchedule() {
      const rows = Object.values(object(collection('schedules')))
        .filter((schedule) => schedule.state === 'pending' && schedule.next)
        .sort((a, b) => Date.parse(a.next) - Date.parse(b.next))
      return rows[0] || null
    },
  }
}
