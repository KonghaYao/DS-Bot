// Board task linkage for delegated work in a Bot chat. The Board plugin exposes a
// narrow dsBotBoard service over its store; this module turns a successful private
// delegate_work into a claimed Board task and follows that work's settlement.
// Group and room delegations are not linked here.

const TITLE_MAX = 120

function cleanTitle(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

export function deriveBoardTaskTitle(title, goal) {
  const explicit = cleanTitle(title)
  if (explicit !== '') return explicit
  const first = String(goal ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .find(line => line !== '') ?? ''
  return first.slice(0, TITLE_MAX).trim()
}

function boardServiceOf(ctx, injected) {
  for (const name of ['dsBotBoard', 'dsBoard']) {
    try {
      const service = typeof ctx?.get === 'function' ? ctx.get(name) : undefined
      if (service !== undefined && service !== null) return service
    } catch {
      // A context without this service simply has no Board linkage.
    }
  }
  return injected
}

export function install(rt) {
  const { ctx } = rt
  let injected
  const attach = (sub) => {
    const own = sub?.dsBotBoard ?? sub?.dsBoard
    if (own === undefined || own === null) return
    injected = own
    sub.effect?.(() => () => {
      if (injected === own) injected = undefined
    }, 'ds-bot: board task service')
  }
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['dsBotBoard'], attach)
  } else if (boardServiceOf(ctx) !== undefined) {
    attach({ dsBotBoard: boardServiceOf(ctx), effect: (execute, label) => ctx.effect(execute, label) })
  }

  const boardService = () => boardServiceOf(ctx, injected)

  async function createWorkBoardTask({
    sessionId,
    cwd,
    senderName,
    targetName,
    goal,
    text,
    title,
    workRef,
    boardTaskId,
    follows,
  } = {}) {
    const ref = typeof workRef === 'string' ? workRef.trim() : ''
    if (ref === '') return undefined
    const board = boardService()
    if (board === undefined || board === null) return undefined
    const labels = {
      source: 'delegate_work',
      work: ref,
      bot: targetName,
      from: senderName,
      ...(typeof follows === 'string' && follows !== '' ? { followup: follows } : {}),
    }
    const input = { from: senderName, assignee: targetName, workRef: ref, labels }
    try {
      if (typeof boardTaskId === 'string' && boardTaskId.trim() !== '') {
        if (typeof board.bindDelegatedTask !== 'function') return undefined
        return await board.bindDelegatedTask({ ...input, taskId: boardTaskId.trim() })
      }
      if (typeof board.createDelegatedTask !== 'function') return undefined
      return await board.createDelegatedTask({
        ...input,
        sessionId,
        cwd,
        text: String(goal ?? text ?? ''),
        title: deriveBoardTaskTitle(title, goal ?? text),
      })
    } catch (error) {
      rt.warn?.('ds-bot: Board task for work %s failed: %s', ref, error?.message ?? error)
      return undefined
    }
  }

  async function syncWorkBoardTask(payload) {
    const { work, outcome, summary, error } = payload ?? {}
    if (!work || typeof work !== 'object' || work.roomId) return null
    const workRef = typeof work.workRef === 'string' ? work.workRef.trim() : ''
    if (workRef === '') return null
    const board = boardService()
    if (!board || typeof board.settleDelegatedTask !== 'function') return null
    const state = outcome ?? work.status
    const mapped = state === 'done' ? 'done' : state === 'failed' ? 'failed' : 'stopped'
    const result = mapped === 'done'
      ? (typeof summary === 'string' && summary !== ''
          ? summary
          : (typeof work.resultSummary === 'string' ? work.resultSummary : ''))
      : undefined
    const errorMessage = (typeof error?.message === 'string' && error.message)
      || (typeof work.error?.message === 'string' && work.error.message)
      || ''
    const reason = mapped === 'failed'
      ? (errorMessage || (typeof summary === 'string' && summary) || work.resultSummary || 'Work failed.')
      : mapped === 'stopped'
        ? ((typeof summary === 'string' && summary) || errorMessage || work.resultSummary || 'Work stopped.')
        : undefined
    try {
      return await board.settleDelegatedTask({ workRef, outcome: mapped, result, reason })
    } catch (failure) {
      rt.warn?.('ds-bot: syncing Board task for work %s failed: %s', workRef, failure?.message ?? failure)
      return null
    }
  }

  Object.assign(rt, { createWorkBoardTask, syncWorkBoardTask })
  const offWorkSettled = rt.onWorkSettled?.((payload) => {
    void syncWorkBoardTask(payload)
  })
  rt.ctx?.effect?.(() => () => {
    offWorkSettled?.()
  }, 'ds-bot: Board work task sync')
}
