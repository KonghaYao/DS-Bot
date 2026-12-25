import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { makeStatefulReact } from './stateful-react.js'
import { TEAM_TEMPLATES, teamTemplateOf, teamTemplatePrompt, workflowText } from '../src/shared/team-templates.js'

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
  factory: ['项目负责人', '产品经理', '系统架构师', '前端工程师', '后端工程师', '代码审查员', '测试工程师', '运维工程师'],
  'auto-benchmark': ['项目负责人', '研究员', '评测设计师', '数据工程师', '实验执行员（多名）', '数据分析师', '独立评审员', '报告撰写员'],
  'bug-finder': ['项目负责人', '产品探索员', '用户模拟员（多名）', '边界测试员', '缺陷复现员', '故障分析师', '质量评审员', '报告撰写员'],
  'auto-designer': ['项目负责人', '创意总监', '设计研究员', '设计师甲', '设计师乙', '设计师丙', '体验评审员', '美术总监', '主创设计师', '前端工程师'],
  'startup-squad': ['Chief', 'Explorer', 'Coder', 'Designer', 'Growth', 'Deploy'],
  'product-studio': ['Chief', 'Product', 'Explorer', 'Designer', 'Coder', 'Deploy'],
  'content-growth': ['Chief', 'Explorer', 'Writer', 'Editor', 'Designer', 'Growth'],
  'research-lab': ['Chief', 'Explorer', 'Analyst', 'Coder', 'Reviewer'],
  'agency-delivery': ['Chief', 'Account', 'Explorer', 'Designer', 'Coder', 'Deploy'],
}

const newTemplates = [
  { id: 'factory', name: 'Factory', nameZh: '软件工厂', collaboration: '专业分工、并行开发、独立验收、反馈返工', multi: [] },
  { id: 'auto-benchmark', name: 'Auto Benchmark', nameZh: '自动评测', collaboration: '实验设计、并行执行、独立质疑、补充验证', multi: ['实验执行员（多名）'] },
  { id: 'bug-finder', name: 'Bug Finder', nameZh: '自主缺陷探索', collaboration: '分布式探索、信息共享、独立复现、交叉验证', multi: ['用户模拟员（多名）'] },
  { id: 'auto-designer', name: 'Auto Designer', nameZh: '自动设计', collaboration: '独立创作、多方案竞争、多维评审、迭代融合', multi: [] },
]

const stageOf = (template, title) => template.workflow.stages.find(step => step.title === title)
const nextTitles = (template, title) => {
  const step = stageOf(template, title)
  assert.ok(step, `${template.id}: missing stage ${title}`)
  return step.next.map(id => template.workflow.stages.find(item => item.id === id)?.title)
}

