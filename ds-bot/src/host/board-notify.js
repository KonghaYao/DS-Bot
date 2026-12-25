// Host half of Board task-comment notifications. A human comment posted from the
// Board panel to a task thread wakes the mentioned Bots (or the Main Bot when no
// known Bot is mentioned) in their existing own chat. The Board plugin calls the
// narrow `dsBotBoardNotify` service when a host provides it; without the host the
// Board simply keeps the comment without waking anyone.
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { mentionSpans } from '../shared/mentions.js'

const MAX_NOTIFIED_KEYS = 1000

const cleanText = (value) => (typeof value === 'string' ? value.trim() : '')

export function formatBoardCommentNotice(comment = {}) {
  const text = typeof comment?.text === 'string' ? comment.text : ''
  const author = cleanText(comment?.author)
  const rootTaskId = cleanText(comment?.rootTaskId)
  const rootTaskTitle = cleanText(comment?.rootTaskTitle)
  const taskId = cleanText(comment?.taskId) || rootTaskId
  const taskTitle = cleanText(comment?.taskTitle) || rootTaskTitle
  const lines = [
    '[Board 任务评论] 人类在 DSH Board 任务时间线发表了新评论。',
    `来自人类${author ? `：${author}` : ''}`,
    `根任务：#${rootTaskId}${rootTaskTitle ? ` ${rootTaskTitle}` : ''}`,
  ]
  if (taskId !== rootTaskId) {
    lines.push(`评论任务：#${taskId}${taskTitle ? ` ${taskTitle}` : ''}`)
  }
  lines.push(
    '评论内容：',
    text,
    '',
    `请查看根任务时间线：board_read({ view: "task-timeline", id: "${rootTaskId}" })`,
    `并用 board_post({ reply_to: "${taskId}", text: "..." }) 回复任务线程。`,
  )
  return lines.join('\n')
}

export function install(rt) {
  const { ctx, state } = rt
  const notified = new Set()
  const pending = new Set()

  const rememberNotified = (key) => {
    notified.add(key)
    while (notified.size > MAX_NOTIFIED_KEYS) notified.delete(notified.values().next().value)
  }

  const botEntries = () => Object.entries(state.bots ?? {})
    .filter(([, bot]) => bot !== null && typeof bot === 'object' && typeof bot.name === 'string' && bot.name.trim() !== '')
    .map(([key, bot]) => ({
      id: typeof bot.id === 'string' && bot.id !== '' ? bot.id : key,
      name: bot.name,
      bot,
    }))

  const resolveRecipients = (text) => {
    const entries = botEntries()
    if (entries.length === 0) return []
    const chosen = []
    const seen = new Set()
    for (const span of mentionSpans(text, entries)) {
      if (!span?.bot) continue
      const id = span.bot.id
      if (seen.has(id)) continue
      seen.add(id)
      const bot = (typeof rt.botOf === 'function' ? rt.botOf(id) : undefined) ?? state.bots?.[id] ?? span.bot.bot
      if (bot === undefined || bot === null) continue
      chosen.push({ id, bot })
    }
    if (chosen.length > 0) return chosen
    const mainId = Array.isArray(state.mainBotIds) ? state.mainBotIds[0] : undefined
    if (typeof mainId !== 'string' || mainId === '') return []
    const mainBot = (typeof rt.botOf === 'function' ? rt.botOf(mainId) : undefined) ?? state.bots?.[mainId]
    if (mainBot === undefined || mainBot === null) return []
    const id = typeof mainBot.id === 'string' && mainBot.id !== '' ? mainBot.id : mainId
    return [{ id, bot: mainBot }]
  }

  const targetSessionOf = (bot, botId) => {
    const chat = typeof rt.chatOf === 'function' ? rt.chatOf(botId) : undefined
    if (typeof chat === 'string' && chat !== '' && chat !== botId) return chat
    if (typeof bot?.sessionId === 'string' && bot.sessionId !== '') return bot.sessionId
    if (typeof chat === 'string' && chat !== '') return chat
    return typeof bot?.id === 'string' && bot.id !== '' ? bot.id : undefined
  }

  const flushSession = async (agent) => {
    const sessions = ctx?.sessions ?? (typeof ctx?.get === 'function' ? ctx.get('sessions') : undefined)
    if (sessions !== undefined && sessions !== null && typeof sessions.flush === 'function') {
      await sessions.flush(agent?.session)
    }
  }

  const deliver = async (sessionId, message, idempotencyKey) => {
    const run = async () => {
      await rt.ensureCapabilities?.(sessionId)
      const agent = typeof rt.resolveAgent === 'function'
        ? await rt.resolveAgent(sessionId)
        : await ctx?.get?.('agents')?.get?.(sessionId)
      if (agent === undefined || agent === null) throw new Error(`session ${sessionId} is not available`)
      if (typeof agent.followup === 'function') {
        agent.followup(message, { idempotencyKey })
      } else if (typeof agent.send === 'function') {
        await agent.send(message)
      } else if (typeof agent.inbox?.enqueue === 'function') {
        agent.inbox.enqueue(message)
      } else {
        throw new Error(`session ${sessionId} cannot accept messages`)
      }
      return agent
    }
    const agent = typeof rt.withSessionLease === 'function'
      ? await rt.withSessionLease(sessionId, run)
      : await run()
    try {
      await flushSession(agent)
    } catch (error) {
      rt.warn?.(`ds-bot: Board comment notice flush failed for ${sessionId}: ${error?.message ?? error}`)
    }
  }

  async function notifyTaskComment(comment = {}) {
    const text = typeof comment?.text === 'string' ? comment.text : ''
    const commentId = cleanText(comment?.messageId)
    const rootTaskId = cleanText(comment?.rootTaskId)
    const taskId = cleanText(comment?.taskId) || rootTaskId
    const noticeText = formatBoardCommentNotice(comment)
    const recipients = resolveRecipients(text)
    if (recipients.length === 0) {
      return { ok: true, notified: [], skipped: [{ reason: 'no-recipient' }], errors: [] }
    }
    const notifiedTargets = []
    const skipped = []
    const errors = []
    for (const { id: botId, bot } of recipients) {
      const baseKey = commentId || `${rootTaskId}:${taskId}`
      const key = `${baseKey}:${botId}`
      const idempotencyKey = `board-comment:${key}`
      if (notified.has(key) || pending.has(key)) {
        skipped.push({ botId, reason: 'duplicate' })
        continue
      }
      const sessionId = targetSessionOf(bot, botId)
      if (typeof sessionId !== 'string' || sessionId === '') {
        skipped.push({ botId, reason: 'no-session' })
        continue
      }
      pending.add(key)
      try {
        const message = createUserMessage({
          content: [{ type: 'text', text: noticeText }],
          source: { kind: 'user' },
        })
        await deliver(sessionId, message, idempotencyKey)
        rememberNotified(key)
        notifiedTargets.push({ botId, name: bot.name ?? '', sessionId })
      } catch (error) {
        const reason = String(error?.message ?? error ?? 'wake failed')
        errors.push({ botId, name: bot.name ?? '', sessionId, error: reason })
        rt.warn?.(`ds-bot: Board comment notice failed for ${bot.name ?? botId}: ${reason}`)
      } finally {
        pending.delete(key)
      }
    }
    return { ok: errors.length === 0, notified: notifiedTargets, skipped, errors }
  }

  if (typeof ctx?.provide === 'function') {
    ctx.provide('dsBotBoardNotify', Object.freeze({ notifyTaskComment }))
  }
}
