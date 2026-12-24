import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { nameProblem } from '../src/shared/mentions.js'

// jsdom comes from the harness that test/harness-resolve.mjs found, like the dsh packages.
const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const { JSDOM } = createRequire(join(process.env.DSH_HARNESS ?? join(PLUGIN, '..', 'deepseek-harness'), 'package.json'))('jsdom')

// The Create Bot form, bundled once and rendered with the minimal React stand-in of
// connectors-page.test.js: hooks are numbered by expansion order, effects never run.
const { outputFiles } = await build({
  stdin: { contents: "export { CreateBot, herdrBotName } from './src/client/create-bot.js'", resolveDir: PLUGIN },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const slots = []
let idx = 0
let concrete = null
let props = {}
const expand = (node) => {
  if (node === null || node === undefined || node === false || node === true) return node
  if (Array.isArray(node)) return node.map(expand)
  if (typeof node !== 'object') return node
  if (typeof node.type === 'function') return expand(node.type(node.props))
  return { ...node, props: { ...node.props, children: expand(node.props?.children) } }
}
const rerender = () => { idx = 0; concrete = expand(module.exports.CreateBot(props)) }
// The props of the last ModelMenu and CliList elements the form created, caught at
// element creation time: expand() inlines function components, so the elements
// themselves never survive into the tree a test can search. Their callbacks close
// over the render that made them, so a test must use the props of the latest render
// — in local mode without a picked CLI the menu does not render at all, and stale
// props would act on the wrong mode.
let modelMenuProps = null
let presetMenuProps = null
let cliListProps = null
const react = {
  createElement: (type, p, ...children) => {
    if (typeof type === 'function' && type.name === 'ModelMenu') modelMenuProps = p
    if (typeof type === 'function' && type.name === 'AgentPresetMenu') presetMenuProps = p
    if (typeof type === 'function' && type.name === 'CliList') cliListProps = p
    return { type, props: { ...p, children } }
  },
  Fragment: 'fragment',
  useCallback: fn => fn,
  useMemo: make => make(),
  useEffect() {}, useLayoutEffect() {},
  useState: (init) => {
    const i = idx++
    if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init
    return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; rerender() }]
  },
  useRef: (current) => {
    const i = idx++
    if (!(i in slots)) slots[i] = { current }
    return slots[i]
  },
}
const dom = new JSDOM('<!doctype html><body></body>')
const module = { exports: {} }
runInNewContext(outputFiles[0].text, {
  module, exports: module.exports, btoa, atob,
  document: dom.window.document,
  window: { matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {} },
  require: name => (name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : {}),
})
const { herdrBotName } = module.exports

const flatten = (node, out = []) => {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) { node.forEach(n => flatten(n, out)); return out }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  flatten(node.props?.children, out)
  return out
}
const collect = (match) => {
  const out = []
  const walk = (node) => {
    if (node === null || node === undefined || node === false || node === true) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (typeof node !== 'object') return
    if (match(node)) out.push(node)
    walk(node.props?.children)
  }
  walk(concrete)
  return out
}
const button = text => collect(n => n.type === 'button' && flatten(n).join('') === text)[0]
const render = (roster, extra = {}) => {
  slots.length = 0
  props = { roster: { bots: [], rooms: [], prefs: {}, ...roster }, actions: {}, onBack() {}, onCreated() {}, ...extra }
  rerender()
}

const MODELS = [
  { ref: 'ds/flash', provider: 'ds', id: 'flash', name: 'Flash', providerName: 'DS' },
  { ref: 'local-codex-cli/default', provider: 'local-codex-cli', id: 'default', name: 'CLI default', providerName: 'Codex CLI' },
]

test('the form opens on Built-in engine and can create at once', () => {
  render({ models: MODELS })
  assert.equal(button('Built-in engine').props['aria-pressed'], true)
  assert.equal(button('Local agent').props['aria-pressed'], false)
  assert.equal(button('Herdr agent').props['aria-pressed'], false)
  assert.equal(button('Create').props.disabled, false)
})