test('the team template catalog leads with four strict-workflow English-named teams and keeps the five old templates', () => {
  assert.deepEqual(TEAM_TEMPLATES.map(template => template.id), [
    'factory', 'auto-benchmark', 'bug-finder', 'auto-designer',
    'startup-squad', 'product-studio', 'content-growth', 'research-lab', 'agency-delivery',
  ])
  for (const template of TEAM_TEMPLATES) {
    assert.ok(template.name && template.tagline && template.description && template.playbook, template.id)
    assert.deepEqual(template.roles.map(role => role.name), expectedRoles[template.id], template.id)
    assert.equal(template.badge, template.id === 'factory', `${template.id}: only Factory is basic`)
    for (const role of template.roles) {
      assert.ok(role.name && role.name.length <= 24, `${template.id}:${role.name}`)
      assert.ok(role.role && role.role.length <= 30, `${template.id}:${role.name}`)
      assert.ok(role.instructions.includes('工作方式'), `${template.id}:${role.name} needs working style`)
      assert.ok(role.instructions.includes('边界'), `${template.id}:${role.name} needs boundaries`)
      assert.ok(/产出|交付/.test(role.instructions), `${template.id}:${role.name} needs deliverables/evidence`)
    }
  }
  for (const expected of newTemplates) {
    const template = teamTemplateOf(expected.id)
    assert.equal(template.name, expected.name)
    assert.equal(template.nameZh, expected.nameZh)
    assert.equal(template.collaboration, expected.collaboration)
    assert.ok(template.deliverable, `${template.id} needs final deliverables`)
    assert.ok(template.workflow && Array.isArray(template.workflow.stages) && template.workflow.stages.length > 0)
    assert.deepEqual(template.stages, template.workflow.stages, `${template.id} exposes stages alias`)
    assert.ok(template.workflow.legend.some(item => /蓝色：职位/.test(item.label)))
    assert.ok(template.workflow.legend.some(item => /白色：执行任务/.test(item.label)))
    assert.ok(template.workflow.legend.some(item => /红色：反馈与返工/.test(item.label)))
    assert.ok(template.workflow.legend.some(item => /绿色：最终交付/.test(item.label)))
    const ids = new Set(template.workflow.stages.map(step => step.id))
    assert.equal(ids.size, template.workflow.stages.length, `${template.id} stage ids unique`)
    const owners = new Set(template.roles.map(role => role.name))
    const kinds = new Set(template.workflow.stages.map(step => step.kind))
    assert.ok(kinds.has('task') && kinds.has('feedback') && kinds.has('delivery'), template.id)
    for (const step of template.workflow.stages) {
      assert.ok(ids.has(step.id))
      assert.ok(['task', 'feedback', 'delivery'].includes(step.kind), `${template.id}:${step.id}`)
      assert.equal(step.actor, step.owner)
      assert.equal(step.action, step.title)
      assert.ok(owners.has(step.owner), `${template.id}:${step.id} owner ${step.owner} is a role`)
      assert.ok(Array.isArray(step.next))
      for (const nextId of step.next) assert.ok(ids.has(nextId), `${template.id}:${step.id} next ${nextId}`)
      if (step.kind === 'feedback') {
        assert.ok(step.loop && ids.has(step.loop), `${template.id}:${step.id} feedback loops back to a step`)
      }
      if (step.loop) assert.ok(ids.has(step.loop), `${template.id}:${step.id} loop target`)
    }
    assert.ok(template.workflow.stages.some(step => step.next.length > 1), `${template.id} has a parallel branch`)
    for (const role of template.roles) {
      if (expected.multi.includes(role.name)) assert.ok(role.multiple >= 2, `${template.id}:${role.name} must create multiple`)
    }
    for (const role of template.roles) {
      assert.ok(role.instructions.includes('岗位职责'), `${template.id}:${role.name} duties`)
      assert.ok(role.instructions.includes('流程位置与上游交接'), `${template.id}:${role.name} upstream handoff`)
      assert.ok(role.instructions.includes('产出与下游交接'), `${template.id}:${role.name} downstream handoff`)
      assert.ok(role.instructions.includes('验收与返工'), `${template.id}:${role.name} acceptance/rework`)
      assert.ok(role.instructions.includes('边界'), `${template.id}:${role.name} boundaries`)
    }
  }
  assert.equal(teamTemplateOf('startup-squad').name, '创业小队')
  assert.throws(() => teamTemplateOf('missing'), /Unknown team template/u)
  for (const old of TEAM_TEMPLATES.slice(4)) {
    assert.equal(old.workflow, undefined, `${old.id} keeps its legacy playbook`)
    assert.ok(old.roles.some(role => role.name === 'Chief'), `${old.id} still has Chief`)
  }
})

