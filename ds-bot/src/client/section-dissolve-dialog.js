// Lazy confirm dialog for dissolving a section and deleting its members.
// Kept out of the eager bundle: the menu only imports this module on click.
import { Fragment, createElement as h, useEffect, useRef, useState } from 'react'
import { Dialog } from './ui/dialog.js'
import { installStyles } from './style-install.js'
import { hostText, t } from './i18n.js'
import { isMainOf } from './sources.js'

export const SECTION_DISSOLVE_CSS = `
.bt-sdissolve-body{display:flex;flex-direction:column;gap:10px;padding:0 16px 14px;font-size:13px;line-height:19px;color:var(--bt-ink)}
.bt-sdissolve-lead{margin:0;font-size:14px;line-height:20px;font-weight:500}
.bt-sdissolve-list{display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:17px;color:var(--bt-ink-2);overflow-wrap:anywhere}
.bt-sdissolve-warning{margin:0;padding:8px 10px;border-radius:8px;background:var(--bt-danger-soft);color:var(--bt-danger);font-size:12px;line-height:17px}
.bt-sdissolve-main{margin:0;font-size:12px;line-height:17px;color:var(--bt-ink-2)}
.bt-sdissolve-progress,.bt-sdissolve-readonly{margin:0;font-size:12px;line-height:17px;color:var(--bt-ink-2)}
.bt-sdissolve-errors{margin:0;padding:8px 10px;border-radius:8px;background:var(--bt-danger-soft);color:var(--bt-danger);font-size:12px;line-height:17px}
.bt-sdissolve-errors ul{margin:4px 0 0;padding-left:18px}
.bt-sdissolve-go{height:30px;padding:0 14px;border:0;border-radius:999px;background:var(--bt-danger);color:var(--bt-accent-ink);font:inherit;font-size:13px;font-weight:500;cursor:pointer}
.bt-sdissolve-go:hover:not(:disabled){opacity:.9}
.bt-sdissolve-go:active:not(:disabled){transform:scale(.98)}
.bt-sdissolve-go:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-sdissolve-go:disabled{opacity:.55;cursor:default}
`

const entryName = item => item?.name ?? item?.id ?? ''
const mainBotOf = (roster, bot) => bot.id === roster?.mainBotId || isMainOf(roster ?? {}, bot.id)

/** All members of a section, including hidden entries; main Bots are kept separately. */
export function sectionMembers(roster, sectionId) {
  const bots = (roster?.bots ?? []).filter(bot => bot.sectionId === sectionId)
  return {
    bots: bots.filter(bot => !mainBotOf(roster, bot)),
    mainBots: bots.filter(bot => mainBotOf(roster, bot)),
    rooms: (roster?.rooms ?? []).filter(room => room.sectionId === sectionId),
    agents: (roster?.agents ?? []).filter(agent => agent.sectionId === sectionId),
  }
}

