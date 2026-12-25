// Lazy "New team" dialog. Loaded on first click from the sidebar entry so the
// template catalog and dialog copy stay out of the eager startup bundle.
import { createElement as h, useRef, useState } from 'react'
import { hostText, t } from './i18n.js'
import { TEAM_TEMPLATES, teamTemplatePrompt, workflowText } from '../shared/team-templates.js'
import { Dialog } from './ui/dialog.js'

export function NewTeamDialog({ roster, actions, onClose }) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)
  const busyRef = useRef(false)
  const mainBotId = roster?.mainBotId ?? roster?.mainBotIds?.[0] ?? null
  const mainBot = mainBotId
    ? (roster?.byId?.[mainBotId] ?? roster?.bots?.find(bot => bot.id === mainBotId) ?? null)
    : null
  const readOnly = Boolean(roster?.readOnly)
  const reason = readOnly
    ? (typeof roster.readOnly === 'string' && roster.readOnly.trim() !== '' ? hostText(roster.readOnly) : t('Read-only'))
    : !mainBot ? t('No Main Bot yet. Set one in Bots first.') : ''
  const choose = (template) => {
    if (busyRef.current || reason) return
    busyRef.current = true
    setBusy(true)
    setFailure(null)
    const prompt = teamTemplatePrompt(template, { mainBotName: mainBot?.name })
    void Promise.resolve()
      .then(() => actions.send(mainBotId, prompt))
      .then(() => {
        actions.openSession?.(mainBotId)
        onClose?.()
      }, (error) => {
        busyRef.current = false
        setBusy(false)
        setFailure({ template, message: hostText(error?.message ?? String(error)) })
      })
  }
  return h(Dialog, {
    variant: 'modal',
    portal: true,
    focusTrap: true,
    size: 'lg',
    busy,
    label: t('New team'),
    title: t('New team'),
    onClose: busy ? undefined : onClose,
    className: 'bt-team-tpl-dialog',
  },
  h('div', { className: 'bt-team-tpl-body' },
    h('p', { className: 'bt-team-tpl-intro' },
      t('Pick a template. Chief will review the existing team, reuse matching Bots, and create only the missing roles.')),
    reason ? h('div', { className: 'bt-team-tpl-reason', role: 'status' }, reason) : null,
    busy ? h('div', { className: 'bt-team-tpl-busy', role: 'status' }, t('Sending…')) : null,
    failure
      ? h('div', { className: 'bt-team-tpl-error', role: 'alert' },
        h('span', null, failure.message),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => choose(failure.template) }, t('Try again')))
      : null,
    h('div', { className: 'bt-team-tpl-list' },
      TEAM_TEMPLATES.map(template => h('button', {
        key: template.id,
        type: 'button',
        className: 'bt-team-tpl-card',
        disabled: Boolean(reason) || busy,
        'aria-busy': busy || undefined,
        onClick: () => choose(template),
      },
      h('span', { className: 'bt-team-tpl-head' },
        h('span', { className: 'bt-team-tpl-name' }, template.nameZh ? `${template.name} · ${template.nameZh}` : template.name),
        template.badge ? h('span', { className: 'bt-team-tpl-badge' }, t('Basic')) : null),
      h('span', { className: 'bt-team-tpl-tagline' }, template.tagline),
      h('span', { className: 'bt-team-tpl-desc' }, template.description),
      template.collaboration
        ? h('span', { className: 'bt-team-tpl-collab' }, t('Collaboration: {text}', { text: template.collaboration }))
        : null,
      template.workflow?.summary
        ? h('span', { className: 'bt-team-tpl-flow', title: workflowText(template) }, t('Workflow: {text}', { text: template.workflow.summary }))
        : null,
      h('span', { className: 'bt-team-tpl-roles' },
        template.roles.map(entry => h('span', { key: entry.name, className: 'bt-team-tpl-role', title: entry.role, 'data-multiple': entry.multiple || undefined }, entry.name))),
      )),
    ),
  ))
}