test('the four strict workflows encode every stage, parallel branch, feedback loop and delivery', () => {
  const factory = teamTemplateOf('factory')
  for (const title of ['接收需求', '需求分析', '制定验收标准', '架构设计与拆解', '前端开发', '后端开发', '代码审查', '功能与集成测试', '构建应用', '部署与验证', '发布版本', '交付软件']) {
    assert.ok(stageOf(factory, title), `factory stage ${title}`)
  }
  assert.deepEqual(nextTitles(factory, '架构设计与拆解'), ['前端开发', '后端开发'])
  assert.deepEqual(nextTitles(factory, '前端开发'), ['代码审查'])
  assert.deepEqual(nextTitles(factory, '后端开发'), ['代码审查'])
  assert.deepEqual(nextTitles(factory, '代码审查'), ['提出修改意见', '功能与集成测试'])
  assert.deepEqual(nextTitles(factory, '提出修改意见'), ['重新分配任务'])
  assert.deepEqual(nextTitles(factory, '重新分配任务'), ['架构设计与拆解'])
  assert.deepEqual(nextTitles(factory, '功能与集成测试'), ['提交缺陷', '构建应用'])
  assert.deepEqual(nextTitles(factory, '提交缺陷'), ['提出修改意见'])
  assert.deepEqual(nextTitles(factory, '构建应用'), ['部署与验证'])
  assert.deepEqual(nextTitles(factory, '部署与验证'), ['发布版本'])
  assert.deepEqual(nextTitles(factory, '发布版本'), ['交付软件'])
  assert.equal(stageOf(factory, '交付软件').kind, 'delivery')
  assert.equal(stageOf(factory, '代码审查').owner, '代码审查员')
  assert.equal(stageOf(factory, '功能与集成测试').owner, '测试工程师')

  const bench = teamTemplateOf('auto-benchmark')
  assert.deepEqual(nextTitles(bench, '质检与冻结'), ['运行实验组', '运行对照组'])
  assert.deepEqual(nextTitles(bench, '运行实验组'), ['统计分析'])
  assert.deepEqual(nextTitles(bench, '运行对照组'), ['统计分析'])
  assert.deepEqual(nextTitles(bench, '审查实验结论'), ['提出补充实验', '整理实验数据'])
  assert.deepEqual(nextTitles(bench, '提出补充实验'), ['修订实验方案'])
  assert.deepEqual(nextTitles(bench, '修订实验方案'), ['设计评测指标'])
  assert.deepEqual(nextTitles(bench, '归档实验'), ['交付评测结果'])
  assert.equal(stageOf(bench, '交付评测结果').kind, 'delivery')

  const bug = teamTemplateOf('bug-finder')
  assert.deepEqual(nextTitles(bug, '建立功能地图'), ['模拟用户行为', '测试异常状态'])
  assert.deepEqual(nextTitles(bug, '模拟用户行为'), ['探索业务流程'])
  assert.deepEqual(nextTitles(bug, '探索业务流程'), ['独立复现缺陷'])
  assert.deepEqual(nextTitles(bug, '测试异常状态'), ['探索边界条件'])
  assert.deepEqual(nextTitles(bug, '探索边界条件'), ['独立复现缺陷'])
  assert.deepEqual(nextTitles(bug, '独立复现缺陷'), ['记录未复现问题', '分析运行日志'])
  assert.deepEqual(nextTitles(bug, '记录未复现问题'), ['调整探索策略'])
  assert.deepEqual(nextTitles(bug, '调整探索策略'), ['探索产品功能'])
  assert.deepEqual(nextTitles(bug, '生成回归用例'), ['建立缺陷库'])
  assert.deepEqual(nextTitles(bug, '建立缺陷库'), ['交付缺陷报告'])
  assert.equal(stageOf(bug, '交付缺陷报告').kind, 'delivery')

  const designer = teamTemplateOf('auto-designer')
  assert.deepEqual(nextTitles(designer, '建立素材库'), ['独立设计方案甲', '独立设计方案乙', '独立设计方案丙'])
  for (const title of ['独立设计方案甲', '独立设计方案乙', '独立设计方案丙']) assert.deepEqual(nextTitles(designer, title), ['交互体验评审'])
  assert.deepEqual(nextTitles(designer, '模拟用户体验'), ['视觉评审与选优'])
  assert.deepEqual(nextTitles(designer, '视觉评审与选优'), ['提出修改意见', '融合优秀方案'])
  assert.deepEqual(nextTitles(designer, '提出修改意见'), ['修改设计'])
  assert.deepEqual(nextTitles(designer, '修改设计'), ['视觉评审与选优'])
  assert.deepEqual(nextTitles(designer, '生成前端工程'), ['交付设计成果'])
  assert.equal(stageOf(designer, '交付设计成果').kind, 'delivery')

  for (const template of newTemplates.map(item => teamTemplateOf(item.id))) {
    const text = workflowText(template)
    for (const step of template.workflow.stages) assert.ok(text.includes(step.title), `${template.id} workflowText has ${step.title}`)
    assert.match(text, /反馈与返工（红色）/)
    assert.match(text, /最终交付（绿色）/)
    assert.match(text, /返工回环 →/)
  }
})