export function SectionDissolveDialog({ sectionId, sectionName, roster, actions, onClose, leaving = false }) {
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [errors, setErrors] = useState([])
  const busyRef = useRef(false)
  const doneRef = useRef(new Set())
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const style = installStyles(SECTION_DISSOLVE_CSS, 'section-dissolve-dialog')
    return () => style?.remove?.()
  }, [])
  const section = (roster?.sections ?? []).find(sec => sec.id === sectionId)
  const name = section?.name ?? sectionName ?? sectionId
  const readOnly = Boolean(roster?.readOnly)
  const readOnlyText = typeof roster?.readOnly === 'string' && roster.readOnly.trim() !== '' ? hostText(roster.readOnly) : t('Read-only')
  const members = sectionMembers(roster, sectionId)
  const namesOf = list => list.length > 0 ? list.map(entryName).join(', ') : t('None')
  const close = () => { if (!busyRef.current) onClose?.() }
  const run = () => {
    if (busyRef.current || readOnly) return
    const current = sectionMembers(roster, sectionId)
    const steps = [
      ...current.bots.map(bot => ({ key: `bot:${bot.id}`, name: entryName(bot), run: () => actions.deleteBot(bot.id) })),
      ...current.rooms.map(room => ({ key: `room:${room.id}`, name: entryName(room), run: () => actions.deleteRoom(room.id) })),
      ...current.agents.map(agent => ({ key: `agent:${agent.id}`, name: entryName(agent), run: () => actions.removeAgent(agent.id) })),
    ].filter(step => !doneRef.current.has(step.key))
    busyRef.current = true
    setBusy(true)
    setErrors([])
    setProgress({ done: 0, total: steps.length })
    void (async () => {
      const failures = []
      let done = 0
      for (const step of steps) {
        try {
          await Promise.resolve(step.run())
          doneRef.current.add(step.key)
        } catch (error) {
          failures.push({ name: step.name, message: hostText(error?.message ?? String(error)) })
        }
        done += 1
        if (mountedRef.current) setProgress({ done, total: steps.length })
      }
      if (failures.length > 0) {
        busyRef.current = false
        if (mountedRef.current) { setBusy(false); setErrors(failures) }
        return
      }
      try {
        await Promise.resolve(actions.deleteSection(sectionId))
      } catch (error) {
        busyRef.current = false
        if (mountedRef.current) { setBusy(false); setErrors([{ name, message: hostText(error?.message ?? String(error)) }]) }
        return
      }
      busyRef.current = false
      if (mountedRef.current) setBusy(false)
      onClose?.()
    })()
  }
  return h(Dialog, {
    variant: 'modal',
    portal: true,
    focusTrap: true,
    busy,
    leaving,
    className: 'bt-sdissolve-dialog',
    label: t('Dissolve section and remove members'),
    title: t('Dissolve section and remove members'),
    onClose: busy ? undefined : close,
    dismiss: busy ? 'none' : undefined,
  },
  h('div', { className: 'bt-sdissolve-body' },
    h('p', { className: 'bt-sdissolve-lead' }, t('Dissolve section “{name}” and remove all its members?', { name })),
    h('div', { className: 'bt-sdissolve-list' },
      h('span', { 'data-kind': 'bots' }, t('Bots ({count}): {names}', { count: members.bots.length, names: namesOf(members.bots) })),
      h('span', { 'data-kind': 'rooms' }, t('Group chats ({count}): {names}', { count: members.rooms.length, names: namesOf(members.rooms) })),
      h('span', { 'data-kind': 'agents' }, t('DSH Agents ({count}): {names}', { count: members.agents.length, names: namesOf(members.agents) }))),
    h('p', { className: 'bt-sdissolve-warning' }, t('Non-main Bots will be deleted; their conversations will be archived and this cannot be undone.')),
    members.mainBots.length > 0
      ? h('p', { className: 'bt-sdissolve-main' }, t('The Main Bot cannot be deleted and will be kept and moved out of this section: {names}.', { names: namesOf(members.mainBots) }))
      : null,
    readOnly ? h('div', { className: 'bt-sdissolve-readonly', role: 'status' }, readOnlyText) : null,
    busy ? h('div', { className: 'bt-sdissolve-progress', role: 'status' }, t('Dissolving… {done}/{total}', progress)) : null,
    errors.length > 0
      ? h('div', { className: 'bt-sdissolve-errors', role: 'alert' },
        h('span', null, t('Some removals failed; the section was kept so you can retry:')),
        h('ul', null, errors.map((error, index) => h('li', { key: index }, `${error.name}: ${error.message}`))))
      : null),
  h(Fragment, null,
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', disabled: busy, onClick: close }, t('Cancel')),
    h('button', { type: 'button', className: 'bt-sdissolve-go', disabled: busy || readOnly, 'aria-busy': busy || undefined, onClick: run }, t('Dissolve and remove'))))
}