test('the full-column form owns both picker portals but the inline form leaves them to Settings', () => {
  render({ models: MODELS })
  assert.equal(concrete.props['aria-modal'], true)
  assert.ok(concrete.props.ref)
  assert.equal(modelMenuProps.portalRef, concrete.props.ref)
  assert.equal(presetMenuProps.portalRef, concrete.props.ref)

  render({ models: MODELS }, { inline: true })
  assert.equal(modelMenuProps.portalRef, undefined)
  assert.equal(presetMenuProps.portalRef, undefined)
})

test('a name another Bot has blocks Create on both sides', () => {
  render({ models: MODELS, bots: [{ id: 'a', name: 'Ada' }] })
  collect(n => n.type === 'input' && n.props['aria-label'] === 'Name')[0].props.onChange({ target: { value: 'Ada' } })
  assert.match(flatten(concrete).join(' '), /A Bot named Ada already exists/)
  assert.equal(button('Create').props.disabled, true)
  button('Local agent').props.onClick()
  assert.equal(button('Create').props.disabled, true)
})

test('on Local agent, Create waits for a CLI', () => {
  render({ models: MODELS })
  const presetPickers = () => collect(n => String(n.props?.className ?? '').includes('bt-preset-trigger'))
  assert.equal(presetPickers().length, 1)
  button('Local agent').props.onClick()
  assert.equal(presetPickers().length, 0)
  assert.equal(button('Local agent').props['aria-pressed'], true)
  assert.match(flatten(concrete).join(' '), /Looking for agent CLIs/)
  assert.equal(button('Create').props.disabled, true)
  button('Built-in engine').props.onClick()
  assert.equal(presetPickers().length, 1)
  assert.equal(button('Create').props.disabled, false)
})

test('a thinking level picked for a local agent reaches the creation payload', async () => {
  const created = []
  const reading = []
  render({ models: MODELS })
  props.actions = { createBot: async payload => { created.push(payload); return { id: 'new' } }, agentModels: route => reading.push(route) }
  rerender()
  button('Local agent').props.onClick()
  // The CLI list is empty in tests (effects never run), so pick through the same
  // onPick the list rows call: the agent ref resets the level and asks for models.
  cliListProps.onPick({ route: 'local-grok-cli' })
  modelMenuProps.onPick('local-grok-cli/grok-4.7')
  modelMenuProps.onPickEffort('high')
  const [nameInput] = collect(n => n.type === 'input' && n.props['aria-label'] === 'Name')
  nameInput.props.onChange({ target: { value: 'Grokky' } })
  assert.equal(button('Create').props.disabled, false)
  button('Create').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(created.length, 1)
  assert.equal(created[0].model, 'local-grok-cli/grok-4.7')
  assert.equal(created[0].effort, 'high')
})

test('picking the CLI default level on a local agent clears the effort to null', async () => {
  const created = []
  render({ models: MODELS })
  props.actions = { createBot: async payload => { created.push(payload); return { id: 'new' } } }
  rerender()
  // The DS Bot model side keeps its own level and never leaks into the agent pick.
  modelMenuProps.onPickEffort('low')
  button('Local agent').props.onClick()
  cliListProps.onPick({ route: 'local-grok-cli' })
  modelMenuProps.onPick('local-grok-cli/grok-4.7')
  modelMenuProps.onPickEffort(null)
  const [nameInput] = collect(n => n.type === 'input' && n.props['aria-label'] === 'Name')
  nameInput.props.onChange({ target: { value: 'Grokky' } })
  button('Create').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(created.length, 1)
  assert.equal(created[0].effort, null)
  assert.equal(created[0].model, 'local-grok-cli/grok-4.7')
})

test('a thinking level picked for a DS Bot model reaches the creation payload', async () => {
  const created = []
  render({ models: MODELS })
  props.actions = { createBot: async payload => { created.push(payload); return { id: 'new' } } }
  rerender()
  modelMenuProps.onPickEffort('low')
  button('Create').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(created.length, 1)
  assert.equal(created[0].effort, 'low')
  assert.equal(created[0].model, MODELS[0].ref)
})

