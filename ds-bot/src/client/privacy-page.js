// Modified for WeBots from DS Bot under Apache-2.0. See NOTICE.
// Settings → Privacy page. Telemetry is always off; the page reports the
// read-only state, exposes the anonymous ID reset, and inspects any sent payload
// history.
import { createElement as h, useEffect, useRef, useState } from 'react'
import { t } from './i18n.js'

const linkProps = href => ({ className: 'bt-soft bt-soft-sm bt-about-link', href, target: '_blank', rel: 'noopener noreferrer' })
const offStatus = () => h('span', { className: 'bt-set-hint' }, t('Off'))

export function PrivacyPage({ actions, run, Section, Row, readOnly = false }) {
  const [state, setState] = useState(null)
  const [showLog, setShowLog] = useState(false)
  const [note, setNote] = useState('')
  const noteTimer = useRef(0)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimeout(noteTimer.current)
    }
  }, [])
  const flashNote = (message) => {
    clearTimeout(noteTimer.current)
    setNote(message)
    if (message) {
      noteTimer.current = setTimeout(() => { if (mounted.current) setNote('') }, 2200)
    }
  }
  const load = () => (typeof actions.telemetryStatus === 'function' ? actions.telemetryStatus() : Promise.resolve(null)).then((next) => { setState(next); return next })
  useEffect(() => { void run(load()) }, [])

  const resetId = () => {
    flashNote('')
    return run((typeof actions.telemetryResetId === 'function' ? actions.telemetryResetId() : Promise.resolve(state)).then((next) => { setState(next); flashNote(t('Anonymous ID rotated.')) }))
  }
  const clearLog = () => {
    flashNote('')
    return run((typeof actions.telemetryClearLog === 'function' ? actions.telemetryClearLog() : Promise.resolve(state)).then((next) => { setState(next); flashNote(t('Cleared sent telemetry history.')) }))
  }

  const disabled = state?.envDisabled === true
  const recent = state?.recentSent ?? []
  const logText = recent.length === 0
    ? t('No data has been sent yet.')
    : JSON.stringify(recent, null, 2)

  return [
    disabled
      ? h('div', { key: 'env', className: 'bt-note bt-priv-banner', role: 'status' },
          t('Data sharing is disabled by {env}.', { env: state.envReason }))
      : null,
    h(Section, { key: 'dsbot', title: t('WeBots data') },
      h(Row, {
        label: t('Anonymous usage statistics'),
        hint: t('Daily active count, versions, OS, built-in features, and rough token totals.'),
      }, offStatus()),
      h(Row, {
        label: t('Anonymous error reports'),
        hint: t('Error codes and WeBots source frames only. No messages, file paths, or chats.'),
      }, offStatus()),
      h(Row, {
        label: t('Anonymous ID'),
        hint: state ? `${state.anonId} · ${t('Rotates monthly on {month}', { month: state.anonMonth })}` : t('Loading…'),
      }, h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: readOnly || state === null, onClick: resetId }, t('Reset'))),
      h(Row, {
        label: t('Recently sent data'),
        hint: t('Inspect the exact JSON sent from this computer (last 20 entries).'),
      },
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: state === null, 'aria-expanded': showLog, onClick: () => setShowLog(v => !v) }, showLog ? t('Hide') : t('Show')),
      h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: readOnly || state === null || recent.length === 0, onClick: clearLog }, t('Clear'))),
      showLog ? h('div', { className: 'bt-set-row bt-fb-preview' }, h('pre', { tabIndex: 0, 'aria-label': t('Recently sent data') }, logText)) : null,
      state?.privacyUrl
        ? h(Row, { label: t('Privacy policy') }, h('a', linkProps(state.privacyUrl), t('Open')))
        : null),
    note ? h('div', { key: 'note', className: 'bt-note bt-fb-note', role: 'status' }, note) : null,
    h(Section, { key: 'dsh', title: t('DeepSeek Harness') },
      h(Row, {
        label: t('Upload Session Log to DeepSeek API'),
        hint: t('Sends incremental session logs to DeepSeek when using the official DeepSeek API. Private Bots are always excluded.'),
      }, offStatus()),
      h(Row, {
        label: t('Send feedback sessions to DeepSeek'),
        hint: t('Only used when submitting feedback in Classic Agent mode. Private Bots and secrets are excluded. Restart to apply fully.'),
      }, offStatus())),
  ]
}

export const PRIVACY_CSS = `
.bt-priv-banner{margin:0 4px 12px;color:var(--bt-warn)}
`
