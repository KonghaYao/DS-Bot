import { createElement as h, useEffect, useRef, useState } from 'react'
import { BotMark } from './mark.js'
import { CharacterGrid } from './bot-settings.js'
import { AvatarLibraryPanel, avatarImage } from './avatar-library.js'
import { DEFAULT_SHAPES, DEFAULT_COLORS } from './characters.js'
import { ChevronLeftIcon, CloseIcon } from './icons.js'
import { useCloseLayer, useEscape } from './overlay-hooks.js'
import { Dialog } from './ui/dialog.js'
import { createPayload, freshBotName, startModel } from './bot-draft.js'
import { AgentPresetMenu, useAgentPresets } from './agent-preset-menu.js'
import { defaultPreset, presetState } from './agent-preset.js'
import { ModelMenu, useAgentModels } from './model-menu.js'
import { CliList, ReadingModels, RunModeSwitch, useLocalAgents } from './agent-cards.js'
import { agentAvatar, modelsFor, routeOf } from './agent-routes.js'
import { hostText, t } from './i18n.js'
import { nameProblem } from '../shared/mentions.js'

const HERDR_LIST_POLL_MS = 5000

const pick = list => list[Math.floor(Math.random() * list.length)]
const randomLook = (avoid = {}) => {
  const shapes = DEFAULT_SHAPES.filter(shape => shape !== avoid.shape)
  const colors = DEFAULT_COLORS.filter(color => color !== avoid.color)
  return { shape: pick(shapes), color: pick(colors) }
}

// The Name input takes 40 characters; leave room for the " 2"…" 999" freshBotName adds
// when the name is taken.
const HERDR_NAME_MAX = 40
const HERDR_NAME_BASE_MAX = HERDR_NAME_MAX - 4
const HERDR_NAME_SEP = ' · '

