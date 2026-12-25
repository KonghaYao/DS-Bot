// Lazy "New team" dialog. Loaded on first click from the sidebar entry so the
// template catalog, graph view and dialog styles stay out of the eager bundle.
import { createElement as h, useEffect, useRef, useState } from 'react'
import { hostText, t } from './i18n.js'
import { TEAM_TEMPLATES, teamNameOf, teamTemplatePrompt, workflowText } from '../shared/team-templates.js'
import { installStyles } from './style-install.js'
import { Dialog } from './ui/dialog.js'
import { TeamTemplateGraph } from './team-template-graph.js'

export const TEAM_TEMPLATE_DIALOG_CSS = `
.bt-team-tpl-dialog{max-height:min(780px,calc(100% - 16px))}
.bt-team-tpl-body{flex:1 1 auto;min-height:0;min-width:0;overflow:hidden;padding:12px 16px 14px;display:flex;flex-direction:column;gap:8px;box-sizing:border-box}
.bt-team-tpl-reason,.bt-team-tpl-busy{padding:7px 10px;border-radius:8px;background:var(--bt-hover);font-size:12px;line-height:17px;color:var(--bt-ink-2)}
.bt-team-tpl-error{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:7px 10px;border-radius:8px;background:var(--bt-danger-soft);font-size:12px;line-height:17px;color:var(--bt-danger)}
.bt-team-tpl-split{display:flex;gap:12px;flex:1 1 auto;min-height:0}
.bt-team-tpl-list{display:flex;flex-direction:column;gap:4px;width:200px;flex:none;min-height:0;overflow-y:auto;padding-right:2px;scrollbar-width:thin}
.bt-team-tpl-item{display:flex;align-items:center;gap:6px;width:100%;min-width:0;min-height:34px;padding:6px 8px;border:0;border-radius:8px;background:transparent;color:var(--bt-ink);font:inherit;font-size:12px;line-height:17px;font-weight:500;text-align:left;cursor:pointer;box-sizing:border-box}
.bt-team-tpl-item:hover:not(:disabled){background:var(--bt-hover)}
.bt-team-tpl-item[aria-current=true]{background:var(--bt-active)}
.bt-team-tpl-item:focus-visible{outline:2px solid var(--bt-accent);outline-offset:-2px}
.bt-team-tpl-item:disabled{opacity:.55;cursor:default}
.bt-team-tpl-item-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-team-tpl-preview{display:flex;flex-direction:column;flex:1 1 auto;min-width:0;min-height:0;border-radius:12px;background:var(--bt-card);box-shadow:inset 0 0 0 1px var(--bt-line);overflow:hidden}
.bt-team-tpl-preview-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px;scrollbar-width:thin}
.bt-team-tpl-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.bt-team-tpl-name{font-size:14px;line-height:20px;font-weight:600}
.bt-team-tpl-badge{padding:1px 6px;border-radius:999px;background:var(--bt-accent-soft);color:var(--bt-accent);font-size:11px;line-height:16px;font-weight:500}
.bt-team-tpl-tagline{font-size:12px;line-height:17px;color:var(--bt-ink);font-weight:500}
.bt-team-tpl-desc,.bt-team-tpl-collab,.bt-team-tpl-deliverable{font-size:11.5px;line-height:16px;color:var(--bt-ink-2)}
.bt-team-tpl-flow{font-size:11px;line-height:16px;color:var(--bt-ink-3);overflow-wrap:anywhere}
.bt-team-tpl-roles{display:flex;flex-wrap:wrap;gap:4px}
.bt-team-tpl-role{padding:1px 6px;border-radius:6px;background:var(--bt-hover);color:var(--bt-ink-2);font-size:11px;line-height:16px}
.bt-team-tpl-actions{flex:none;display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:8px 12px;border-top:.5px solid var(--bt-line);background:var(--bt-card)}
.bt-team-tpl-apply{height:30px;padding:0 14px;border:0;border-radius:999px;background:var(--bt-accent);color:var(--bt-accent-ink);font:inherit;font-size:12px;font-weight:500;cursor:pointer}
.bt-team-tpl-apply:hover:not(:disabled){opacity:.9}
.bt-team-tpl-apply:active:not(:disabled){transform:scale(.98)}
.bt-team-tpl-apply:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-team-tpl-apply:disabled{opacity:.55;cursor:default}
.bt-team-tpl-graph{display:flex;flex-direction:column;gap:6px;min-width:0}
.bt-team-tpl-graph-roles,.bt-team-tpl-graph-legend{display:flex;flex-wrap:wrap;gap:4px;min-width:0}
.bt-team-tpl-graph-role{padding:1px 6px;border-radius:999px;background:var(--bt-accent-soft);color:var(--bt-accent);font-size:11px;line-height:16px;font-weight:500;white-space:nowrap}
.bt-team-tpl-graph-legend-item{padding:1px 6px;border-radius:4px;background:var(--bt-hover);color:var(--bt-ink-2);font-size:10px;line-height:15px;white-space:nowrap}
.bt-team-tpl-graph-legend-item[data-kind=role]{background:var(--bt-accent-soft);color:var(--bt-accent)}
.bt-team-tpl-graph-legend-item[data-kind=task]{background:var(--bt-card);color:var(--bt-ink);box-shadow:inset 0 0 0 .5px var(--bt-line-2)}
.bt-team-tpl-graph-legend-item[data-kind=feedback]{background:var(--bt-danger-soft);color:var(--bt-danger)}
.bt-team-tpl-graph-legend-item[data-kind=delivery]{background:color-mix(in srgb,var(--bt-green) 16%,transparent);color:var(--bt-green)}
.bt-team-tpl-graph-scroll{max-width:100%;overflow:auto;border-radius:8px;background:var(--bt-main);box-shadow:inset 0 0 0 1px var(--bt-line);padding:4px;box-sizing:border-box;scrollbar-width:thin}
.bt-team-tpl-graph-canvas{position:relative;margin:0 auto}
.bt-team-tpl-graph-edges{position:absolute;inset:0;overflow:visible;pointer-events:none}
.bt-team-tpl-graph-edge{fill:none;stroke:var(--bt-line-2);stroke-width:1.4}
.bt-team-tpl-graph-edge[data-tone=feedback]{stroke:var(--bt-danger)}
.bt-team-tpl-graph-edge-loop{stroke-dasharray:4 3}
.bt-team-tpl-graph-arrow{fill:var(--bt-line-2)}
.bt-team-tpl-graph-arrow-loop{fill:var(--bt-danger)}
.bt-team-tpl-graph-node{position:absolute;display:flex;flex-direction:column;justify-content:center;gap:1px;padding:4px 6px;box-sizing:border-box;border-radius:8px;overflow:hidden;font-size:11px;line-height:14px;text-align:center}
.bt-team-tpl-graph-node[data-kind=role]{background:var(--bt-accent-soft);color:var(--bt-accent);box-shadow:inset 0 0 0 .5px var(--bt-accent)}
.bt-team-tpl-graph-node[data-kind=task]{background:var(--bt-card);color:var(--bt-ink);box-shadow:inset 0 0 0 .5px var(--bt-line-2)}
.bt-team-tpl-graph-node[data-kind=feedback]{background:var(--bt-danger-soft);color:var(--bt-danger);box-shadow:inset 0 0 0 .5px var(--bt-danger)}
.bt-team-tpl-graph-node[data-kind=delivery]{background:color-mix(in srgb,var(--bt-green) 16%,transparent);color:var(--bt-green);box-shadow:inset 0 0 0 .5px var(--bt-green)}
.bt-team-tpl-graph-node-title,.bt-team-tpl-graph-node-sub{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-team-tpl-graph-node-title{font-weight:500}
.bt-team-tpl-graph-node-sub{font-size:10px;line-height:12px;opacity:.82}
@media (max-width:600px){.bt-team-tpl-split{flex-direction:column}.bt-team-tpl-list{width:auto;flex:none;max-height:none;flex-direction:row;overflow-x:auto;overflow-y:hidden;padding-right:0}.bt-team-tpl-item{width:auto;flex:none}.bt-team-tpl-preview{flex:1 1 auto}.bt-team-tpl-body{padding:10px 12px 12px}.bt-team-tpl-preview-scroll{padding:10px 12px}}
`

