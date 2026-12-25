// Shared live status for claimed Board tasks and their active subagents. It maps
// the Bot work/activity stores onto the shimmering phrase shown by the Task chain
// rows and the Task timeline live area; layout and colors live in the surface CSS.
import { createElement as h } from 'react'
import { Elapsed, Shimmer, workPhrase } from './cells.js'
import { t } from './i18n.js'
import { assigneeBotOf } from './board-assignee.js'

export const EMPTY_LIVE_ACTIVITY = {}
export const EMPTY_LIVE_BOTS = {}

const EMPTY_WORK = { bots: EMPTY_LIVE_BOTS }

export const useNoActivity = select => select(EMPTY_LIVE_ACTIVITY)
export const useNoWork = select => select(EMPTY_WORK)

export const isClaimedState = state => String(state ?? '').trim().toLowerCase() === 'claimed'

export function liveDoingOf(entry) {
  if (!entry || typeof entry !== 'object') return null
  const { tool, said, note, target, switching, folder } = entry
  const hasTool = typeof tool === 'string' && tool !== ''
  const hasSaid = typeof said === 'string' && said.trim() !== ''
  const hasNote = typeof note === 'string' && note.trim() !== ''
  const hasTarget = typeof target === 'string' && target !== ''
  if (!(hasTool || hasSaid || hasNote || hasTarget || switching === true || folder === true)) return null
  return entry
}

export function liveStatusOf(entry, activity, fallbackSince) {
  const doing = liveDoingOf(entry)
  const sinceValue = Number.isFinite(entry?.since) && entry.since > 0
    ? entry.since
    : (Number.isFinite(fallbackSince) && fallbackSince > 0 ? fallbackSince : undefined)
  const alert = activity === 'alert'
  const waiting = activity === 'waiting'
  const status = alert ? 'alert' : waiting ? 'waiting' : 'working'
  const label = alert ? t('Needs your decision') : waiting ? t('Waiting') : ''
  const phrase = doing ? workPhrase(doing) : ''
  const text = label && phrase ? `${label} · ${phrase}` : (label || phrase || t('Working'))
  return { status, phrase: text, doing, since: sinceValue, activity: typeof activity === 'string' ? activity : '' }
}

export function liveStatusForAssignee({ assignee = '', roster = null, workBots = null, activityMap = null, fallbackSince } = {}) {
  const raw = String(assignee ?? '').trim()
  const bot = raw !== '' ? assigneeBotOf(raw, roster) : null
  const botId = bot?.id !== undefined && bot?.id !== null && bot?.id !== '' ? bot.id : null
  const entry = botId !== null ? workBots?.[botId] : undefined
  const activity = botId !== null ? activityMap?.[botId] : undefined
  const status = liveStatusOf(entry, activity, fallbackSince)
  return {
    bot,
    botId,
    agentName: bot?.name ?? (raw !== '' ? raw : t('Unassigned')),
    ...status,
  }
}

export function liveIndicatorNode(status) {
  return h('span', {
    className: 'bt-live-spin',
    'data-live-state': status.status,
    'aria-hidden': true,
  })
}

export function livePhraseNode(status) {
  return status.status === 'alert' ? status.phrase : h(Shimmer, null, status.phrase)
}

export function liveElapsedNode(status, className) {
  return status.since !== undefined ? h(Elapsed, { at: status.since, className }) : null
}