const cleanNamePart = value => String(value ?? '').replace(/[@`\r\n]/g, '').replace(/\s+/g, ' ').trim()

/**
 * The name a herdr terminal gives its new Bot: the agent it runs, then the terminal's
 * address, so two terminals of one agent do not start with the same name.
 */
export function herdrBotName(roster, agent) {
  const address = cleanNamePart(agent?.address)
  const segments = cleanNamePart(agent?.name).split(/\s*·\s*/u)
  const agentName = cleanNamePart(segments[segments.length - 1])
  // A name that is only "Herdr · <address>" would repeat the address: herdr stands in.
  const label = agentName === '' || agentName === address ? 'herdr' : agentName
  // The address is the unique handle, so a long agent name is what gets cut.
  const room = address === '' ? HERDR_NAME_BASE_MAX : HERDR_NAME_BASE_MAX - HERDR_NAME_SEP.length - address.length
  const shortLabel = label.slice(0, Math.max(1, room))
  const base = (address === '' ? shortLabel : `${shortLabel}${HERDR_NAME_SEP}${address}`).slice(0, HERDR_NAME_BASE_MAX)
  // A lone mention word ("everyone") is refused as a Bot name even when an agent is called that.
  const safe = nameProblem(base) === undefined
    ? base
    : (address === '' ? 'herdr' : `herdr${HERDR_NAME_SEP}${address}`).slice(0, HERDR_NAME_BASE_MAX)
  return freshBotName(roster, safe)
}

// The new-Bot form: what it runs on, then look, name and model. Nothing exists until Create.
// `inline` drops the pane's header for a form shown inside Settings.
export function CreateBot({ roster, actions, start, brief = '', onBack, canGoBack, onCreated, inline = false }) {
  const [look, setLook] = useState(() => randomLook())
  const [image, setImage] = useState(null)
  const [library, setLibrary] = useState(false)
  const [name, setName] = useState(start?.name ?? '')
  const [mode, setMode] = useState('model')
  const [model, setModel] = useState(() => startModel(roster))
  const [agentModel, setAgentModel] = useState('')
  const [herdrModel, setHerdrModel] = useState('')
  const autoHerdrName = useRef('')
  const [ownLook, setOwnLook] = useState(false)
  const [effort, setEffort] = useState(undefined)
  const [agentEffort, setAgentEffort] = useState(undefined)
  const [pickedPreset, setPickedPreset] = useState(undefined)
  const { presets, dsBotDefault, error: presetError, refresh: refreshPresets } = useAgentPresets(actions)
  const inheritedPreset = presetState(roster.prefs?.defaultBotPreset, presets, dsBotDefault)
  const usableInheritedPreset = !inheritedPreset.pending && !inheritedPreset.missing && inheritedPreset.broken === undefined
  const agentPreset = pickedPreset === undefined ? (usableInheritedPreset ? inheritedPreset.id : null) : pickedPreset
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef(null)
  const dialogRef = useRef(null)
  const portalRef = inline ? undefined : dialogRef
  const localAgents = useLocalAgents(mode === 'local' || mode === 'herdr', mode)
  const [reading, readModels] = useAgentModels(actions)
  const [role, setRole] = useState('')
  const [instructions, setInstructions] = useState('')
  const local = mode === 'local'
  const herdr = mode === 'herdr'
  const chosen = herdr ? herdrModel : local ? agentModel : model
  const chosenEffort = herdr ? undefined : local ? agentEffort : effort
  useEscape(onBack)
  useCloseLayer(onBack)
  const fallbackName = freshBotName(roster, t('New Bot'))
  const finalName = name.trim() || fallbackName
  const clash = roster.bots.some(bot => bot.name.toLowerCase() === finalName.toLowerCase())
  const problem = nameProblem(finalName)
  const blocked = busy || clash || Boolean(problem) || ((local || herdr) && chosen === '')
  const create = async () => {
    if (blocked) return
    setError('')
    setBusy(true)
    try {
      const bot = await actions.createBot(createPayload({ name: finalName, look, image, model: chosen, effort: chosenEffort, brief, role: inline ? role : undefined, instructions: inline ? instructions : undefined, agentPreset: local || herdr ? undefined : pickedPreset, ownLook, sectionId: start?.sectionId }))
      onCreated(bot)
    } catch (failure) {
      setError(failure?.message ?? String(failure))
      setBusy(false)
    }
  }
  const createOnEnter = (event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); void create() } }
  const upload = (file) => {
    if (!file) return
    setError('')
    avatarImage(file).then(setImage, failure => setError(failure?.message ?? String(failure)))
  }
  const pickAgent = (agent) => {
    const next = `${agent.route}/default`
    if (next !== agentModel) {
      setAgentModel(next)
      setAgentEffort(undefined)
    }
    readModels(agent.route)
  }
  // Each column owns its pick: leaving one drops its selection, so a CLI route can never be
  // submitted from the herdr column (or the reverse).
  const switchMode = (next) => {
    if (next === mode) { if (next === 'herdr') void localAgents.reload(); return }
    if (next !== 'local') { setAgentModel(''); setAgentEffort(undefined) }
    if (next !== 'herdr') setHerdrModel('')
    setMode(next)
  }
  // A terminal serves one model of its own: its route's default ref. Picking one also
  // names the Bot while the name is empty or still the one this form generated.
  const pickHerdrAgent = (agent) => {
    setHerdrModel(`${agent.route}/default`)
    if (name.trim() !== '' && name !== autoHerdrName.current) return
    const next = herdrBotName(roster, agent)
    autoHerdrName.current = next
    setName(next)
  }
  // A terminal started while the form is open appears without closing and reopening it.
  useEffect(() => {
    if (mode !== 'herdr') return undefined
    const timer = setInterval(() => { void localAgents.reload() }, HERDR_LIST_POLL_MS)
    return () => clearInterval(timer)
  }, [mode, localAgents.reload])
  const defaultInfo = defaultPreset(presets, dsBotDefault)
  const createPresetError = Boolean(presetError) || (agentPreset === null && defaultInfo.error)
  const createPresetNote = presetError
    ? t('The preset list could not be loaded.')
    : pickedPreset === undefined && inheritedPreset.pending
      ? t('Loading…')
      : agentPreset
        ? t('The Bot runs on the {name} agent preset.', { name: presetState(agentPreset, presets, dsBotDefault).name })
        : (defaultInfo.fallback || defaultInfo.error)
          ? defaultInfo.description
          : t('The Bot runs on the default agent preset.')
  const worn = local && chosen !== '' && !ownLook ? agentAvatar(routeOf(chosen))?.image : undefined
  const previewLook = image ? { ...look, image } : worn ? { ...look, image: worn } : look
  const card = h('div', { className: 'bt-create-card' },
    h(RunModeSwitch, { mode, setMode: switchMode }),
    h('div', { className: 'bt-create-preview' },
      // The key remounts the mark, so every new pick plays the pop.
      h('span', { key: `${look.shape}:${look.color}:${previewLook.image ? 'photo' : ''}`, className: 'bt-create-pop' },
        h(BotMark, { look: previewLook, bot: { id: 'new-bot' }, size: 88, live: true, gaze: true, pokeable: true })),
      h('span', { className: 'bt-create-name' }, finalName)),
    h('div', { className: 'bt-create-step' }, t('Look')),
    h('div', { className: 'bt-create-looks' },
      h(CharacterGrid, {
        look, hasPhoto: Boolean(image),
        onShape: (shape) => { setImage(null); setOwnLook(true); setLook(current => ({ ...current, shape })) },
        onColor: (color) => { setImage(null); setOwnLook(true); setLook(current => ({ ...current, color })) },
      }),
      h('div', { className: 'bt-actions bt-create-lookbar' },
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => { setImage(null); setOwnLook(true); setLook(current => randomLook(current)) } }, t('Shuffle')),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => fileRef.current?.click() }, image ? t('Replace photo') : t('Upload photo')),
        h('button', { type: 'button', className: 'bt-soft bt-soft-sm', 'aria-expanded': library, onClick: () => setLibrary(value => !value) }, t('Library')),
        image ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => setImage(null) }, t('Remove photo')) : null,
        h('input', { ref: fileRef, type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true, onChange: (event) => { const file = event.target.files?.[0]; event.target.value = ''; upload(file) } }))),
    // The library is a block of its own under the look, not a part of the button row.
    library ? h(AvatarLibraryPanel, { actions, onPick: entry => { setImage(entry.image); setLibrary(false) } }) : null,
    h('label', { className: 'bt-field' },
      h('span', { className: 'bt-field-label' }, t('Name')),
      h('input', {
        className: 'bt-input', autoFocus: !inline, value: name, placeholder: fallbackName, maxLength: 40, 'aria-label': t('Name'),
        onChange: event => setName(event.target.value),
        onKeyDown: createOnEnter,
      }),
      problem ? h('span', { className: 'bt-note bt-danger' }, hostText(problem))
        : clash ? h('span', { className: 'bt-note bt-danger' }, t('A Bot named {name} already exists', { name: finalName })) : null),
    // Only the Settings entry asks what the Bot does; New chat keeps its short form.
    inline ? h('label', { className: 'bt-field' },
      h('span', { className: 'bt-field-label' }, t('Label')),
      h('input', { className: 'bt-input', value: role, placeholder: t('Research, admin…'), maxLength: 24, 'aria-label': t('Label'), onChange: event => setRole(event.target.value), onKeyDown: createOnEnter })) : null,
    inline ? h('label', { className: 'bt-field' },
      h('span', { className: 'bt-field-label' }, t('Instructions')),
      h('textarea', { className: 'bt-input bt-input-area', value: instructions, placeholder: t('What this Bot is responsible for…'), 'aria-label': t('Instructions'), onChange: event => setInstructions(event.target.value) })) : null,
    local ? h('div', { className: 'bt-field' },
      h('span', { className: 'bt-field-label' }, t('Local agent')),
      h(CliList, {
        agents: localAgents.agents, known: localAgents.known, scanning: localAgents.scanning,
        refresh: localAgents.refresh, selected: routeOf(chosen), onPick: pickAgent, actions,
      })) : null,
    herdr ? h('div', { className: 'bt-field' },
      h('span', { className: 'bt-field-label' }, t('Herdr agent')),
      h(CliList, {
        agents: localAgents.herdr, known: localAgents.known, scanning: localAgents.scanning,
        refresh: localAgents.refresh, selected: herdrModel === '' ? '' : routeOf(herdrModel),
        onPick: pickHerdrAgent, emptyLabel: 'No herdr agents found',
      })) : null,
    !herdr && (!local || chosen !== '') ? h('div', { className: 'bt-field' },
      h('span', { className: 'bt-field-label' }, t('Model'), local && reading ? h(ReadingModels) : null),
      h(ModelMenu, { bot: { id: 'new-bot', name: finalName, model: chosen || undefined, effort: chosenEffort }, roster, actions, wide: true, portalRef, onPick: (ref) => { if (local) { if (ref !== agentModel) { setAgentModel(ref); setAgentEffort(undefined) } return } if (ref !== model) { setModel(ref); setEffort(undefined) } }, onPickEffort: picked => (local ? setAgentEffort(picked ?? null) : setEffort(picked ?? null)) }),
      h('span', { className: 'bt-note' }, chosen
        ? t('The Bot runs on this model. You can change it later in its details.')
        : modelsFor(roster.models).length > 0
          ? t('Pick a model here, or the Bot asks for one in its chat.')
          : t('Add a provider and a model in DeepSeek Harness first, or pick one in the Bot\'s chat later.'))) : null,
    !local && !herdr ? h('div', { className: 'bt-field' },
      h('span', { className: 'bt-field-label' }, t('Agent preset')),
      h(AgentPresetMenu, { value: agentPreset, presets, dsBotDefault, error: presetError, onPick: setPickedPreset, onRefresh: refreshPresets, allowReselect: true, wide: true, portalRef }),
      h('span', { className: createPresetError ? 'bt-note bt-danger' : 'bt-note', role: createPresetError ? 'alert' : undefined }, createPresetNote)) : null,
    error ? h('div', { className: 'bt-error', role: 'alert', style: { padding: 0 } }, error) : null,
    h('div', { className: 'bt-create-foot' },
      h('button', { type: 'button', className: 'bt-soft', onClick: onBack }, canGoBack ? t('Back') : t('Cancel')),
      h('button', { type: 'button', className: 'bt-send bt-create-go', disabled: blocked, onClick: () => void create() }, busy ? t('Creating…') : t('Create'))))
  if (inline) return h('div', { className: 'bt-create-inline', role: 'group', 'aria-label': t('Create Bot') }, card)
  return h(Dialog, { variant: 'sheet', ariaModal: true, dismiss: 'none', dialogRef, label: t('Create Bot'), className: 'bt-create' },
    h('div', { className: 'bt-create-head' },
      canGoBack ? h('button', { type: 'button', className: 'bt-icon-btn', 'aria-label': t('Back to new chat'), onClick: onBack }, h(ChevronLeftIcon)) : h('span', { className: 'bt-create-gap' }),
      h('span', { className: 'bt-create-title' }, t('Create Bot')),
      h('button', { type: 'button', className: 'bt-icon-btn', 'aria-label': t('Close'), onClick: () => actions.closeOverlay() }, h(CloseIcon))),
    h('div', { className: 'bt-create-body' }, card))
}
