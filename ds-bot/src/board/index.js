// DSH-native Board host plugin.
//
// The Board is a storage-domain-backed view over the local DSH profile. Agents
// write it through DSH tools; DSH sessions are mirrored into it; the Web client
// only reads it through the authenticated connection route.

import { defineTool } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import { boardDomain } from './domain.js'
import { BOARD_MAX_TEXT, BOARD_TABLES, boardTaskPrompt, createBoardStore, channelForCwd, textOfContent } from './native.js'

export const inject = ['connection', 'storageDomain', 'tools', 'sessionController', 'subagents']
export const Config = z.object({
  subagentProvider: z.string().default('spawn'),
  autoDispatch: z.boolean().default(true),
})

const MAX_BACKFILL_SESSIONS = 12
const MAX_BACKFILL_EXISTING_SESSIONS = 64
const MAX_BACKFILL_MESSAGES = 80
const MAX_SCHEDULE_DELAY = 24 * 60 * 60 * 1000
// Relay roles shown as conversation content. Silent notes, cancellations and stops stay out
// of the Board; tool calls, reasoning and working/progress noise are never mirrored.
const RELAY_MIRROR_ROLES = new Set(['request', 'reply', 'ask_back', 'answer', 'report'])
const ROOM_DEFAULT_CHANNEL = 'dsh/DS-Bot'
const BOARD_VIEWS = [
  'threads',
  'thread',
  'task-timeline',
  'tasks',
  'inbox',
  'channels',
  'channel',
  'actors',
  'members',
  'follows',
  'schedules',
  'events',
  'watchers',
  'syncs',
  'schemas',
  'grants',
  'me',
  'status',
  'attachment',
]
const TASK_STATES = ['ready', 'waiting', 'claimed', 'blocked', 'completed', 'failed', 'canceled', 'archived']
const TASK_ACTIONS = ['claim', 'complete', 'block', 'cancel', 'release', 'needs', 'parent']
const INBOX_ACTIONS = ['list', 'add', 'remove', 'mark', 'unread', 'snooze', 'unsnooze', 'follow', 'unfollow']

const iso = (value) => new Date(value).toISOString()
const labelMap = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const result = {}
  for (const [key, item] of Object.entries(value)) {
    if (!key) continue
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      result[key] = String(item)
    }
  }
  return result
}
const summaryTitle = (summary) => {
  const value = summary?.projections?.values?.title
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (value && typeof value === 'object') {
    for (const key of ['value', 'title']) {
      if (typeof value[key] === 'string' && value[key].trim()) return value[key].trim()
    }
  }
  return null
}