test('teamTemplatePrompt carries the template, every role instruction, structured strict workflow and Chief build rules', () => {
  for (const template of TEAM_TEMPLATES) {
    const prompt = teamTemplatePrompt(template, { mainBotName: 'Chief' })
    assert.match(prompt, new RegExp(template.name, 'u'))
    if (template.nameZh) assert.match(prompt, new RegExp(template.nameZh, 'u'))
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
  for (const expected of newTemplates) {
    const template = teamTemplateOf(expected.id)
    const prompt = teamTemplatePrompt(template, { mainBotName: 'Chief' })
    assert.match(prompt, new RegExp(`模板名称：${expected.name} · ${expected.nameZh}`, 'u'))
    assert.ok(prompt.includes(`协作机制：${expected.collaboration}`))
    assert.ok(prompt.includes(`最终交付物：${template.deliverable}`))
    assert.match(prompt, /严格流程（结构化步骤/u)
    assert.match(prompt, /不得跳步、不得省略任何步骤、不得跳过反馈返工环节/u)
    assert.match(prompt, /feedback 步骤必须回到指定的步骤重做/u)
    assert.match(prompt, /每个步骤由 owner 角色执行，必须交接到 next 指定的下一角色并产出可核查证据/u)
    assert.match(prompt, /蓝色：职位/u)
    assert.match(prompt, /白色：执行任务/u)
    assert.match(prompt, /红色：反馈与返工/u)
    assert.match(prompt, /绿色：最终交付/u)
    assert.match(prompt, /本模板没有 Chief 角色/u)
    assert.match(prompt, /不要用你自己替代/u)
    assert.match(prompt, /不要声称 Chief 是模板成员/u)
    assert.match(prompt, /模板职位一律按中文职位名创建/u)
    assert.match(prompt, new RegExp(`section 统一使用英文团队名「${expected.name}」`, 'u'))
    assert.doesNotMatch(prompt, /模板里的 Chief 角色由你承担/u)
    assert.match(prompt, /不得省略任何步骤、并行分支或反馈返工回环/u)
    assert.match(prompt, /流程执行约定/u)
    for (const step of template.workflow.stages) {
      assert.ok(prompt.includes(step.title), `${template.id}: prompt includes stage ${step.title}`)
    }
    if (expected.multi.length > 0) {
      assert.match(prompt, /多名角色创建要求/u)
      for (const roleName of expected.multi) {
        const base = roleName.replace('（多名）', '')
        assert.ok(prompt.includes(`${base} 1`), `${template.id}: prompt includes ${base} 1`)
        assert.ok(prompt.includes(`${base} 2`), `${template.id}: prompt includes ${base} 2`)
        assert.match(prompt, new RegExp(`${roleName}需至少创建 2 个独立 Bot`, 'u'))
      }
    } else {
      assert.doesNotMatch(prompt, /多名角色创建要求/u, `${template.id} has no multi role`)
    }
  }
  const old = teamTemplateOf('startup-squad')
  const named = teamTemplatePrompt(old, { mainBotName: 'Chief' })
  assert.match(named, /你是 Chief（主 Bot \/ Chief）/u)
  assert.match(named, /模板里的 Chief 角色由你承担/u)
  assert.doesNotMatch(named, /本模板没有 Chief 角色/u)
  assert.doesNotMatch(named, /严格流程（结构化步骤/u)
  const custom = teamTemplatePrompt(old, { mainBotName: 'Boss' })
  assert.match(custom, /你是 Boss（主 Bot \/ Chief）/u)
  assert.throws(() => teamTemplatePrompt(null), /Unknown team template/u)
})

test('the lazy dialog lists all nine templates, shows roles, collaboration and flow summaries, and sends the prompt to the Main Bot', async () => {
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
  const textOf = (node) => {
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
  assert.equal(cards(tree).length, 9)
  const fullText = textOf(tree)
  for (const expected of newTemplates) {
    assert.match(fullText, new RegExp(`${expected.name} · ${expected.nameZh}`, 'u'))
    assert.match(fullText, new RegExp(expected.collaboration, 'u'))
    assert.match(fullText, new RegExp(teamTemplateOf(expected.id).workflow.summary.slice(0, 12), 'u'))
  }
  for (const name of ['Factory', '软件工厂', 'Auto Benchmark', '自动评测', 'Bug Finder', '自主缺陷探索', 'Auto Designer', '自动设计', '创业小队', '产品工作室', '内容增长工作室', '研究实验室', '客户交付工作室']) {
    assert.match(fullText, new RegExp(name, 'u'))
  }
  const chips = walk(tree, node => node.props?.className === 'bt-team-tpl-role')
  for (const expected of newTemplates) {
    for (const roleName of expectedRoles[expected.id]) {
      assert.ok(chips.some(chip => textOf(chip) === roleName), `dialog chip ${roleName}`)
    }
  }
  assert.ok(chips.some(chip => chip.props['data-multiple'] === 2 && textOf(chip) === '实验执行员（多名）'))
  assert.ok(chips.some(chip => chip.props['data-multiple'] === 2 && textOf(chip) === '用户模拟员（多名）'))
  const flowNodes = walk(tree, node => node.props?.className === 'bt-team-tpl-flow')
  assert.equal(flowNodes.length, 4)
  for (const expected of newTemplates) {
    const template = teamTemplateOf(expected.id)
    const flow = flowNodes.find(node => textOf(node).includes(template.workflow.summary))
    assert.ok(flow, `${template.id} flow summary`)
    assert.match(flow.props.title, /提出修改意见|提出补充实验|记录未复现问题/u)
    assert.match(flow.props.title, /交付/u)
  }
  assert.equal(walk(tree, node => node.props?.className === 'bt-team-tpl-badge').length, 1, 'only Factory has the basic badge')
  assert.match(textOf(tree), /Chief.*Explorer.*Coder/s)
  assert.match(textOf(tree), /Basic/)
  assert.match(textOf(tree), /Collaboration: 专业分工、并行开发、独立验收、反馈返工/u)
  assert.match(textOf(tree), /Workflow: 接收需求 → 需求分析/u)

  const first = cards(tree)[0]
  first.props.onClick()
  cards(treeOf())[1].props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(sent.length, 1, 'clicking during busy does not send twice')
  assert.equal(sent[0][0], 'chief')
  assert.match(sent[0][1], /Factory · 软件工厂/u)
  assert.match(sent[0][1], /- 项目负责人（目标管理 \/ 资源协调 \/ 交付）/u)
  assert.match(sent[0][1], /严格流程（结构化步骤/u)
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
  assert.equal(cards(tree).length, 9, 'dialog can be rendered again after closing')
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
    assert.equal(cards.length, 9, 'clicking the entry loads and opens the lazy dialog')
    cards[0].props.onClick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(sent.length, 1)
    assert.equal(sent[0][0], 'chief')
    assert.match(sent[0][1], /Factory · 软件工厂/u)
    assert.match(sent[0][1], /严格流程（结构化步骤/u)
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
  assert.match(css, /\.bt-team-tpl-collab\{[^}]*color:var\(--bt-ink-2\)/)
  assert.match(css, /\.bt-team-tpl-flow\{[^}]*color:var\(--bt-ink-3\)/)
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
  assert.match(dialog, /workflowText\(template\)/u)
})