export function NewTeamDialog({ roster, actions, onClose }) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(null)
  const [selectedId, setSelectedId] = useState(TEAM_TEMPLATES[0]?.id ?? '')
  const busyRef = useRef(false)
  const mainBotId = roster?.mainBotId ?? roster?.mainBotIds?.[0] ?? null
  const mainBot = mainBotId
    ? (roster?.byId?.[mainBotId] ?? roster?.bots?.find(bot => bot.id === mainBotId) ?? null)
    : null
  const readOnly = Boolean(roster?.readOnly)
  const reason = readOnly
    ? (typeof roster.readOnly === 'string' && roster.readOnly.trim() !== '' ? hostText(roster.readOnly) : t('Read-only'))
    : !mainBot ? t('No Main Bot yet. Set one in Bots first.') : ''
  const selected = TEAM_TEMPLATES.find(template => template.id === selectedId) ?? TEAM_TEMPLATES[0]
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const style = installStyles(TEAM_TEMPLATE_DIALOG_CSS, 'team-template-dialog')
    return () => style?.remove?.()
  }, [])
  const select = (template) => {
    if (busyRef.current || !template) return
    setSelectedId(template.id)
    setFailure(null)
  }
  const apply = () => {
    if (busyRef.current || reason || !selected) return
    busyRef.current = true
    setBusy(true)
    setFailure(null)
    const prompt = teamTemplatePrompt(selected, { mainBotName: mainBot?.name })
    void Promise.resolve()
      .then(() => actions.send(mainBotId, prompt))
      .then(() => {
        actions.openSession?.(mainBotId)
        onClose?.()
      }, (error) => {
        busyRef.current = false
        setBusy(false)
        setFailure({ message: hostText(error?.message ?? String(error)) })
      })
  }
  return h(Dialog, {
    variant: 'modal',
    portal: true,
    focusTrap: true,
    size: 'xl',
    busy,
    label: t('New team'),
    title: t('New team'),
    onClose: busy ? undefined : onClose,
    className: 'bt-team-tpl-dialog',
  },
  h('div', { className: 'bt-team-tpl-body' },
    reason ? h('div', { className: 'bt-team-tpl-reason', role: 'status' }, reason) : null,
    busy ? h('div', { className: 'bt-team-tpl-busy', role: 'status' }, t('Sending…')) : null,
    failure
      ? h('div', { className: 'bt-team-tpl-error', role: 'alert' },
        h('span', null, failure.message),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: apply }, t('Try again')))
      : null,
    h('div', { className: 'bt-team-tpl-split' },
      h('div', { className: 'bt-team-tpl-list', role: 'listbox', 'aria-label': t('Templates') },
        TEAM_TEMPLATES.map(template => h('button', {
          key: template.id,
          type: 'button',
          className: 'bt-team-tpl-item',
          'data-template': template.id,
          'aria-current': template.id === selected?.id ? 'true' : undefined,
          'aria-pressed': template.id === selected?.id,
          disabled: busy,
          'aria-busy': busy || undefined,
          onClick: () => select(template),
        },
        h('span', { className: 'bt-team-tpl-item-name' }, teamNameOf(template)),
        template.badge ? h('span', { className: 'bt-team-tpl-badge' }, t('Basic')) : null))),
      h('div', { className: 'bt-team-tpl-preview', role: 'region', 'aria-label': selected ? teamNameOf(selected) : '' },
        h('div', { className: 'bt-team-tpl-preview-scroll' },
          h('div', { className: 'bt-team-tpl-head' },
            h('span', { className: 'bt-team-tpl-name' }, selected ? teamNameOf(selected) : ''),
            selected?.badge ? h('span', { className: 'bt-team-tpl-badge' }, t('Basic')) : null),
          h('span', { className: 'bt-team-tpl-tagline' }, selected?.tagline),
          h('span', { className: 'bt-team-tpl-desc' }, selected?.description),
          h('span', { className: 'bt-team-tpl-desc bt-team-tpl-ask' }, t('Chief will first ask whether you need to adjust the template, then create the team after you confirm.')),
          h(TeamTemplateGraph, { template: selected }),
          selected?.collaboration
            ? h('span', { className: 'bt-team-tpl-collab' }, t('Collaboration: {text}', { text: selected.collaboration }))
            : null,
          selected?.deliverable
            ? h('span', { className: 'bt-team-tpl-deliverable' }, t('Deliverables: {text}', { text: selected.deliverable }))
            : null,
          selected?.workflow?.summary
            ? h('span', { className: 'bt-team-tpl-flow', title: workflowText(selected) }, t('Workflow: {text}', { text: selected.workflow.summary }))
            : null,
          h('div', { className: 'bt-team-tpl-roles', 'aria-label': t('Roles') },
            (selected?.roles ?? []).map(entry => h('span', {
              key: entry.name,
              className: 'bt-team-tpl-role',
              title: entry.role,
              'data-multiple': entry.multiple || undefined,
            }, entry.name)))),
        h('div', { className: 'bt-team-tpl-actions' },
          h('button', {
            type: 'button',
            className: 'bt-team-tpl-apply',
            disabled: Boolean(reason) || busy,
            'aria-busy': busy || undefined,
            onClick: apply,
          }, busy ? t('Sending…') : t('Apply')))))))
}