export async function apply(ctx, config = {}) {
  const subagentProvider = config?.subagentProvider || 'spawn'
  const autoDispatch = config?.autoDispatch !== false
  const domain = await ctx.storageDomain.open(boardDomain)
  ctx.effect(() => () => domain.close())
  const tables = Object.fromEntries(BOARD_TABLES.map((name) => [name, domain.table(name)]))
  const store = createBoardStore({ tables })
  await store.init()

  // Narrow service for DS Bot host delegation: create/bind a claimed Board task for
  // one delegated work (#W…) and keep its state in step with that work. The Board
  // remains the source of truth; the host finds a task again by its `work` label.
  const delegatedTaskView = (message) => (message === null || message === undefined
    ? null
    : {
        id: message.id,
        thread: message.thread,
        channel: message.channel,
        title: message.task?.title ?? '',
        state: message.task?.state ?? null,
        parent: message.task?.parent ?? null,
      })
  const delegatedTaskLabels = ({ from, assignee, workRef, labels } = {}) => ({
    ...(labels && typeof labels === 'object' && !Array.isArray(labels) ? labels : {}),
    source: 'delegate_work',
    ...(workRef ? { work: workRef } : {}),
    ...(assignee ? { bot: assignee } : {}),
    ...(from ? { from } : {}),
  })
  const delegatedTaskService = Object.freeze({
    async createDelegatedTask({ sessionId, cwd, from, assignee, title, text, workRef, labels, parent } = {}) {
      const channel = store.sessionInfo(sessionId)?.channel || channelForCwd(cwd) || 'dsh'
      const message = await store.createDelegatedTask({
        channel,
        text,
        title,
        as: from,
        assignee,
        tags: delegatedTaskLabels({ from, assignee, workRef, labels }),
        parent,
      })
      return delegatedTaskView(message)
    },
    async bindDelegatedTask({ taskId, from, assignee, workRef, labels, parent } = {}) {
      const result = await store.bindDelegatedTask({
        id: taskId,
        assignee,
        tags: delegatedTaskLabels({ from, assignee, workRef, labels }),
        workRef,
        parent,
      })
      return delegatedTaskView(result.message)
    },
    async findDelegatedTask({ workRef } = {}) {
      return delegatedTaskView(store.findDelegatedTask(workRef))
    },
    async settleDelegatedTask({ taskId, workRef, outcome, result, reason } = {}) {
      const settled = await store.updateDelegatedTask({ id: taskId, workRef, outcome, result, reason })
      return settled === null ? null : delegatedTaskView(settled.message)
    },
  })
  if (typeof ctx.provide === 'function') {
    ctx.provide('dsBotBoard', delegatedTaskService)
    ctx.provide('dsBoard', delegatedTaskService)
  }

  let closed = false
  let timer
  const controller = new AbortController()
  const warn = (message, error) => console.warn('[dsh-board]', message, error?.message || error || '')

  // DS Bot provides dsBotRoster so mirrored sessions show their real Bot author. The Board
  // also mounts outside DS Bot, so every lookup stays optional and falls back to DSH.
  const rosterService = () => {
    try {
      return typeof ctx.get === 'function' ? ctx.get('dsBotRoster') : undefined
    } catch {
      return undefined
    }
  }
  const sessionOwner = (sessionId) => {
    try {
      const owner = rosterService()?.sessionOwner?.(sessionId)
      if (owner && typeof owner === 'object') return owner
    } catch {
      // A roster from another host or an older DS Bot keeps the legacy behaviour.
    }
    return null
  }
  // DS Bot host notifier for human task comments (optional; absent in a standalone Board).
  const boardNotifyService = () => {
    try {
      return typeof ctx.get === 'function' ? ctx.get('dsBotBoardNotify') : undefined
    } catch {
      return undefined
    }
  }
  const notifyHumanTaskComment = async (comment, text) => {
    try {
      const service = boardNotifyService()
      if (service === undefined || service === null || typeof service.notifyTaskComment !== 'function') return
      const rootMessage = store.read({ view: 'thread', id: comment.id }).message
      if (!rootMessage?.task) return
      const timeline = store.read({ view: 'task-timeline', id: rootMessage.id })
      const taskNode = (timeline.tasks || []).find((item) => item.id === rootMessage.id)
      await service.notifyTaskComment({
        messageId: comment.id,
        text,
        author: typeof comment.author?.name === 'string'
          ? comment.author.name
          : (typeof comment.author?.handle === 'string' ? comment.author.handle : ''),
        rootTaskId: timeline.rootId,
        rootTaskTitle: timeline.root?.title ?? rootMessage.task.title ?? '',
        taskId: rootMessage.id,
        taskTitle: taskNode?.title ?? rootMessage.task.title ?? '',
        createdAt: comment.createdAt,
      })
    } catch (error) {
      warn('human task comment notice failed', error)
    }
  }
  const relayAllowed = (source) => (
    Boolean(source)
    && source.kind === 'bot'
    && source.form === 'relay'
    && RELAY_MIRROR_ROLES.has(source.role)
    && source.silent !== true
  )
  const relaySender = (source) => (
    typeof source?.senderName === 'string' && source.senderName.trim() ? source.senderName.trim() : ''
  )
  // The relay text starts with a synthetic header line (`[Work #W12 from Chief · ...]`);
  // the author and relay labels carry that context, so keep the human-readable body.
  const relayBody = (content) => {
    const raw = textOfContent(content)
    const match = /^\[[^\n]*\]\n/.exec(raw)
    if (!match) return raw.trim()
    const body = raw.slice(match[0].length).trim()
    return body || raw.trim()
  }
  const relayLabels = (source, owner) => {
    const labels = {}
    const role = typeof source?.role === 'string' ? source.role.trim() : ''
    if (role) labels['relay.role'] = role
    const from = relaySender(source)
    if (from) labels['relay.from'] = from
    const to = typeof owner?.name === 'string' ? owner.name.trim() : ''
    if (to && to !== from) labels['relay.to'] = to
    const workRef = typeof source?.workRef === 'string' ? source.workRef.trim() : ''
    if (workRef) labels['relay.workRef'] = workRef
    return labels
  }

  // Narrow bridge for DS Bot's groups module: room lines are mirrored as one discussion
  // thread per room. Without DS Bot the service is simply never called.
  const mirrorRoomLine = (input) => {
    if (closed) return Promise.resolve(null)
    const roomId = typeof input?.roomId === 'string' ? input.roomId.trim() : ''
    const body = typeof input?.text === 'string' ? input.text.trim() : ''
    if (!roomId || !body || !Number.isInteger(input?.seq)) return Promise.resolve(null)
    const workspace = typeof input?.workspace === 'string' ? input.workspace.trim() : ''
    const channel = workspace ? channelForCwd(workspace) : ROOM_DEFAULT_CHANNEL
    const author = typeof input?.author === 'string' && input.author.trim() ? input.author.trim() : null
    return store.mirrorRoomLine({
      roomId,
      title: input?.roomName,
      channel,
      seq: input.seq,
      time: Number.isFinite(input?.time) ? iso(input.time) : undefined,
      text: body,
      author,
    })
  }
  if (typeof ctx.provide === 'function') {
    ctx.provide('dsBoardMirror', Object.freeze({ mirrorRoomLine }))
  }

  // The route is the Web client's only data source. Every request is already
  // authenticated by the DSH connection service.
  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/rs-board.read',
      methods: ['GET'],
      requestBody: 'buffered',
      async fetch(request) {
        const query = Object.fromEntries(new URL(request.url).searchParams)
        const headers = { 'cache-control': 'no-store' }
        try {
          return Response.json(store.read(query), { headers })
        } catch (error) {
          return Response.json({ error: error.message }, { status: 400, headers })
        }
      },
    }),
  )

  // Human posts from the Board panel. Same-origin DSH connection auth only; never
  // accepts forged agent/label/task fields and never dispatches an Agent. A human
  // comment on a task thread notifies Bots through the optional host notifier; other
  // threads and Agent board_post calls never wake anyone.
  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/rs-board.post',
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const headers = { 'cache-control': 'no-store' }
        const fail = (status, error) => Response.json({ ok: false, error }, { status, headers })
        if (request.method !== 'POST') return fail(405, 'Method not allowed')
        let raw
        try {
          raw = await request.json()
        } catch {
          return fail(400, 'Invalid JSON body')
        }
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return fail(400, 'Body must be a JSON object')
        const allowed = new Set(['channel', 'text', 'replyTo'])
        const unexpected = Object.keys(raw).find((key) => !allowed.has(key))
        if (unexpected !== undefined) return fail(400, `Unsupported field: ${unexpected}`)
        if (typeof raw.text !== 'string' || raw.text.trim() === '') return fail(400, 'text must be a non-empty string')
        if (raw.text.length > BOARD_MAX_TEXT) return fail(400, `text is too long (max ${BOARD_MAX_TEXT} characters)`)
        let channel
        if (raw.channel !== undefined && raw.channel !== null) {
          if (typeof raw.channel !== 'string' || raw.channel.trim() === '') return fail(400, 'channel must be a non-empty string')
          channel = raw.channel
        }
        let replyTo
        if (raw.replyTo !== undefined && raw.replyTo !== null) {
          if (typeof raw.replyTo !== 'string' || raw.replyTo.trim() === '') return fail(400, 'replyTo must be a non-empty string')
          replyTo = raw.replyTo.trim()
          if (!/^[A-Za-z0-9_-]+$/.test(replyTo)) return fail(400, 'Invalid replyTo message id')
        }
        if (!replyTo && !channel) return fail(400, 'channel or replyTo is required')
        let message
        try {
          message = await store.postMessage({ channel, text: raw.text, replyTo })
        } catch (error) {
          const reason = String(error?.message || error || 'Request failed')
          const status = error?.statusCode || (/不存在/.test(reason) ? 404 : 400)
          return fail(status, reason)
        }
        await notifyHumanTaskComment(message, raw.text)
        return Response.json({ ok: true, message }, { headers })
      },
    }),
  )

  // Human acceptance/archive from the Board panel. Same-origin DSH connection auth
  // only; accepts just the task id, never forged agent/label/task fields, and never
  // dispatches or wakes an Agent.
  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/rs-board.archive',
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        const headers = { 'cache-control': 'no-store' }
        const fail = (status, error) => Response.json({ ok: false, error }, { status, headers })
        if (request.method !== 'POST') return fail(405, 'Method not allowed')
        let raw
        try {
          raw = await request.json()
        } catch {
          return fail(400, 'Invalid JSON body')
        }
        if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return fail(400, 'Body must be a JSON object')
        const allowed = new Set(['id'])
        const unexpected = Object.keys(raw).find((key) => !allowed.has(key))
        if (unexpected !== undefined) return fail(400, `Unsupported field: ${unexpected}`)
        if (typeof raw.id !== 'string' || raw.id.trim() === '') return fail(400, 'id must be a non-empty string')
        const id = raw.id.trim()
        if (!/^[A-Za-z0-9_-]+$/.test(id)) return fail(400, 'Invalid task id')
        try {
          const result = await store.archiveTask(id)
          return Response.json({ ok: true, message: result.message }, { headers })
        } catch (error) {
          const message = String(error?.message || error || 'Request failed')
          const status = error?.statusCode || (/不存在/.test(message) ? 404 : 400)
          return fail(status, message)
        }
      },
    }),
  )

  const sessionContext = (exec) => {
    const session = exec.agent?.session
    const sessionId = session?.id || exec.agent?.id
    const info = sessionId ? store.sessionInfo(sessionId) : null
    let agentName = 'dsh'
    try {
      if (exec.agent) agentName = ctx.subagents.namesOf(exec.agent)?.self || 'dsh'
    } catch {
      // A non-live/agentless execution keeps the legacy Board author.
    }
    return {
      session,
      sessionId,
      info,
      agentName,
      cwd: session?.header?.cwd,
      channel: info?.channel || channelForCwd(session?.header?.cwd) || 'dsh',
    }
  }

  async function dispatchReadyTasks(exec, { onlyId, force = false } = {}) {
    const report = { dispatched: [], skipped: [], errors: [] }
    const caller = exec?.agent
    if (!caller) {
      report.errors.push({ reason: 'Board dispatch requires a live DSH agent' })
      return report
    }
    let root
    try {
      root = ctx.subagents.rootOf(caller)
    } catch (error) {
      report.errors.push({ reason: `Board root unavailable: ${error.message}` })
      return report
    }
    const provider = ctx.subagents.getProvider(subagentProvider)
    if (!provider) {
      report.errors.push({ reason: `DSH subagent provider "${subagentProvider}" is not registered` })
      return report
    }
    const signal = exec.signal || new AbortController().signal
    const tasks = store.read({ view: 'tasks', state: 'ready', limit: 200 }).tasks || []
    const members = store.read({ view: 'members', limit: 200 }).members || []
    const localChildren = new Map()
    let descendants
    for (const row of tasks) {
      const task = row?.message?.task
      if (!task) continue
      if (onlyId && String(row.message.id) !== String(onlyId)) continue
      if (task.dispatch && !force) {
        report.skipped.push({ id: row.message.id, reason: 'already dispatched' })
        continue
      }
      if (!task.for) {
        report.skipped.push({ id: row.message.id, reason: 'no assignee' })
        continue
      }
      const member = members.find((item) => item.actor === task.for)
      if (!member) {
        report.errors.push({ id: row.message.id, reason: `assignee ${task.for} is not a Board member` })
        continue
      }
      if (member.handle === 'lead') {
        report.skipped.push({ id: row.message.id, reason: 'lead is the root dispatcher' })
        continue
      }
      if (member.agentPreset && !provider.capabilities.agentPreset) {
        report.errors.push({ id: row.message.id, reason: `provider "${subagentProvider}" does not support agentPreset` })
        continue
      }
      if (member.agentOptions && !provider.capabilities.agentOptions) {
        report.errors.push({ id: row.message.id, reason: `provider "${subagentProvider}" does not support agentOptions` })
        continue
      }
      const content = [{ type: 'text', text: boardTaskPrompt(row.message, member) }]
      try {
        let targetId = localChildren.get(member.handle)
        if (!targetId && descendants === undefined) {
          descendants = await ctx.subagents.listDescendants(root.id, signal)
        }
        if (!targetId && descendants !== undefined) {
          targetId = descendants.find((entry) => entry.kind === 'child' && entry.path === member.handle)?.id
        }
        let sessionId
        let messageId
        let mode
        if (targetId) {
          messageId = await ctx.subagents.sendMessage(root, targetId, content, { signal })
          sessionId = targetId
          mode = 'resumed'
        } else {
          const started = await ctx.subagents.startActivation({
            provider: subagentProvider,
            label: `Board task #${row.message.id}: ${String(row.message.task?.title || row.message.text || '').slice(0, 80)}`,
            name: member.handle,
            prompt: content,
            parent: root,
            signal,
            delivery: 'parent',
            ...(exec.agent?.session?.header?.cwd ? { cwd: exec.agent.session.header.cwd } : {}),
            ...(member.agentPreset ? { agentPreset: member.agentPreset } : {}),
            ...(member.agentOptions ? { agentOptions: member.agentOptions } : {}),
          })
          sessionId = started.childId
          messageId = started.messageId
          mode = 'started'
          localChildren.set(member.handle, started.childId)
          descendants = undefined
        }
        await store.recordTaskDispatch({
          id: row.message.id,
          dispatch: { at: iso(Date.now()), member: member.handle, sessionId, mode, messageId: messageId || null },
        })
        await store.recordMemberDispatch({
          handle: member.handle,
          sessionId,
          taskId: row.message.id,
          mode,
          messageId: messageId || null,
        })
        report.dispatched.push({ id: row.message.id, member: member.handle, sessionId, mode, messageId: messageId || null })
      } catch (error) {
        await store.recordTaskDispatch({
          id: row.message.id,
          dispatch: { at: iso(Date.now()), member: member.handle, error: error.message || String(error), mode: 'error' },
        }).catch(() => {})
        report.errors.push({ id: row.message.id, member: member.handle, reason: error.message || String(error) })
      }
    }
    return report
  }

  const registerTool = (definition) => {
    ctx.effect(() => ctx.tools.register(defineTool(definition)))
  }

  registerTool({
    name: 'board_read',
    description:
      'Read the DSH Board, the local message/task/inbox board shared by the DSH user and agents. ' +
      'Start with view "threads" or "tasks", then open a thread with view "thread" and its id. ' +
      'Use view "task-timeline" with a task id (root or subtask) for its root task timeline: root message, chain tasks, ' +
      'aggregated replies, status/dispatch/subagent events and subagentSessions; requesting any task in a chain returns the same root timeline. ' +
      'Tasks carry an optional parent (the big-task container); a parent chain aggregates all descendants, including parent-only and canceled subtasks, under the root task. ' +
      'Use "channels" for the group list and view "channel" with a channel name for one group\'s participants, threads and totals; ' +
      'use "inbox" for the local user inbox, "search" through the threads view text filter, and ' +
      'the other views for actors, members, follows, schedules, events, watchers, syncs, schemas, grants, me, status or an attachment. ' +
      'threads, tasks and inbox can be ordered by "time" or by task state with "status"/"status-desc"; the tasks view defaults to status. ' +
      'When working a task, post short progress comments on your task thread with board_post({reply_to: taskId, text}); the root task timeline aggregates subtask comments.',
    parameters: {
      view: { type: 'string', required: true, enum: BOARD_VIEWS, description: 'Board view to read. task-timeline aggregates a root task and its subtasks.' },
      id: { type: 'string', description: 'Thread root message id, task id for task-timeline, or attachment id.' },
      channel: { type: 'string', description: 'Channel filter, or the group name for view "channel".' },
      text: { type: 'string', description: 'Text filter for threads or events.' },
      state: { type: 'string', enum: ['all', 'open', ...TASK_STATES], description: 'Task state filter.' },
      kind: { type: 'string', description: 'inbox: all/unread/read/snoozed; events: latest/history.' },
      sort: { type: 'string', enum: ['time', 'status', 'status-desc'], description: 'Ordering for threads/tasks/inbox; tasks defaults to status.' },
      cursor: { type: 'string', description: 'View-specific page cursor.' },
      limit: { type: 'number', description: 'Maximum rows, bounded by the view.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      const query = { ...args }
      if (query.limit !== undefined && query.view === 'events') query.last = query.limit
      return JSON.stringify(store.read(query), null, 2)
    },
    presentCall: (args) => ({ card: 'generic', title: 'Read Board: ' + args.view, kind: 'other', rawInput: args }),
  })

  registerTool({
    name: 'board_post',
    description:
      'Post a message to the DSH Board. Without reply_to, start a new thread in a channel; with ' +
      'reply_to, reply to an existing thread. If channel is omitted, the post goes to the calling ' +
      'session\'s DSH channel. Use as to set the visible author profile (default: the caller DSH agent name). ' +
      'When working a Board task, reply to your own task id (reply_to) with short progress comments at start, ' +
      'key milestones, and before completing; subtask comments stay on the subtask thread and appear in the root task timeline.',
    parameters: {
      text: { type: 'string', required: true, description: 'Message text.' },
      channel: { type: 'string', description: 'New thread channel; ignored when reply_to is set.' },
      reply_to: { type: 'string', description: 'Message id to reply to.' },
      labels: { type: 'json', description: 'Optional label object, e.g. {"severity":"high"}.' },
      as: { type: 'string', description: 'Author profile on the Board (default: caller DSH agent name).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const context = sessionContext(exec)
      const channel = args.reply_to
        ? undefined
        : args.channel || context.info?.channel || context.channel
      const message = await store.postMessage({
        channel,
        text: args.text,
        replyTo: args.reply_to,
        labels: labelMap(args.labels),
        as: args.as || context.agentName,
      })
      return JSON.stringify(
        {
          ok: true,
          id: message.id,
          thread: message.thread,
          channel: message.channel,
          re: message.re,
          author: message.author.name,
        },
        null,
        2,
      )
    },
    presentCall: (args) => ({
      card: 'generic',
      title: args.reply_to ? 'Reply on Board' : 'Post to Board',
      kind: 'other',
      rawInput: args,
    }),
  })

  registerTool({
    name: 'board_task',
    description:
      'Create and work with tasks on the DSH Board. Create a task thread with an optional short title kept separate from the full description in text ' +
      '(optionally assigning it to a Board member; the Board auto-dispatches ready assigned tasks), claim it, complete it with ' +
      'a result, block it with a reason, cancel it, release a claim, change its dependency list, or set/clear its parent task. ' +
      'Task ids are Board message ids (from board_read, the delegated task prompt, or the task reference). ' +
      'Use one root big task (no parent) per user requirement as the container; create every dispatch/implementation/merge/verification/fix task with parent set to the big task or an upper subtask instead of more root tasks. ' +
      'needs only marks real prerequisites; parent marks hierarchy. When scope changes or work is reassigned, cancel or replace only the affected subtask (canceled subtasks stay in the hierarchy) and never cancel or delete the big task; complete the big task only when the whole requirement is done. ' +
      'While working a task, post short progress comments with board_post({reply_to: your task id, text}) at start, key milestones, and before completing; ' +
      'subtasks comment on their own task thread and the root task timeline aggregates them. The complete result stays the final result.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['create', 'dispatch', ...TASK_ACTIONS],
        description: 'Task action. dispatch starts ready assigned tasks now.',
      },
      id: { type: 'string', description: 'Task message id for non-create actions.' },
      channel: { type: 'string', description: 'Channel for a new task; defaults to the session channel.' },
      title: {
        type: 'string',
        description: 'Optional short task title for action create, separate from the full description in text. Trimmed; at most 200 characters; omit or pass an empty string for no title.',
      },
      text: { type: 'string', description: 'Full task description when action is create (not the short title; use title for the task heading).' },
      needs: { type: 'array', items: { type: 'string' }, description: 'Real prerequisite task ids only (needs expresses dependency, not hierarchy).' },
      parent: {
        type: 'string',
        description: 'Optional parent task id for action create (the big-task container); for action parent, the new parent task id, or an empty string/omitted value to clear the parent.',
      },
      result: { type: 'string', description: 'Result when completing a task.' },
      reason: { type: 'string', description: 'Reason for block/cancel.' },
      labels: { type: 'json', description: 'Optional task labels.' },
      assignee: { type: 'string', description: 'Optional Board agent profile the new task is for (e.g. reviewer). Only that agent can claim it.' },
      as: { type: 'string', description: 'Acting profile (default: caller DSH agent name).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const context = sessionContext(exec)
      if (args.action === 'dispatch') {
        const dispatch = await dispatchReadyTasks(exec, { onlyId: args.id, force: true })
        return JSON.stringify({ ok: true, ...dispatch }, null, 2)
      }
      if (args.action === 'create') {
        const message = await store.createTask({
          channel: args.channel || context.info?.channel || context.channel,
          title: args.title,
          text: args.text,
          as: args.as || context.agentName,
          tags: labelMap(args.labels),
          needs: args.needs || [],
          assignee: args.assignee,
          parent: args.parent,
        })
        const dispatch = autoDispatch ? await dispatchReadyTasks(exec, { onlyId: message.id }) : null
        return JSON.stringify(
          {
            ok: true,
            id: message.id,
            thread: message.thread,
            state: message.task.state,
            ...(message.task.title ? { title: message.task.title } : {}),
            task: message.task,
            ...(dispatch ? { dispatch } : {}),
          },
          null,
          2,
        )
      }
      const result = await store.taskAction({
        action: args.action,
        id: args.id,
        as: args.as || context.agentName,
        result: args.result,
        reason: args.reason,
        needs: args.needs,
        parent: args.parent,
      })
      const dispatch =
        autoDispatch && ['complete', 'release', 'needs'].includes(args.action)
          ? await dispatchReadyTasks(exec)
          : null
      return JSON.stringify(
        {
          ok: true,
          id: result.message.id,
          state: result.task.state,
          previous: result.previous,
          ...(result.task.title ? { title: result.task.title } : {}),
          task: result.task,
          ...(dispatch ? { dispatch } : {}),
        },
        null,
        2,
      )
    },
    presentCall: (args) => ({
      card: 'generic',
      title: args.action === 'create' ? 'Create Board task' : 'Update Board task',
      kind: 'other',
      rawInput: args,
    }),
  })

  registerTool({
    name: 'board_member',
    description:
      'Define and manage Board agent members. A member is a DSH agent identity (handle) with a role, ' +
      'instructions and optional DSH agent preset. board_task assignee must reference a member. ' +
      'Use create/update to maintain the persistent member registry; remove refuses root lead and members with open tasks.',
    parameters: {
      action: { type: 'string', required: true, enum: ['create', 'update', 'remove'], description: 'Member action.' },
      handle: { type: 'string', required: true, description: 'Unique DSH agent name/handle (lowercase letters, digits, hyphen; e.g. reviewer).' },
      name: { type: 'string', description: 'Display name.' },
      role: { type: 'string', description: 'Short role label.' },
      instructions: { type: 'string', description: 'Member-specific instructions prepended to Board task dispatch prompts.' },
      agent_preset: { type: 'string', description: 'Optional DSH agent preset id for this member (e.g. minimal).' },
      provider: { type: 'string', description: 'Optional child LLM provider override.' },
      model: { type: 'string', description: 'Optional child LLM model override.' },
      reasoning_effort: { type: 'string', description: 'Optional child reasoning effort.' },
      max_tokens: { type: 'number', description: 'Optional child max tokens.' },
      as: { type: 'string', description: 'Acting profile (default: caller DSH agent name).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const context = sessionContext(exec)
      const as = args.as || context.agentName
      if (args.action === 'remove') {
        const member = await store.removeMember({ handle: args.handle, as })
        return JSON.stringify({ ok: true, removed: member.handle }, null, 2)
      }
      const hasAgentOptions = ['provider', 'model', 'reasoning_effort', 'max_tokens'].some(
        (key) => args[key] !== undefined,
      )
      const member = await store.saveMember({
        handle: args.handle,
        name: args.name,
        role: args.role,
        instructions: args.instructions,
        agentPreset: args.agent_preset,
        agentOptions: hasAgentOptions
          ? {
              provider: args.provider,
              model: args.model,
              reasoningEffort: args.reasoning_effort,
              maxTokens: args.max_tokens,
            }
          : undefined,
        as,
        create: args.action === 'create',
      })
      return JSON.stringify({ ok: true, member }, null, 2)
    },
    presentCall: (args) => ({ card: 'generic', title: 'Board member: ' + args.action, kind: 'other', rawInput: args }),
  })

  registerTool({
    name: 'board_inbox',
    description:
      'Read and manage the DSH Board inbox. List inbox items, add or remove a thread, mark it read ' +
      'or unread, snooze/unsnooze it, or follow/unfollow a channel or thread.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: INBOX_ACTIONS,
        description: 'Inbox action.',
      },
      thread: { type: 'string', description: 'Thread root message id (the `thread` on an inbox item, not a discussion UUID returned by board_post/board_task).' },
      channel: { type: 'string', description: 'Channel for follow/unfollow.' },
      until: { type: 'string', description: 'Snooze time: ISO instant or 1h/2d duration.' },
      kind: {
        type: 'string',
        enum: ['all', 'unread', 'read', 'snoozed'],
        description: 'Inbox list filter.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      if (args.action === 'list') {
        return JSON.stringify(store.read({ view: 'inbox', kind: args.kind || 'all' }), null, 2)
      }
      const result = await store.inboxAction({
        action: args.action,
        thread: args.thread,
        channel: args.channel,
        until: args.until,
      })
      return JSON.stringify({ ok: true, ...result }, null, 2)
    },
    presentCall: (args) => ({ card: 'generic', title: 'Board inbox: ' + args.action, kind: 'other', rawInput: args }),
  })

  async function mirrorEvent(sessionId, event, { title, channel, createdAt, owner }) {
    const ownerName = typeof owner?.name === 'string' && owner.name.trim() ? owner.name.trim() : undefined
    if (event.type === 'user/message') {
      const source = event.data?.source
      if (source?.kind === 'user') {
        const text = textOfContent(event.data.content)
        if (!text) return
        await store.ensureSessionRoot({ sessionId, title: title || text, channel, createdAt, owner: ownerName })
        await store.mirrorSessionMessage({
          sessionId,
          seq: event.seq,
          role: 'user',
          text,
          time: iso(event.time),
          channel,
          title: title || text,
        })
        return
      }
      if (!relayAllowed(source)) return
      const text = relayBody(event.data.content)
      if (!text) return
      const from = relaySender(source) || ownerName || 'Bot'
      const rootTitle = title || (ownerName ? `${ownerName} 的会话` : 'DSH 会话')
      await store.ensureSessionRoot({ sessionId, title: rootTitle, channel, createdAt, owner: ownerName })
      await store.mirrorSessionMessage({
        sessionId,
        seq: event.seq,
        role: 'relay',
        text,
        time: iso(event.time),
        channel,
        title: rootTitle,
        author: from,
        labels: relayLabels(source, owner),
      })
      return
    }
    if (event.type === 'assistant/message') {
      const text = textOfContent(event.data?.message?.content)
      if (!text) return
      await store.ensureSessionRoot({ sessionId, title: title || 'DSH 会话', channel, createdAt, owner: ownerName })
      await store.mirrorSessionMessage({
        sessionId,
        seq: event.seq,
        role: 'assistant',
        text,
        time: iso(event.time),
        channel,
        title: title || 'DSH 会话',
        author: ownerName,
      })
    }
  }

  const titleService = () => ctx.get('sessionTitle')
  const liveTitle = (session) => {
    try {
      return titleService()?.get?.(session)?.title || null
    } catch {
      return null
    }
  }

  async function updateTitle(session, event, owner) {
    const title = typeof event.data?.title === 'string' ? event.data.title : ''
    if (!title) return
    const ownerName = typeof owner?.name === 'string' && owner.name.trim() ? owner.name.trim() : undefined
    if (store.sessionInfo(session.id)) {
      await store.updateSessionTitle(session.id, title)
      if (ownerName) await store.relabelSession({ sessionId: session.id, owner: ownerName })
      return
    }
    await store.ensureSessionRoot({
      sessionId: session.id,
      title,
      channel: channelForCwd(session.header?.cwd),
      createdAt: iso(session.header?.createdAt || event.time || Date.now()),
      owner: ownerName,
    })
  }

  const observedSubagents = new Set()
  const observeSubagentSession = (session, event) => {
    const sessionId = typeof session?.id === 'string' ? session.id.trim() : ''
    if (!sessionId || observedSubagents.has(sessionId)) return
    const header = session.header || {}
    const parentSessionId = typeof header.parentSession === 'string' && header.parentSession.trim()
      ? header.parentSession.trim()
      : null
    const owner = parentSessionId ? sessionOwner(parentSessionId) : null
    const title = liveTitle(session)
    const label = typeof header.label === 'string' && header.label.trim()
      ? header.label.trim()
      : (typeof title === 'string' && title.trim() ? title.trim() : undefined)
    const name = typeof header.name === 'string' && header.name.trim() ? header.name.trim() : undefined
    const at = typeof event?.time === 'string' && Number.isFinite(Date.parse(event.time))
      ? event.time
      : iso(Number.isFinite(event?.time) ? event.time : Date.now())
    store.recordSubagentSession({
      sessionId,
      parentSessionId,
      owner: owner && owner.roomId === undefined ? owner : undefined,
      label,
      name,
      at,
    }).then((result) => {
      if (result !== null && result !== undefined) observedSubagents.add(sessionId)
    }).catch((error) => warn('subagent timeline node failed', error))
  }

  ctx.on('session/event', (session, event) => {
    if (closed) return
    if (session.header?.origin === 'subagent') {
      observeSubagentSession(session, event)
      return
    }
    const owner = sessionOwner(session.id)
    // Group member Sessions speak through the room ledger, which has its own Board thread.
    if (owner?.roomId) return
    if (event.type === 'session/title') {
      updateTitle(session, event, owner).catch((error) => warn('session title mirror failed', error))
      return
    }
    if (event.type !== 'user/message' && event.type !== 'assistant/message') return
    if (event.type === 'user/message') {
      const source = event.data?.source
      if (source?.kind !== 'user' && !relayAllowed(source)) return
    }
    mirrorEvent(session.id, event, {
      title: liveTitle(session),
      channel: channelForCwd(session.header?.cwd),
      createdAt: iso(session.header?.createdAt || event.time || Date.now()),
      owner,
    }).catch((error) => warn('session event mirror failed', error))
  })

  ctx.on('subagent/end', (info) => {
    if (closed) return
    const sessionId = typeof info?.id === 'string' ? info.id.trim() : ''
    if (!sessionId) return
    store.updateSubagentSession({
      sessionId,
      state: 'ended',
      endedAt: iso(Date.now()),
    }).catch((error) => warn('subagent timeline end failed', error))
  })

  async function backfill(signal) {
    const summaries = await ctx.sessionController.list({}, signal)
    const items = summaries.items || []
    const byId = new Map(items.map((summary) => [summary.sessionId, summary]))
    const existingIds = typeof store.mirroredSessionIds === 'function' ? store.mirroredSessionIds() : []
    // Relabel already mirrored threads even when their Session is no longer in the recent list.
    for (const sessionId of existingIds) {
      if (signal.aborted || closed) return
      const owner = sessionOwner(sessionId)
      if (!owner?.name || owner.roomId) continue
      try {
        await store.relabelSession({ sessionId, owner: owner.name })
      } catch (error) {
        warn(`session relabel failed for ${sessionId}`, error)
      }
    }
    const recent = items
      .filter((summary) => !summary.blank && summary.origin !== 'subagent')
      .slice(0, MAX_BACKFILL_SESSIONS)
    const seen = new Set(recent.map((summary) => summary.sessionId))
    const existing = existingIds
      .filter((sessionId) => !seen.has(sessionId))
      .map((sessionId) => byId.get(sessionId))
      .filter((summary) => summary && !summary.blank && summary.origin !== 'subagent')
      .slice(0, MAX_BACKFILL_EXISTING_SESSIONS)
    const targets = [...recent, ...existing]
    for (const summary of targets) {
      if (signal.aborted || closed) return
      const sessionId = summary.sessionId
      const owner = sessionOwner(sessionId)
      if (owner?.roomId) continue
      const ownerName = typeof owner?.name === 'string' && owner.name.trim() ? owner.name.trim() : undefined
      const channel = channelForCwd(summary.cwd)
      const createdAt = iso(summary.updatedAt || Date.now())
      const title = summaryTitle(summary)
      let page
      try {
        page = await ctx.sessionController.events(
          { address: { kind: 'session', sessionId }, maxMessages: MAX_BACKFILL_MESSAGES },
          signal,
        )
      } catch (error) {
        warn(`session history read failed for ${sessionId}`, error)
        continue
      }
      const events = (page.records || [])
        .filter((record) => record?.type === 'event' && record.event)
        .map((record) => record.event)
        .sort((a, b) => a.seq - b.seq)
      const firstUser = events
        .map((event) =>
          event.type === 'user/message' && event.data?.source?.kind === 'user'
            ? textOfContent(event.data.content)
            : '',
        )
        .find(Boolean)
      const rootTitle = title || firstUser || 'DSH 会话'
      await store.ensureSessionRoot({ sessionId, title: rootTitle, channel, createdAt, owner: ownerName })
      if (ownerName) await store.relabelSession({ sessionId, owner: ownerName })
      for (const event of events) {
        if (signal.aborted || closed) return
        await mirrorEvent(sessionId, event, { title: rootTitle, channel, createdAt, owner })
      }
    }
  }

  function armSchedule() {
    if (closed) return
    clearTimeout(timer)
    timer = undefined
    const schedule = store.nextSchedule()
    if (!schedule?.next) return
    const due = Date.parse(schedule.next)
    const delay = Math.max(
      0,
      Math.min(Number.isFinite(due) ? due - Date.now() : 60_000, MAX_SCHEDULE_DELAY),
    )
    timer = setTimeout(async () => {
      timer = undefined
      if (closed) return
      try {
        await store.fireSchedule(schedule.id)
      } catch (error) {
        warn(`schedule ${schedule.id} failed`, error)
        if (!closed) timer = setTimeout(armSchedule, 60_000)
        return
      }
      armSchedule()
    }, delay)
  }

  // The backfill runs after the read route and tools are available, so the
  // Board is usable immediately while sessions stream in. The signal stops it
  // before the domain handle closes.
  ctx.effect(() => {
    backfill(controller.signal).catch((error) => warn('session backfill failed', error))
    armSchedule()
    return () => {
      closed = true
      controller.abort()
      clearTimeout(timer)
    }
  })
}
