import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { makeStatefulReact } from './stateful-react.js'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const menuBundle = await build({
  stdin: { contents: "export { ContextMenu } from './src/client/context-menu.js'", resolveDir: PLUGIN },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const dialogBundle = await build({
  stdin: { contents: "export { SectionDissolveDialog, sectionMembers, SECTION_DISSOLVE_CSS } from './src/client/section-dissolve-dialog.js'", resolveDir: PLUGIN },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

const tick = () => new Promise(resolve => setImmediate(resolve))

function load(code) {
  const runtime = makeStatefulReact()
  const mod = { exports: {} }
  const styles = []
  const documentMock = {
    body: {},
    activeElement: null,
    documentElement: { addEventListener() {}, removeEventListener() {}, hasAttribute: () => false, style: {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    createElement() {
      const style = { dataset: {}, textContent: '', removed: false, remove() { style.removed = true } }
      styles.push(style)
      return style
    },
    head: { appendChild() {} },
  }
  const windowMock = { innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {} }
  runInNewContext(code, {
    module: mod, exports: mod.exports, console, setTimeout, clearTimeout,
    window: windowMock,
    document: documentMock,
    Element: class Element {},
    require: name => (name === 'react' ? runtime.React : name === 'react-dom' ? { createPortal: node => node } : {}),
  })
  return { runtime, exports: mod.exports, styles }
}

const walk = (node, match, out = []) => {
  if (Array.isArray(node)) { for (const child of node) walk(child, match, out); return out }
  if (node == null || typeof node !== 'object') return out
  if (match(node)) out.push(node)
  walk(node.children ?? node.props?.children, match, out)
  return out
}
const textOf = (node) => {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.children ?? node.props?.children)
}
const buttonByLabel = (tree, label) => walk(tree, node => node.type === 'button'
  && walk(node, child => child.props?.className === 'bt-menu-label' && textOf(child) === label).length > 0)[0]
const buttonByText = (tree, text) => walk(tree, node => node.type === 'button' && textOf(node) === text)[0]

const sectionRoster = (over = {}) => ({
  mainBotId: 'chief',
  mainBotIds: ['chief'],
  sections: [{ id: 'sec-1', name: '研发工程' }],
  bots: [
    { id: 'chief', name: 'Chief', sectionId: 'sec-1' },
    { id: 'writer', name: 'Writer', sectionId: 'sec-1' },
    { id: 'hidden-bot', name: 'Hidden Bot', sectionId: 'sec-1', hidden: true },
    { id: 'other', name: 'Other', sectionId: 'sec-2' },
  ],
  rooms: [
    { id: 'room-a', name: 'Room A', sectionId: 'sec-1', hidden: true, members: ['writer'] },
  ],
  agents: [
    { id: 'agent-a', name: 'DSH Agent A', sectionId: 'sec-1', hidden: true },
  ],
  byId: {},
  roomsById: {},
  agentsById: {},
  ...over,
})

test('SectionMenu offers a distinct danger item that opens the lazy dissolve dialog, and Cancel deletes nothing', async () => {
  const { runtime, exports } = load(menuBundle.outputFiles[0].text)
  const { ContextMenu } = exports
  const h = runtime.React.createElement
  const roster = sectionRoster()
  const calls = []
  const actions = {
    closeMenu: () => calls.push(['closeMenu']),
    reportError: (...args) => calls.push(['reportError', ...args]),
    deleteBot: id => { calls.push(['deleteBot', id]); return Promise.resolve() },
    deleteRoom: id => { calls.push(['deleteRoom', id]); return Promise.resolve() },
    removeAgent: id => { calls.push(['removeAgent', id]); return Promise.resolve() },
    deleteSection: id => { calls.push(['deleteSection', id]); return Promise.resolve() },
  }
  const menu = { kind: 'section', id: 'sec-1', x: 20, y: 20 }
  const view = () => runtime.render(h(ContextMenu, { menu, roster, actions }))
  try {
    let tree = view()
    const ungroup = buttonByLabel(tree, 'Ungroup section')
    const dissolve = buttonByLabel(tree, 'Dissolve section and remove members')
    assert.ok(ungroup)
    assert.ok(dissolve)
    assert.notEqual(ungroup, dissolve)
    assert.equal(dissolve.type, 'button')
    assert.match(String(dissolve.props.className), /bt-danger/)
    assert.equal(dissolve.props.disabled, false)

    dissolve.props.onClick()
    for (let i = 0; i < 4; i += 1) await tick()
    tree = view()
    const dialog = walk(tree, node => typeof node.props?.className === 'string' && node.props.className.includes('bt-sdissolve-dialog'))[0]
    assert.ok(dialog, 'clicking the menu item opens the confirm Dialog')
    assert.equal(dialog.props['data-variant'], 'modal')
    const text = textOf(dialog)
    assert.match(text, /Dissolve section “研发工程” and remove all its members\?/u)
    assert.match(text, /Bots \(2\): Writer, Hidden Bot/u)
    assert.match(text, /Group chats \(1\): Room A/u)
    assert.match(text, /DSH Agents \(1\): DSH Agent A/u)
    assert.match(text, /Non-main Bots will be deleted; their conversations will be archived and this cannot be undone\./u)
    assert.match(text, /The Main Bot cannot be deleted and will be kept and moved out of this section: Chief\./u)
    assert.doesNotMatch(text, /Other/u)

    const cancel = buttonByText(dialog, 'Cancel')
    const confirm = buttonByText(dialog, 'Dissolve and remove')
    assert.ok(cancel)
    assert.ok(confirm)
    assert.match(String(confirm.props.className), /bt-sdissolve-go/)
    cancel.props.onClick()
    assert.deepEqual(calls, [['closeMenu']])
    tree = view()
    assert.equal(walk(tree, node => typeof node.props?.className === 'string' && node.props.className.includes('bt-sdissolve-dialog')).length, 0)
  } finally {
    runtime.unmount()
  }
})

test('SectionMenu disables the dissolve item in read-only mode with an explanation', () => {
  const { runtime, exports } = load(menuBundle.outputFiles[0].text)
  const { ContextMenu } = exports
  const h = runtime.React.createElement
  const roster = sectionRoster({ readOnly: 'Profile is read-only' })
  const calls = []
  const actions = { closeMenu: () => calls.push('close'), reportError: () => {} }
  try {
    const tree = runtime.render(h(ContextMenu, { menu: { kind: 'section', id: 'sec-1', x: 10, y: 10 }, roster, actions }))
    const dissolve = buttonByLabel(tree, 'Dissolve section and remove members')
    assert.ok(dissolve)
    assert.equal(dissolve.props.disabled, true)
    assert.equal(dissolve.props.title, 'Read-only')
    assert.match(textOf(dissolve), /Read-only/u)
    dissolve.props.onClick()
    assert.deepEqual(calls, [])
  } finally {
    runtime.unmount()
  }
})

test('dissolving deletes non-main Bots, rooms and agents (including hidden entries) sequentially, then the section', async () => {
  const { runtime, exports } = load(dialogBundle.outputFiles[0].text)
  const { SectionDissolveDialog, sectionMembers } = exports
  const h = runtime.React.createElement
  const roster = sectionRoster()
  const members = sectionMembers(roster, 'sec-1')
  assert.deepEqual(members.bots.map(bot => bot.id), ['writer', 'hidden-bot'])
  assert.deepEqual(members.mainBots.map(bot => bot.id), ['chief'])
  assert.deepEqual(members.rooms.map(room => room.id), ['room-a'])
  assert.deepEqual(members.agents.map(agent => agent.id), ['agent-a'])

  const events = []
  const pending = new Map()
  const defer = key => new Promise((resolve, reject) => pending.set(key, { resolve, reject }))
  const actions = {
    deleteBot: id => { events.push(['deleteBot', id]); return defer(`bot:${id}`) },
    deleteRoom: id => { events.push(['deleteRoom', id]); return defer(`room:${id}`) },
    removeAgent: id => { events.push(['removeAgent', id]); return defer(`agent:${id}`) },
    deleteSection: id => { events.push(['deleteSection', id]); return defer(`section:${id}`) },
  }
  let closed = 0
  const view = () => runtime.render(h(SectionDissolveDialog, { sectionId: 'sec-1', roster, actions, onClose: () => { closed += 1 } }))
  try {
    let tree = view()
    let confirm = buttonByText(tree, 'Dissolve and remove')
    confirm.props.onClick()
    confirm.props.onClick()
    assert.deepEqual(events, [['deleteBot', 'writer']], 'duplicate clicks do not start a second run')
    tree = view()
    confirm = buttonByText(tree, 'Dissolve and remove')
    assert.equal(confirm.props.disabled, true, 'confirm is disabled while dissolving')
    assert.equal(buttonByText(tree, 'Cancel').props.disabled, true, 'cancel is disabled while dissolving')
    assert.ok(walk(tree, node => node.props?.className === 'bt-sdissolve-progress' && node.props?.role === 'status').length === 1)

    const finish = async key => {
      pending.get(key).resolve()
      for (let i = 0; i < 3; i += 1) await tick()
    }
    await finish('bot:writer')
    assert.deepEqual(events.at(-1), ['deleteBot', 'hidden-bot'])
    await finish('bot:hidden-bot')
    assert.deepEqual(events.at(-1), ['deleteRoom', 'room-a'])
    await finish('room:room-a')
    assert.deepEqual(events.at(-1), ['removeAgent', 'agent-a'])
    await finish('agent:agent-a')
    assert.deepEqual(events.at(-1), ['deleteSection', 'sec-1'])
    await finish('section:sec-1')
    assert.deepEqual(events, [
      ['deleteBot', 'writer'],
      ['deleteBot', 'hidden-bot'],
      ['deleteRoom', 'room-a'],
      ['removeAgent', 'agent-a'],
      ['deleteSection', 'sec-1'],
    ])
    assert.equal(closed, 1)
  } finally {
    runtime.unmount()
  }
})

test('a failed removal is reported inline, keeps the section, and Retry resumes only unfinished items', async () => {
  const { runtime, exports } = load(dialogBundle.outputFiles[0].text)
  const { SectionDissolveDialog } = exports
  const h = runtime.React.createElement
  const roster = sectionRoster()
  const events = []
  let failedOnce = false
  const actions = {
    deleteBot: async id => {
      events.push(['deleteBot', id])
      if (id === 'writer' && !failedOnce) { failedOnce = true; throw new Error('archive failed') }
    },
    deleteRoom: async id => { events.push(['deleteRoom', id]) },
    removeAgent: async id => { events.push(['removeAgent', id]) },
    deleteSection: async id => { events.push(['deleteSection', id]) },
  }
  let closed = 0
  const view = () => runtime.render(h(SectionDissolveDialog, { sectionId: 'sec-1', roster, actions, onClose: () => { closed += 1 } }))
  try {
    let tree = view()
    buttonByText(tree, 'Dissolve and remove').props.onClick()
    for (let i = 0; i < 20; i += 1) await tick()
    tree = view()
    const alert = walk(tree, node => node.props?.role === 'alert')[0]
    assert.ok(alert)
    assert.match(textOf(alert), /Writer: archive failed/u)
    assert.match(textOf(alert), /Some removals failed; the section was kept so you can retry:/u)
    assert.equal(events.some(item => item[0] === 'deleteSection'), false)
    assert.equal(closed, 0)
    const retry = buttonByText(tree, 'Dissolve and remove')
    assert.equal(retry.props.disabled, false)
    retry.props.onClick()
    for (let i = 0; i < 20; i += 1) await tick()
    assert.deepEqual(events, [
      ['deleteBot', 'writer'],
      ['deleteBot', 'hidden-bot'],
      ['deleteRoom', 'room-a'],
      ['removeAgent', 'agent-a'],
      ['deleteBot', 'writer'],
      ['deleteSection', 'sec-1'],
    ])
    assert.equal(closed, 1)
  } finally {
    runtime.unmount()
  }
})

test('read-only and empty-section paths disable or skip deletes as expected', async () => {
  const { runtime, exports } = load(dialogBundle.outputFiles[0].text)
  const { SectionDissolveDialog } = exports
  const h = runtime.React.createElement
  const empty = {
    mainBotId: 'chief', mainBotIds: ['chief'],
    sections: [{ id: 'empty', name: '空分组' }],
    bots: [{ id: 'chief', name: 'Chief' }], rooms: [], agents: [],
  }
  const calls = []
  const actions = {
    deleteBot: async id => { calls.push(['deleteBot', id]) },
    deleteRoom: async id => { calls.push(['deleteRoom', id]) },
    removeAgent: async id => { calls.push(['removeAgent', id]) },
    deleteSection: async id => { calls.push(['deleteSection', id]) },
  }
  let closed = 0
  const view = () => runtime.render(h(SectionDissolveDialog, { sectionId: 'empty', roster: empty, actions, onClose: () => { closed += 1 } }))
  try {
    let tree = view()
    assert.match(textOf(tree), /Bots \(0\): None/u)
    buttonByText(tree, 'Dissolve and remove').props.onClick()
    for (let i = 0; i < 5; i += 1) await tick()
    assert.deepEqual(calls, [['deleteSection', 'empty']])
    assert.equal(closed, 1)
  } finally {
    runtime.unmount()
  }

  const ro = load(dialogBundle.outputFiles[0].text)
  const { runtime: roRuntime, exports: roExports } = ro
  const { SectionDissolveDialog: RoDialog } = roExports
  const roCalls = []
  let roClosed = 0
  try {
    const tree = roRuntime.render(roRuntime.React.createElement(RoDialog, {
      sectionId: 'sec-1',
      roster: sectionRoster({ readOnly: 'Profile is read-only' }),
      actions: {
        deleteBot: async () => { roCalls.push('deleteBot') },
        deleteRoom: async () => { roCalls.push('deleteRoom') },
        removeAgent: async () => { roCalls.push('removeAgent') },
        deleteSection: async () => { roCalls.push('deleteSection') },
      },
      onClose: () => { roClosed += 1 },
    }))
    assert.match(textOf(tree), /Profile is read-only/u)
    const confirm = buttonByText(tree, 'Dissolve and remove')
    assert.equal(confirm.props.disabled, true)
    confirm.props.onClick()
    await tick()
    assert.deepEqual(roCalls, [])
    buttonByText(tree, 'Cancel').props.onClick()
    assert.equal(roClosed, 1)
  } finally {
    roRuntime.unmount()
  }
})

test('the dissolve dialog stays lazy, uses the canonical Dialog and token-only CSS', () => {
  const src = readFileSync(join(PLUGIN, 'src/client/context-menu.js'), 'utf8')
  assert.match(src, /import\('\.\/section-dissolve-dialog\.js'\)/u)
  assert.doesNotMatch(src, /from '\.\/section-dissolve-dialog\.js'/u)
  const dialog = readFileSync(join(PLUGIN, 'src/client/section-dissolve-dialog.js'), 'utf8')
  assert.match(dialog, /from '\.\/ui\/dialog\.js'/u)
  assert.match(dialog, /variant: 'modal'/u)
  assert.match(dialog, /portal: true/u)
  assert.match(dialog, /focusTrap: true/u)
  const { SECTION_DISSOLVE_CSS } = exportsOf(dialogBundle.outputFiles[0].text)
  assert.match(SECTION_DISSOLVE_CSS, /\.bt-sdissolve-go\{[^}]*background:var\(--bt-danger\)/u)
  assert.doesNotMatch(SECTION_DISSOLVE_CSS, /#[0-9a-f]{3,8}|rgba?\(/i)
  const styles = readFileSync(join(PLUGIN, 'src/client/styles.js'), 'utf8')
  assert.doesNotMatch(styles, /\.bt-sdissolve/u, 'dissolve CSS stays in the lazy module')
})

function exportsOf(code) {
  return load(code).exports
}