test('re-picking the current model keeps the selected thinking level on both modes', async () => {
  const created = []
  render({ models: MODELS })
  props.actions = { createBot: async payload => { created.push(payload); return { id: 'new' } }, agentModels() {} }
  rerender()

  // DS Bot model mode: re-picking the active model ref preserves effort.
  modelMenuProps.onPickEffort('low')
  modelMenuProps.onPick(MODELS[0].ref)
  assert.equal(modelMenuProps.bot.effort, 'low')
  modelMenuProps.onPick(MODELS[1].ref)
  assert.equal(modelMenuProps.bot.effort, undefined)

  // Local agent mode: re-picking the same agent card or same model ref preserves effort.
  button('Local agent').props.onClick()
  cliListProps.onPick({ route: 'local-grok-cli' })
  modelMenuProps.onPickEffort('high')
  cliListProps.onPick({ route: 'local-grok-cli' })
  assert.equal(modelMenuProps.bot.effort, 'high')
  modelMenuProps.onPick('local-grok-cli/default')
  assert.equal(modelMenuProps.bot.effort, 'high')
  modelMenuProps.onPick('local-grok-cli/grok-4.7')
  assert.equal(modelMenuProps.bot.effort, undefined)
})

test('inline Settings subpage does not autoFocus Name below the avatar picker', () => {
  render({ models: MODELS }, { inline: true })
  assert.equal(collect(n => n.type === 'input' && n.props['aria-label'] === 'Name')[0].props.autoFocus, false)
  render({ models: MODELS }, { inline: false })
  assert.equal(collect(n => n.type === 'input' && n.props['aria-label'] === 'Name')[0].props.autoFocus, true)
})

