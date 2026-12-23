// The Quest Mode switch shown in a Bot chat's header on the desktop app. It shares
// `quest-mode.js` with the Quest view so the button and the view flip together.
import { createElement as h } from 'react'
import { t } from '../../../ds-bot/src/client/i18n.js'
import { refreshQuestMode, setQuestMode, useQuestMode } from './quest-mode.js'

function QuestMark({ size = 13 }) {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    'aria-hidden': 'true',
    focusable: 'false',
  },
  h('path', {
    d: 'M8 1.35 14.65 8 8 14.65 1.35 8Z',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.35',
    strokeLinejoin: 'round',
  }),
  h('path', { d: 'M8 4.55 11.45 8 8 11.45 4.55 8Z', fill: 'currentColor' }))
}

export function QuestModeButton({ sessionId, useSessionStatus, actions }) {
  const mode = useQuestMode(sessionId, true)
  const statusHook = typeof useSessionStatus === 'function' ? useSessionStatus : select => select(new Map())
  const running = statusHook(map => map?.get?.(sessionId)?.running === true) === true
  const loading = mode.status === 'loading'
  const failed = mode.status === 'error' || (mode.status === 'ready' && mode.error !== null)
  const on = mode.status === 'ready' && mode.on
  const disabled = loading || mode.busy || running
  const title = failed
    ? t('Quest mode is unavailable: {error}', { error: String(mode.error ?? '') })
    : mode.busy
      ? t('Updating Quest mode…')
      : running
        ? t('Finish the current turn before changing Quest mode.')
        : on
          ? t('Quest mode is on for this session. Click to leave it.')
          : t('Turn on Quest mode for this session.')
  const onClick = () => {
    if (disabled) return
    if (mode.status === 'error') {
      void refreshQuestMode(sessionId).catch(() => undefined)
      return
    }
    if (mode.status !== 'ready') return
    void setQuestMode(sessionId, !mode.on).catch((error) => {
      actions?.notice?.(String(error?.message ?? error))
    })
  }
  return h('button', {
    type: 'button',
    className: 'bt-quest-toggle',
    'data-quest-toggle': '',
    'data-on': on ? 'true' : 'false',
    'data-error': failed ? 'true' : undefined,
    'aria-pressed': on,
    'aria-busy': loading || mode.busy ? 'true' : undefined,
    'aria-label': t('Quest mode'),
    title,
    disabled,
    onClick,
  },
  h(QuestMark, { size: 13 }),
  h('span', { className: 'bt-quest-toggle-label' }, t('Quest mode')))
}
