import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { makeStatefulReact } from './stateful-react.js'
import { TEAM_TEMPLATES, teamTemplateOf, teamTemplatePrompt } from '../src/shared/team-templates.js'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const bundle = await build({
  stdin: {
    contents: "export { NewTeamDialog } from './src/client/team-template-dialog.js'",
    resolveDir: PLUGIN,
  },
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  write: false,
  logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const entryBundle = await build({
  stdin: {
    contents: "export { NewTeamEntry } from './src/client/sidebar.js'",
    resolveDir: PLUGIN,
  },
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  write: false,
  logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

const expectedRoles = {
  'software-factory': ['Chief', 'Explorer', 'Coder', 'Coder UI', 'Coder Core', 'Deploy'],
  'startup-squad': ['Chief', 'Explorer', 'Coder', 'Designer', 'Growth', 'Deploy'],
  'product-studio': ['Chief', 'Product', 'Explorer', 'Designer', 'Coder', 'Deploy'],
  'content-growth': ['Chief', 'Explorer', 'Writer', 'Editor', 'Designer', 'Growth'],
  'research-lab': ['Chief', 'Explorer', 'Analyst', 'Coder', 'Reviewer'],
  'agency-delivery': ['Chief', 'Account', 'Explorer', 'Designer', 'Coder', 'Deploy'],
}

test('the team template catalog has six company-organization templates with complete role instructions', () => {
  assert.deepEqual(TEAM_TEMPLATES.map(template => template.id), [
    'software-factory',
    'startup-squad',
    'product-studio',
    'content-growth',
    'research-lab',
    'agency-delivery',
  ])
  for (const template of TEAM_TEMPLATES) {
    assert.ok(template.name && template.tagline && template.description && template.playbook, template.id)
    assert.deepEqual(template.roles.map(role => role.name), expectedRoles[template.id], template.id)
    assert.equal(template.badge, template.id === 'software-factory', `${template.id}: only software factory is basic`)
    for (const role of template.roles) {
      assert.ok(role.name && role.name.length <= 24, `${template.id}:${role.name}`)
      assert.ok(role.role && role.role.length <= 30, `${template.id}:${role.name}`)
      assert.ok(role.instructions.includes('工作方式'), `${template.id}:${role.name} needs working style`)
      assert.ok(role.instructions.includes('边界'), `${template.id}:${role.name} needs boundaries`)
      assert.ok(/产出|交付/.test(role.instructions), `${template.id}:${role.name} needs deliverables/evidence`)
    }
    if (template.id !== 'software-factory') {
      for (const role of template.roles) {
        assert.doesNotMatch(role.instructions, /worktree|合并分支|merge.*dev|CLIENT_BUNDLE/u, `${template.id}:${role.name} must not force software-factory rules`)
      }
    }
  }
  assert.equal(teamTemplateOf('startup-squad').name, '创业小队')
  assert.throws(() => teamTemplateOf('missing'), /Unknown team template/u)
})

test('teamTemplatePrompt carries the template, every role instruction, playbook and Chief build rules', () => {
  for (const template of TEAM_TEMPLATES) {
    const prompt = teamTemplatePrompt(template, { mainBotName: 'Chief' })
    assert.match(prompt, new RegExp(template.name, 'u'))
    assert.match(prompt, new RegExp(template.tagline, 'u'))
    assert.match(prompt, new RegExp(template.playbook.slice(0, 16), 'u'))
    for (const role of template.roles) {
      assert.match(prompt, new RegExp(`- ${role.name}（${role.role}）`, 'u'))
      assert.ok(prompt.includes(role.instructions), `${template.id}:${role.name} instructions in prompt`)
    }
    for (const required of ['list_bots', 'create_bot', 'update_bot', '不要删除任何 Bot', '不要改动与模板无关的 Bot', '不要自动唤醒成员', 'section', `「${template.name}」`, '复用']) {
      assert.ok(prompt.includes(required), `${template.id}: prompt must mention ${required}`)
    }
    assert.match(prompt, /先调用 list_bots 查看现有团队/u)
    assert.match(prompt, /缺少的角色用 create_bot 创建/u)
    assert.match(prompt, /用户决策/u)
  }
  const named = teamTemplatePrompt(TEAM_TEMPLATES[1], { mainBotName: 'Chief' })
  assert.match(named, /你是 Chief（主 Bot \/ Chief）/u)
  const custom = teamTemplatePrompt(TEAM_TEMPLATES[1], { mainBotName: 'Boss' })
  assert.match(custom, /你是 Boss（主 Bot \/ Chief）/u)
  assert.throws(() => teamTemplatePrompt(null), /Unknown team template/u)
})

test('the lazy dialog lists all six templates, sends one prompt to the Main Bot, and opens its chat', async () => {
  const runtime = makeStatefulReact()
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, id => (
    id === 'react' ? runtime.React : id === 'react-dom' ? { createPortal: node => node } : {})
  )
  const { NewTeamDialog } = mod.exports
  const sent = []
  let release
  const opened = []
  let closed = 0
  const actions = {
    send: (botId, prompt) => {
      sent.push([botId, prompt])
      return new Promise(resolve => { release = resolve })
    },
    openSession: id => opened.push(id),
  }
  const roster = { mainBotId: 'chief', mainBotIds: ['chief'], byId: { chief: { id: 'chief', name: 'Chief' } }, bots: [{ id: 'chief', name: 'Chief' }] }
  const treeOf = () => runtime.render(runtime.React.createElement(NewTeamDialog, { roster, actions, onClose: () => { closed += 1 } }))
  const textOf = node => {
    if (node == null || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    return textOf(node.children ?? node.props?.children)
  }
  const walk = (node, match, out = []) => {
    if (Array.isArray(node)) { for (const child of node) walk(child, match, out); return out }
    if (!node || typeof node !== 'object') return out
    if (match(node)) out.push(node)
    walk(node.children ?? node.props?.children, match, out)
    return out
  }
  const cards = tree => walk(tree, node => node.type === 'button' && node.props?.className === 'bt-team-tpl-card')

  let tree = treeOf()
  assert.equal(cards(tree).length, 6)
  assert.match(textOf(tree), /软件工厂/)
  assert.match(textOf(tree), /创业小队/)
  assert.match(textOf(tree), /产品工作室/)
  assert.match(textOf(tree), /内容增长工作室/)
  assert.match(textOf(tree), /研究实验室/)
  assert.match(textOf(tree), /客户交付工作室/)
  assert.equal(walk(tree, node => node.props?.className === 'bt-team-tpl-badge').length, 1, 'only software factory has the basic badge')
  assert.match(textOf(tree), /Chief.*Explorer.*Coder/s)
  assert.match(textOf(tree), /Basic/)

  const first = cards(tree)[0]
  first.props.onClick()
  cards(treeOf())[1].props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sent.length, 1, 'clicking during busy does not send twice')
  assert.equal(sent[0][0], 'chief')
  assert.match(sent[0][1], /软件工厂/u)
  assert.match(sent[0][1], /Coder UI（前端与面板实现）/u)
  assert.match(sent[0][1], /list_bots/u)
  assert.match(sent[0][1], /create_bot/u)
  assert.match(sent[0][1], /section/u)
  tree = treeOf()
  assert.match(textOf(tree), /Sending…/)
  assert.ok(cards(tree).every(card => card.props.disabled === true && card.props['aria-busy'] === true))
  release(true)
  await new Promise(resolve => setImmediate(resolve))
  tree = treeOf()
  assert.deepEqual(opened, ['chief'])
  assert.equal(closed, 1)
  assert.equal(cards(tree).length, 6, 'dialog can be rendered again after closing')
})

test('the dialog shows failures as an alert with retry, and disables templates without a Main Bot or read-only', async () => {
  const runtime = makeStatefulReact()
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, id => (
    id === 'react' ? runtime.React : id === 'react-dom' ? { createPortal: node => node } : {})
  )
  const { NewTeamDialog } = mod.exports
  const textOf = node => {
    if (node == null || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    return textOf(node.children ?? node.props?.children)
  }
  const walk = (node, match, out = []) => {
    if (Array.isArray(node)) { for (const child of node) walk(child, match, out); return out }
    if (!node || typeof node !== 'object') return out
    if (match(node)) out.push(node)
    walk(node.children ?? node.props?.children, match, out)
    return out
  }
  const cardOf = (tree, index = 0) => walk(tree, node => node.type === 'button' && node.props?.className === 'bt-team-tpl-card')[index]
  const roster = { mainBotId: 'chief', mainBotIds: ['chief'], byId: { chief: { id: 'chief', name: 'Chief' } }, bots: [{ id: 'chief', name: 'Chief' }] }
  let calls = 0
  const opened = []
  const actions = {
    send: async () => { calls += 1; if (calls === 1) throw new Error('Chief is offline') },
    openSession: id => opened.push(id),
  }
  const draw = (currentRoster = roster) => runtime.render(runtime.React.createElement(NewTeamDialog, { roster: currentRoster, actions, onClose: () => {} }))
  let tree = draw()
  cardOf(tree).props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
  tree = draw()
  const alert = walk(tree, node => node.props?.role === 'alert')[0]
  assert.ok(alert, 'failure renders a role=alert')
  assert.match(textOf(alert), /Chief is offline/u)
  assert.ok(walk(tree, node => node.type === 'button' && textOf(node) === 'Try again').length)
  assert.equal(cardOf(tree).props.disabled, false)
  assert.deepEqual(opened, [], 'failed send must not open the chat')
  // Retry works after the first failure.
  walk(tree, node => node.type === 'button' && textOf(node) === 'Try again')[0].props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 2)
  assert.deepEqual(opened, ['chief'])

  runtime.unmount()
  const noMain = { ...roster, mainBotId: null, mainBotIds: [], byId: {}, bots: [] }
  tree = draw(noMain)
  assert.match(textOf(tree), /No Main Bot yet. Set one in Bots first./u)
  assert.ok(walk(tree, node => node.type === 'button' && node.props?.className === 'bt-team-tpl-card').every(card => card.props.disabled === true))
  calls = 0
  cardOf(tree).props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 0, 'disabled templates do not send')

  runtime.unmount()
  tree = draw({ ...roster, readOnly: 'Profile is read-only' })
  assert.match(textOf(tree), /Profile is read-only/u)
  assert.ok(walk(tree, node => node.type === 'button' && node.props?.className === 'bt-team-tpl-card').every(card => card.props.disabled === true))
  runtime.unmount()
})

test('the exported sidebar NewTeamEntry opens the lazy dialog and sends the prompt to the Main Bot', async () => {
  const prevWin = globalThis.window
  const prevDoc = globalThis.document
  globalThis.window = { addEventListener() {}, removeEventListener() {}, innerWidth: 1280, innerHeight: 800 }
  globalThis.document = {
    body: {},
    documentElement: { addEventListener() {}, removeEventListener() {}, style: {} },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  }
  try {
    const runtime = makeStatefulReact()
    const mod = { exports: {} }
    new Function('module', 'exports', 'require', entryBundle.outputFiles[0].text)(mod, mod.exports, id => (
      id === 'react' ? runtime.React : id === 'react-dom' ? { createPortal: node => node } : {})
    )
    const { NewTeamEntry } = mod.exports
    const sent = []
    const opened = []
    const actions = { send: async (botId, prompt) => { sent.push([botId, prompt]); return true }, openSession: id => opened.push(id) }
    const roster = { mainBotId: 'chief', mainBotIds: ['chief'], byId: { chief: { id: 'chief', name: 'Chief' } }, bots: [{ id: 'chief', name: 'Chief' }] }
    const draw = () => runtime.render(runtime.React.createElement(NewTeamEntry, { roster, actions }))
    const textOf = node => {
      if (node == null || typeof node === 'boolean') return ''
      if (typeof node === 'string' || typeof node === 'number') return String(node)
      if (Array.isArray(node)) return node.map(textOf).join('')
      return textOf(node.children ?? node.props?.children)
    }
    const walk = (node, match, out = []) => {
      if (Array.isArray(node)) { for (const child of node) walk(child, match, out); return out }
      if (!node || typeof node !== 'object') return out
      if (match(node)) out.push(node)
      walk(node.children ?? node.props?.children, match, out)
      return out
    }
    let tree = draw()
    const entry = walk(tree, node => node.type === 'button' && node.props?.className === 'bt-newteam')[0]
    assert.ok(entry, 'the sidebar entry renders')
    assert.equal(entry.props['aria-label'], 'New team')
    assert.match(textOf(entry), /New team/)
    entry.props.onClick()
    await new Promise(resolve => setImmediate(resolve))
    tree = draw()
    const cards = walk(tree, node => node.type === 'button' && node.props?.className === 'bt-team-tpl-card')
    assert.equal(cards.length, 6, 'clicking the entry loads and opens the lazy dialog')
    cards[0].props.onClick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(sent.length, 1)
    assert.equal(sent[0][0], 'chief')
    assert.match(sent[0][1], /软件工厂/u)
    assert.deepEqual(opened, ['chief'])
    tree = draw()
    assert.ok(walk(tree, node => node.type === 'button' && node.props?.className === 'bt-newteam')[0], 'closing the dialog brings back the entry')
    runtime.unmount()
  } finally {
    globalThis.window = prevWin
    globalThis.document = prevDoc
  }
})

test('the template dialog uses a two-column grid that collapses to one column on narrow screens', () => {
  const css = readFileSync(join(PLUGIN, 'src/client/styles.js'), 'utf8')
  assert.match(css, /\.bt-team-tpl-list\{[^}]*display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\);gap:10px;align-items:stretch/)
  assert.match(css, /\.bt-team-tpl-card\{[^}]*height:100%;min-width:0/)
  assert.match(css, /\.bt-team-tpl-roles\{[^}]*margin-top:auto/)
  assert.match(css, /@media \(max-width:600px\)\{\.bt-team-tpl-list\{grid-template-columns:1fr\}\}/)
  assert.match(css, /\.bt-team-tpl-card:hover:not\(:disabled\)\{background:var\(--bt-hover\)\}/)
  assert.match(css, /\.bt-team-tpl-role\{[^}]*background:var\(--bt-hover\)/)
})

test('the sidebar entry loads the template dialog lazily on click', () => {
  const client = readFileSync(join(PLUGIN, 'src/client/sidebar.js'), 'utf8')
  assert.match(client, /import\('\.\/team-template-dialog\.js'\)/u)
  assert.doesNotMatch(client, /from '\.\/team-template-dialog\.js'/u, 'the dialog must not be a static import')
  assert.match(client, /className: 'bt-newteam'/u)
  assert.match(client, /t\('New team'\)/u)
  const dialog = readFileSync(join(PLUGIN, 'src/client/team-template-dialog.js'), 'utf8')
  assert.match(dialog, /variant: 'modal'/u)
  assert.match(dialog, /portal: true/u)
  assert.match(dialog, /focusTrap: true/u)
  assert.match(dialog, /teamTemplatePrompt\(template, \{ mainBotName: mainBot\?\.name \}\)/u)
  assert.match(dialog, /actions\.send\(mainBotId, prompt\)/u)
})