test('the Settings form shows Label and Instructions directly without helper notes and sends them on Create', async () => {
  const created = []
  render({ models: MODELS }, { inline: true })
  props.actions = { createBot: async payload => { created.push(payload); return { id: 'new' } } }
  rerender()
  const field = label => collect(n => (n.type === 'input' || n.type === 'textarea') && n.props['aria-label'] === label)[0]
  assert.equal(button('What does it do?'), undefined)
  assert.equal(field('Label').props.maxLength, 24)
  assert.ok(field('Instructions'))
  const notes = collect(n => n.type === 'span' && n.props.className === 'bt-note').map(n => (n.props.children ?? []).join(''))
  assert.equal(notes.includes('Optional. Shown under the name.'), false)
  assert.equal(notes.includes("Its job on the team. Part of the Bot's system prompt."), false)
  field('Label').props.onChange({ target: { value: ' Research ' } })
  field('Instructions').props.onChange({ target: { value: 'Find sources.' } })
  // Enter in the instructions writes a new line; it does not create.
  assert.equal(field('Instructions').props.onKeyDown, undefined)
  field('Label').props.onKeyDown({ key: 'Enter', nativeEvent: {}, preventDefault() {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(created.length, 1)
  assert.equal(created[0].role, 'Research')
  assert.equal(created[0].instructions, 'Find sources.')
})

test('the New chat form has no label or instructions and sends none', async () => {
  const created = []
  render({ models: MODELS })
  props.actions = { createBot: async payload => { created.push(payload); return { id: 'new' } } }
  rerender()
  const field = label => collect(n => (n.type === 'input' || n.type === 'textarea') && n.props['aria-label'] === label)[0]
  assert.equal(button('What does it do?'), undefined)
  assert.equal(field('Label'), undefined)
  assert.equal(field('Instructions'), undefined)
  button('Create').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(created.length, 1)
  assert.equal('role' in created[0], false)
  assert.equal('instructions' in created[0], false)
})

test('on Herdr agent the form hides Model and preset, lists only terminals, and submits the route', async () => {
  const created = []
  render({ models: MODELS })
  props.actions = { createBot: async payload => { created.push(payload); return { id: 'new' } } }
  rerender()
  button('Herdr agent').props.onClick()
  assert.equal(button('Herdr agent').props['aria-pressed'], true)
  assert.equal(button('Built-in engine').props['aria-pressed'], false)
  assert.equal(button('Local agent').props['aria-pressed'], false)
  const labels = () => collect(n => n.type === 'span' && n.props.className === 'bt-field-label').map(n => flatten(n).join(''))
  assert.equal(labels().includes('Herdr agent'), true)
  assert.equal(labels().includes('Local agent'), false)
  assert.equal(labels().includes('Model'), false)
  assert.equal(labels().includes('Agent preset'), false)
  assert.equal(cliListProps.emptyLabel, 'No herdr agents found')
  assert.deepEqual(Array.from(cliListProps.agents), [])
  assert.equal(button('Create').props.disabled, true)
  cliListProps.onPick({ route: 'local-herdr-t4', name: 'Herdr · t4 · peri', address: 't4' })
  const [nameInput] = collect(n => n.type === 'input' && n.props['aria-label'] === 'Name')
  nameInput.props.onChange({ target: { value: 'Peri' } })
  assert.equal(button('Create').props.disabled, false)
  button('Create').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(created.length, 1)
  assert.equal(created[0].model, 'local-herdr-t4/default')
  assert.equal('agentPreset' in created[0], false)
  assert.equal('effort' in created[0], false)
})

const HERDR_TERMINALS = [
  { route: 'local-herdr-pclab2-t1n', name: 'Herdr · pclab2/t1n · peri', address: 'pclab2/t1n', where: 'herdr-compose / 1' },
  { route: 'local-herdr-t4', name: 'Herdr · t4 · nico', address: 't4', where: 'math / 1' },
]
const nameInput = () => collect(n => n.type === 'input' && n.props['aria-label'] === 'Name')[0]

test('a herdr terminal names the Bot from where as <space> <tab> · <harness>, falling back to terminal · harness', () => {
  const roster = { bots: [] }
  assert.equal(herdrBotName(roster, HERDR_TERMINALS[0]), 'herdr-compose 1 · peri')
  assert.equal(herdrBotName(roster, HERDR_TERMINALS[1]), 'math 1 · nico')
  // The same terminal name on another machine dedupes through the roster.
  assert.equal(herdrBotName(roster, { name: 'Herdr · kk/t1n · peri', address: 'kk/t1n', where: 'herdr-compose / 1' }), 'herdr-compose 1 · peri')
  // Where labels keep the chosen examples (`code / 2`, `agent-network / 1`, `~ / 1`, `peri / 2` codex).
  assert.equal(herdrBotName(roster, { name: 'Herdr · t4y · peri', address: 't4y', where: 'code / 2' }), 'code 2 · peri')
  assert.equal(herdrBotName(roster, { name: 'Herdr · local/1 · peri', address: 'local/1', where: 'math / 1' }), 'math 1 · peri')
  assert.equal(herdrBotName(roster, { name: 'Herdr · kk/agent-network-1 · peri', address: 'kk/agent-network-1', where: 'agent-network / 1' }), 'agent-network 1 · peri')
  assert.equal(herdrBotName(roster, { name: 'Herdr · ~/1 · peri', address: '~/1', where: '~ / 1' }), '~ 1 · peri')
  assert.equal(herdrBotName(roster, { name: 'Herdr · pclab2/t4p · codex', address: 'pclab2/t4p', where: 'peri / 2' }), 'peri 2 · codex')
  assert.equal(herdrBotName(roster, { name: '', address: '', where: 'code / 2' }), 'code 2 · herdr')
  // Missing or invalid where falls back to terminal-first without the machine prefix.
  for (const where of [undefined, '', '   ', 'code', 'code/2', 'code / ', ' / 2']) {
    assert.equal(herdrBotName(roster, { name: 'Herdr · pclab2/t4y · peri', address: 'pclab2/t4y', where }), 't4y · peri')
  }
  // A name without its own agent segment, or one repeating the terminal, stands in with herdr.
  assert.equal(herdrBotName(roster, { name: 'Herdr · t4', address: 't4' }), 't4 · herdr')
  assert.equal(herdrBotName(roster, { name: 'Herdr · pclab2/t1n', address: 'pclab2/t1n' }), 't1n · herdr')
  assert.equal(herdrBotName(roster, { name: 'Herdr · pclab2/t1n · t1n', address: 'pclab2/t1n' }), 't1n · herdr')
  assert.equal(herdrBotName(roster, { name: '', address: '' }), 'herdr')
  // Whatever a terminal calls itself, the name stays legal and inside the 40 characters.
  const long = herdrBotName(roster, { name: `Herdr · t4 · ${'p'.repeat(60)}`, address: 't4' })
  assert.ok(long.length <= 40)
  assert.match(long, /^t4 · p+$/, 'the terminal segment survives the cut and the long harness is cut')
  const longRemote = herdrBotName(roster, { name: `Herdr · pclab2/t1n · ${'p'.repeat(60)}`, address: 'pclab2/t1n' })
  assert.ok(longRemote.length <= 40)
  assert.match(longRemote, /^t1n · p+$/, 'the machine prefix does not eat the name budget')
  const longWhere = herdrBotName(roster, { name: `Herdr · pclab2/t4 · ${'p'.repeat(60)}`, address: 'pclab2/t4', where: 'code / 2' })
  assert.ok(longWhere.length <= 40)
  assert.match(longWhere, /^code 2 · p+$/, 'the where prefix survives while the long harness is cut')
  assert.equal(nameProblem(long), undefined)
  assert.equal(nameProblem(longWhere), undefined)
  assert.equal(herdrBotName(roster, { name: 'Herdr · everyone' }), 'herdr')
  assert.equal(nameProblem(herdrBotName(roster, { name: 'Herdr · t4 · per@i`x', address: 't4' })), undefined)
})

test('a herdr name already on the roster is deduped', () => {
  assert.equal(herdrBotName({ bots: [{ name: 'math 1 · nico' }] }, HERDR_TERMINALS[1]), 'math 1 · nico 2')
  assert.equal(herdrBotName({ bots: [{ name: 'herdr-compose 1 · peri' }] }, HERDR_TERMINALS[0]), 'herdr-compose 1 · peri 2')
  assert.equal(herdrBotName({ bots: [{ name: 'herdr-compose 1 · peri' }, { name: 'herdr-compose 1 · peri 2' }] }, { name: 'Herdr · kk/t1n · peri', address: 'kk/t1n', where: 'herdr-compose / 1' }), 'herdr-compose 1 · peri 3')
  // Without where the terminal-first fallback still dedupes.
  assert.equal(herdrBotName({ bots: [{ name: 't4 · nico' }] }, { name: 'Herdr · t4 · nico', address: 't4' }), 't4 · nico 2')
  render({ models: MODELS, bots: [{ id: 'b1', name: 'math 1 · nico' }] })
  button('Herdr agent').props.onClick()
  cliListProps.onPick(HERDR_TERMINALS[1])
  assert.equal(nameInput().props.value, 'math 1 · nico 2')
})

test('picking herdr terminals fills the Bot name until the user renames it', () => {
  render({ models: MODELS })
  button('Herdr agent').props.onClick()
  cliListProps.onPick(HERDR_TERMINALS[0])
  assert.equal(nameInput().props.value, 'herdr-compose 1 · peri')

  // Another terminal replaces a name this form generated.
  cliListProps.onPick(HERDR_TERMINALS[1])
  assert.equal(nameInput().props.value, 'math 1 · nico')

  // A name the user typed is never replaced.
  nameInput().props.onChange({ target: { value: 'My helper' } })
  cliListProps.onPick(HERDR_TERMINALS[0])
  assert.equal(nameInput().props.value, 'My helper')

  // Clearing it hands the name back to the terminal.
  nameInput().props.onChange({ target: { value: '' } })
  cliListProps.onPick(HERDR_TERMINALS[0])
  assert.equal(nameInput().props.value, 'herdr-compose 1 · peri')

  // Switching engine columns leaves the name alone.
  button('Local agent').props.onClick()
  assert.equal(nameInput().props.value, 'herdr-compose 1 · peri')
})

test('switching engine columns drops the pick that belongs to another column', () => {
  render({ models: MODELS })
  button('Local agent').props.onClick()
  cliListProps.onPick({ route: 'local-grok-cli' })
  modelMenuProps.onPick('local-grok-cli/grok-4.7')
  assert.equal(button('Create').props.disabled, false)
  button('Herdr agent').props.onClick()
  assert.equal(button('Create').props.disabled, true)
  cliListProps.onPick({ route: 'local-herdr-t4' })
  assert.equal(button('Create').props.disabled, false)
  button('Local agent').props.onClick()
  assert.equal(button('Create').props.disabled, true)
  assert.equal(cliListProps.selected, '')
  cliListProps.onPick({ route: 'local-grok-cli' })
  assert.equal(cliListProps.selected, 'local-grok-cli')
  assert.equal(button('Create').props.disabled, false)
})
