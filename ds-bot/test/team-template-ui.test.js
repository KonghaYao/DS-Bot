import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { makeStatefulReact } from './stateful-react.js'
import { TEAM_TEMPLATES, teamNameOf, teamTemplateOf, teamTemplatePrompt, workflowText } from '../src/shared/team-templates.js'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const bundle = await build({
  stdin: {
    contents: "export { NewTeamDialog, TEAM_TEMPLATE_DIALOG_CSS } from './src/client/team-template-dialog.js'\nexport { TeamTemplateGraph, templateGraph } from './src/client/team-template-graph.js'",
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
  { id: 'factory', name: '软件工厂', emoji: '🏭', collaboration: '专业分工、并行开发、独立验收、反馈返工', multi: [] },
  { id: 'auto-benchmark', name: '自动评测', emoji: '🧪', collaboration: '实验设计、并行执行、独立质疑、补充验证', multi: ['实验执行员（多名）'] },
  { id: 'bug-finder', name: '自主缺陷探索', emoji: '🐞', collaboration: '分布式探索、信息共享、独立复现、交叉验证', multi: ['用户模拟员（多名）'] },
  { id: 'auto-designer', name: '自动设计', emoji: '🎨', collaboration: '独立创作、多方案竞争、多维评审、迭代融合', multi: [] },
]

const expectedEmoji = {
  factory: '🏭',
  'auto-benchmark': '🧪',
  'bug-finder': '🐞',
  'auto-designer': '🎨',
  'startup-squad': '🚀',
  'product-studio': '🎯',
  'content-growth': '📣',
  'research-lab': '🔬',
  'agency-delivery': '🤝',
}

const stageOf = (template, title) => template.workflow.stages.find(step => step.title === title)
const nextTitles = (template, title) => {
  const step = stageOf(template, title)
  assert.ok(step, `${template.id}: missing stage ${title}`)
  return step.next.map(id => template.workflow.stages.find(item => item.id === id)?.title)
}

const walk = (node, match, out = []) => {
  if (Array.isArray(node)) { for (const child of node) walk(child, match, out); return out }
  if (!node || typeof node !== 'object') return out
  if (match(node)) out.push(node)
  walk(node.children ?? node.props?.children, match, out)
  return out
}
const hasClass = (node, name) => String(node?.props?.className ?? '').split(/\s+/).includes(name)
const tick = () => new Promise(resolve => setImmediate(resolve))
const mockDocument = () => {
  const created = []
  const appended = []
  return {
    created,
    appended,
    document: {
      body: {},
      documentElement: { addEventListener() {}, removeEventListener() {}, style: {} },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      createElement(tag) {
        const style = { tag, dataset: {}, textContent: '', removed: false, remove() { style.removed = true } }
        created.push(style)
        return style
      },
      head: { appendChild(node) { appended.push(node) } },
    },
  }
}
const mountDialog = () => {
  const runtime = makeStatefulReact()
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, id => (
    id === 'react' ? runtime.React : id === 'react-dom' ? { createPortal: node => node } : {})
  )
  const { NewTeamDialog, TEAM_TEMPLATE_DIALOG_CSS, templateGraph } = mod.exports
  return { runtime, NewTeamDialog, TEAM_TEMPLATE_DIALOG_CSS, templateGraph }
}

test('the catalog leads with four Chinese strict-workflow templates and keeps the five legacy templates', () => {
  assert.deepEqual(TEAM_TEMPLATES.map(template => template.id), [
    'factory', 'auto-benchmark', 'bug-finder', 'auto-designer',
    'startup-squad', 'product-studio', 'content-growth', 'research-lab', 'agency-delivery',
  ])
  const emojis = new Set()
  const displayNames = new Set()
  for (const template of TEAM_TEMPLATES) {
    assert.ok(template.name && template.tagline && template.description && template.playbook, template.id)
    assert.match(template.name, /^[\u4e00-\u9fff]+$/u, `${template.id}: template name is Chinese`)
    assert.equal(template.emoji, expectedEmoji[template.id], `${template.id}: leading emoji`)
    assert.match(template.emoji, /^\p{Extended_Pictographic}\uFE0F?$/u, `${template.id}: emoji is a single pictograph`)
    assert.equal(emojis.has(template.emoji), false, `${template.id}: emoji is unique`)
    emojis.add(template.emoji)
    const displayName = teamNameOf(template)
    assert.equal(displayName, `${template.emoji} ${template.name}`)
    assert.ok(displayName.startsWith(`${template.emoji} `), `${template.id}: display name starts with emoji`)
    assert.equal(displayNames.has(displayName), false, `${template.id}: display name is unique`)
    displayNames.add(displayName)
    assert.equal('nameZh' in template, false, `${template.id}: no separate English subtitle field`)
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
  const serialized = JSON.stringify(TEAM_TEMPLATES)
  assert.doesNotMatch(serialized, /Factory|Auto Benchmark|Bug Finder|Auto Designer/u, 'no English team names remain in templates or role instructions')
  assert.equal(emojis.size, 9, 'all nine templates have a unique emoji')
  assert.equal(teamTemplateOf('factory').name, '软件工厂')
  assert.equal(teamTemplateOf('factory').emoji, '🏭')
  assert.equal(teamNameOf(teamTemplateOf('factory')), '🏭 软件工厂')
  assert.equal(teamNameOf(null), '')
  assert.equal(teamNameOf({ name: 'No emoji' }), 'No emoji')
  assert.equal(teamTemplateOf('software-factory'), teamTemplateOf('factory'), 'legacy software-factory alias resolves to 软件工厂')
  for (const expected of newTemplates) {
    const template = teamTemplateOf(expected.id)
    assert.equal(template.name, expected.name)
    assert.equal(template.emoji, expected.emoji)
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
      if (step.kind === 'feedback') assert.ok(step.loop && ids.has(step.loop), `${template.id}:${step.id} feedback loops back to a step`)
      if (step.loop) assert.ok(ids.has(step.loop), `${template.id}:${step.id} loop target`)
    }
    assert.ok(template.workflow.stages.some(step => step.next.length > 1), `${template.id} has a parallel branch`)
    for (const role of template.roles) {
      if (expected.multi.includes(role.name)) assert.ok(role.multiple >= 2, `${template.id}:${role.name} must create multiple`)
      assert.ok(role.instructions.includes('岗位职责'), `${template.id}:${role.name} duties`)
      assert.ok(role.instructions.includes('流程位置与上游交接'), `${template.id}:${role.name} upstream handoff`)
      assert.ok(role.instructions.includes('产出与下游交接'), `${template.id}:${role.name} downstream handoff`)
      assert.ok(role.instructions.includes('验收与返工'), `${template.id}:${role.name} acceptance/rework`)
      assert.ok(role.instructions.includes('边界'), `${template.id}:${role.name} boundaries`)
      assert.ok(!/Factory|Auto Benchmark|Bug Finder|Auto Designer/u.test(role.instructions), `${template.id}:${role.name} uses Chinese team name`)
    }
  }
  for (const old of TEAM_TEMPLATES.slice(4)) {
    assert.equal(old.workflow, undefined, `${old.id} keeps its legacy playbook`)
    assert.ok(old.roles.some(role => role.name === 'Chief'), `${old.id} still has Chief`)
  }
  assert.throws(() => teamTemplateOf('missing'), /Unknown team template/u)
})

test('the four strict workflows encode every stage, parallel branch, feedback loop and delivery', () => {
  const factory = teamTemplateOf('factory')
  for (const title of ['接收需求', '需求分析', '制定验收标准', '架构设计与拆解', '前端开发', '后端开发', '代码审查', '功能与集成测试', '构建应用', '部署与验证', '发布版本', '交付软件']) {
    assert.ok(stageOf(factory, title), `factory stage ${title}`)
  }
  assert.deepEqual(nextTitles(factory, '架构设计与拆解'), ['前端开发', '后端开发'])
  assert.deepEqual(nextTitles(factory, '代码审查'), ['提出修改意见', '功能与集成测试'])
  assert.deepEqual(nextTitles(factory, '提出修改意见'), ['重新分配任务'])
  assert.deepEqual(nextTitles(factory, '重新分配任务'), ['架构设计与拆解'])
  assert.deepEqual(nextTitles(factory, '功能与集成测试'), ['提交缺陷', '构建应用'])
  assert.deepEqual(nextTitles(factory, '提交缺陷'), ['提出修改意见'])
  assert.deepEqual(nextTitles(factory, '发布版本'), ['交付软件'])
  assert.equal(stageOf(factory, '交付软件').kind, 'delivery')

  const bench = teamTemplateOf('auto-benchmark')
  assert.deepEqual(nextTitles(bench, '质检与冻结'), ['运行实验组', '运行对照组'])
  assert.deepEqual(nextTitles(bench, '审查实验结论'), ['提出补充实验', '整理实验数据'])
  assert.deepEqual(nextTitles(bench, '提出补充实验'), ['修订实验方案'])
  assert.deepEqual(nextTitles(bench, '修订实验方案'), ['设计评测指标'])
  assert.deepEqual(nextTitles(bench, '归档实验'), ['交付评测结果'])
  assert.equal(stageOf(bench, '交付评测结果').kind, 'delivery')

  const bug = teamTemplateOf('bug-finder')
  assert.deepEqual(nextTitles(bug, '建立功能地图'), ['模拟用户行为', '测试异常状态'])
  assert.deepEqual(nextTitles(bug, '探索业务流程'), ['独立复现缺陷'])
  assert.deepEqual(nextTitles(bug, '探索边界条件'), ['独立复现缺陷'])
  assert.deepEqual(nextTitles(bug, '独立复现缺陷'), ['记录未复现问题', '分析运行日志'])
  assert.deepEqual(nextTitles(bug, '记录未复现问题'), ['调整探索策略'])
  assert.deepEqual(nextTitles(bug, '调整探索策略'), ['探索产品功能'])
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

test('teamTemplatePrompt carries Chinese names, every role instruction, structured workflow and Chief build rules', () => {
  for (const template of TEAM_TEMPLATES) {
    const prompt = teamTemplatePrompt(template, { mainBotName: 'Chief' })
    const displayName = teamNameOf(template)
    assert.match(prompt, new RegExp(template.name, 'u'))
    assert.ok(prompt.includes(`用户选择了团队模板「${displayName}」（id: ${template.id}）`), `${template.id}: prompt title uses emoji display name`)
    assert.ok(prompt.includes(`模板名称：${displayName}`), `${template.id}: prompt template name uses emoji display name`)
    assert.ok(prompt.includes(`设置 section 为「${displayName}」`), `${template.id}: section uses emoji display name`)
    assert.ok(prompt.includes(`分组名「${displayName}」`), `${template.id}: group name uses emoji display name`)
    assert.ok(prompt.includes(`团队名/分组必须保留模板 emoji 前缀「${displayName}」`), `${template.id}: adjusted team keeps emoji prefix`)
    assert.match(prompt, /团队名（section）以模板 emoji 开头/u, `${template.id}: prompt reminds about emoji section prefix`)
    assert.ok(prompt.includes('以保持侧栏的视觉隔离'))
    assert.ok(prompt.includes('不要改已有其他 Bot 或 section 的名称'))
    assert.ok(prompt.includes('即使按用户需求调整团队名/分组，也要保留该 emoji 前缀'))
    assert.match(prompt, new RegExp(template.tagline, 'u'))
    assert.match(prompt, new RegExp(template.playbook.slice(0, 16), 'u'))
    assert.ok(prompt.includes(`- ${template.roles[0].name}（${template.roles[0].role}）`))
    for (const role of template.roles) {
      assert.match(prompt, new RegExp(`- ${role.name}（${role.role}）`, 'u'))
      assert.ok(prompt.includes(role.instructions), `${template.id}:${role.name} instructions in prompt`)
    }
    for (const required of ['list_bots', 'create_bot', 'update_bot', '不要删除任何 Bot', '不要改动与模板无关的 Bot', '不要自动唤醒成员', 'section', `「${displayName}」`, '复用']) {
      assert.ok(prompt.includes(required), `${template.id}: prompt must mention ${required}`)
    }
    assert.match(prompt, /请按以下要求执行：\n1\. 强制先询问用户/u)
    assert.match(prompt, /必须先调用 ask_user/u)
    assert.match(prompt, /是否需要根据你的具体需求对模板进行调整（角色、职责\/instructions、人数、流程步骤、团队名\/分组等）/u)
    assert.match(prompt, /无需调整，直接创建/u)
    assert.match(prompt, /需要调整/u)
    assert.match(prompt, /未得到用户回答前不得调用 list_bots 查看现有团队，也不得调整、创建或修改任何 Bot/u)
    assert.match(prompt, /不得跳过询问直接按模板创建/u)
    assert.match(prompt, /按需求调整角色、职责\/instructions、人数、流程步骤、团队名\/分组后再执行第 2–6 步（创建\/调整团队）并汇报/u)
    assert.ok(prompt.indexOf('ask_user') < prompt.indexOf('list_bots'), `${template.id}: ask_user must come before list_bots`)
    assert.match(prompt, /在用户确认无需调整或按需求完成调整后，先调用 list_bots 查看现有团队/u)
    assert.match(prompt, /缺少的角色用 create_bot 创建/u)
    assert.match(prompt, /用户决策/u)
    assert.doesNotMatch(prompt, /Factory|Auto Benchmark|Bug Finder|Auto Designer|英文团队名/u, `${template.id}: prompt uses Chinese team name`)
  }
  for (const expected of newTemplates) {
    const template = teamTemplateOf(expected.id)
    const prompt = teamTemplatePrompt(template, { mainBotName: 'Chief' })
    assert.ok(prompt.includes(`模板名称：${teamNameOf(template)}`))
    assert.ok(prompt.includes(`协作机制：${expected.collaboration}`))
    assert.ok(prompt.includes(`最终交付物：${template.deliverable}`))
    assert.match(prompt, /严格流程（结构化步骤/u)
    assert.match(prompt, /不得跳步、不得省略任何步骤、不得跳过反馈返工环节/u)
    assert.match(prompt, /feedback 步骤必须回到指定的步骤重做/u)
    assert.match(prompt, /每个步骤由 owner 角色执行，必须交接到 next 指定的下一角色并产出可核查证据/u)
    for (const legend of ['蓝色：职位', '白色：执行任务', '红色：反馈与返工', '绿色：最终交付']) assert.ok(prompt.includes(legend), `${template.id}: legend ${legend}`)
    assert.match(prompt, /本模板没有 Chief 角色/u)
    assert.match(prompt, /不要用你自己替代/u)
    assert.match(prompt, /不要声称 Chief 是模板成员/u)
    assert.match(prompt, /模板职位一律按中文职位名创建/u)
    assert.ok(prompt.includes(`section 统一使用中文团队名「${teamNameOf(template)}」`))
    assert.doesNotMatch(prompt, /模板里的 Chief 角色由你承担/u)
    assert.match(prompt, /不得省略任何步骤、并行分支或反馈返工回环/u)
    assert.match(prompt, /流程执行约定/u)
    for (const step of template.workflow.stages) assert.ok(prompt.includes(step.title), `${template.id}: prompt includes stage ${step.title}`)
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
  for (const legacy of TEAM_TEMPLATES.slice(4)) {
    const prompt = teamTemplatePrompt(legacy, { mainBotName: 'Chief' })
    const displayName = teamNameOf(legacy)
    assert.ok(prompt.includes(`模板名称：${displayName}`), `${legacy.id}: legacy prompt uses emoji display name`)
    assert.ok(prompt.includes(`section 为「${displayName}」`), `${legacy.id}: legacy section uses emoji display name`)
    assert.ok(prompt.includes(`「${legacy.name}」团队的`), `${legacy.id}: role instructions keep the pure Chinese team name`)
    assert.doesNotMatch(prompt, /section 统一使用中文团队名/u, `${legacy.id}: legacy templates keep the plain playbook prompt`)
  }
  const old = teamTemplateOf('startup-squad')
  const named = teamTemplatePrompt(old, { mainBotName: 'Chief' })
  assert.match(named, /你是 Chief（主 Bot \/ Chief）/u)
  assert.match(named, /模板里的 Chief 角色由你承担/u)
  assert.match(named, /section 为「🚀 创业小队」/u)
  assert.doesNotMatch(named, /本模板没有 Chief 角色/u)
  assert.doesNotMatch(named, /严格流程（结构化步骤/u)
  const custom = teamTemplatePrompt(old, { mainBotName: 'Boss' })
  assert.match(custom, /你是 Boss（主 Bot \/ Chief）/u)
  assert.throws(() => teamTemplatePrompt(null), /Unknown team template/u)
})

test('templateGraph models workflow nodes, next/loop edges, parallel branches and legacy fallbacks', () => {
  const { templateGraph } = mountDialog()
  for (const expected of newTemplates) {
    const template = teamTemplateOf(expected.id)
    const model = templateGraph(template)
    assert.equal(model.kind, 'workflow')
    assert.equal(model.nodes.length, template.workflow.stages.length)
    assert.equal(model.roles.length, template.roles.length)
    assert.equal(model.legend.length, 4)
    assert.ok(model.nodes.some(node => node.kind === 'task'))
    assert.ok(model.nodes.some(node => node.kind === 'feedback'))
    assert.ok(model.nodes.some(node => node.kind === 'delivery'))
    assert.ok(model.nodes.some(node => /负责：/u.test(node.tooltip)))
    const byFrom = new Map()
    for (const edge of model.edges) {
      if (!byFrom.has(edge.from)) byFrom.set(edge.from, [])
      byFrom.get(edge.from).push(edge)
    }
    assert.ok([...byFrom.values()].some(list => list.length > 1), `${template.id} branches in graph`)
    assert.ok(model.edges.some(edge => edge.kind === 'next'))
    assert.ok(model.edges.some(edge => edge.kind === 'loop' && edge.tone === 'feedback'))
    for (const step of template.workflow.stages) {
      if (step.loop) {
        assert.ok(model.edges.some(edge => edge.from === step.id && edge.to === step.loop && edge.kind === 'loop'), `${template.id}:${step.id} loop edge`)
      }
    }
    for (const node of model.nodes) {
      assert.ok(node.x >= 0 && node.y >= 0, `${template.id}:${node.id} inside canvas`)
      assert.ok(node.x + node.w <= model.width, `${template.id}:${node.id} width fits`)
      assert.ok(node.y + node.h <= model.height, `${template.id}:${node.id} height fits`)
      assert.match(node.title, /[\u4e00-\u9fff]/u, `${template.id}:${node.id} Chinese node text`)
    }
  }
  for (const id of ['startup-squad', 'product-studio', 'content-growth', 'research-lab', 'agency-delivery']) {
    const template = teamTemplateOf(id)
    const model = templateGraph(template)
    assert.equal(model.kind, 'fallback')
    assert.equal(model.nodes.length, template.roles.length)
    assert.ok(model.nodes.every(node => node.kind === 'role'))
    assert.equal(model.edges.length, template.roles.length - 1)
    assert.ok(model.edges.every(edge => edge.kind === 'org'))
    assert.deepEqual(model.legend.map(item => item.kind), ['role', 'org'])
    assert.equal(model.roles.length, 0)
    for (const node of model.nodes) {
      assert.match(node.title, /[\u4e00-\u9fff]/u, `${id}: fallback node title is Chinese`)
      assert.ok(node.tooltip.includes('你是「'), `${id}: fallback node tooltip has role instructions`)
    }
  }
})

test('the lazy dialog selects templates without sending, previews the graph, and sends once from Apply', async () => {
  const { runtime, NewTeamDialog } = mountDialog()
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
  const items = tree => walk(tree, node => node.type === 'button' && hasClass(node, 'bt-team-tpl-item'))
  const preview = tree => walk(tree, node => hasClass(node, 'bt-team-tpl-preview'))[0]
  const applyOf = tree => walk(tree, node => node.type === 'button' && hasClass(node, 'bt-team-tpl-apply'))[0]

  let tree = treeOf()
  const shell = walk(tree, node => hasClass(node, 'bt-team-tpl-dialog'))[0]
  assert.ok(shell, 'renders the canonical Dialog shell')
  assert.equal(hasClass(shell, 'bt-ui-dialog-xl'), true, 'uses the xl Dialog size')
  assert.equal(shell.props['data-variant'], 'modal')
  assert.equal(items(tree).length, 9)
  assert.equal(items(tree)[0].props['aria-current'], 'true')
  assert.equal(items(tree)[0].props['aria-pressed'], true)
  assert.deepEqual(
    items(tree).map(item => textOfPreviewNode(walk(item, node => hasClass(node, 'bt-team-tpl-item-name'))[0])),
    TEAM_TEMPLATES.map(teamNameOf),
    'every template list item shows the emoji-prefixed team name',
  )
  assert.equal(textOfPreviewNode(walk(items(tree)[0], node => hasClass(node, 'bt-team-tpl-item-name'))[0]), '🏭 软件工厂')
  assert.equal(textOfPreviewNode(walk(preview(tree), node => hasClass(node, 'bt-team-tpl-name'))[0]), '🏭 软件工厂')
  assert.equal(preview(tree).props['aria-label'], '🏭 软件工厂')
  assert.equal(textOfPreviewNode(preview(tree)).includes('软件工厂'), true)
  assert.equal(sent.length, 0, 'default selection sends nothing')
  assert.equal(textOfPreviewNode(preview(tree)).includes('Factory'), false)
  const askHint = walk(tree, node => hasClass(node, 'bt-team-tpl-ask'))[0]
  assert.ok(askHint, 'preview explains that Chief asks before building')
  assert.match(textOfPreviewNode(askHint), /Chief will first ask whether you need to adjust the template/u)
  const previewRegions = walk(tree, node => hasClass(node, 'bt-team-tpl-preview'))
  assert.equal(previewRegions.length, 1)
  const graph = walk(tree, node => hasClass(node, 'bt-team-tpl-graph'))[0]
  assert.equal(graph.props['data-graph'], 'workflow')
  assert.equal(graph.props['aria-label'], 'Workflow graph', 'the graph has no separate template title of its own')
  const nodes = walk(graph, node => hasClass(node, 'bt-team-tpl-graph-node'))
  assert.equal(nodes.length, teamTemplateOf('factory').workflow.stages.length)
  assert.deepEqual([...new Set(nodes.map(node => node.props['data-kind']))].sort(), ['delivery', 'feedback', 'task'])
  assert.ok(nodes.every(node => node.props.title && /负责：/u.test(node.props.title)))
  const edges = walk(graph, node => node.tag === undefined && node.props?.['data-edge'] !== undefined)
  assert.ok(edges.some(edge => edge.props['data-edge'] === 'next'))
  assert.ok(edges.some(edge => edge.props['data-edge'] === 'loop' && edge.props['data-tone'] === 'feedback'))
  const edgeNodes = walk(graph, node => typeof node.type === 'string' && node.type === 'path' && node.props?.['data-edge'] !== undefined)
  assert.equal(edgeNodes.length, edges.length)
  assert.ok(edgeNodes.some(edge => edge.props['data-edge'] === 'next'))
  assert.ok(edgeNodes.some(edge => edge.props['data-edge'] === 'loop'))
  const legend = walk(graph, node => hasClass(node, 'bt-team-tpl-graph-legend-item'))
  assert.deepEqual(legend.map(node => textOfPreviewNode(node)), ['Blue: Roles', 'White: Tasks', 'Red: Feedback and rework', 'Green: Final delivery'])
  const graphRoles = walk(graph, node => hasClass(node, 'bt-team-tpl-graph-role'))
  assert.deepEqual(graphRoles.map(node => textOfPreviewNode(node)), expectedRoles.factory)
  assert.ok(graphRoles.every(node => node.props['data-kind'] === 'role'))

  items(tree)[1].props.onClick()
  tree = treeOf()
  assert.equal(sent.length, 0, 'selecting another template never sends')
  assert.equal(items(tree)[1].props['aria-current'], 'true')
  assert.equal(items(tree)[0].props['aria-current'], undefined)
  assert.equal(textOfPreviewNode(walk(items(tree)[1], node => hasClass(node, 'bt-team-tpl-item-name'))[0]), '🧪 自动评测')
  assert.equal(textOfPreviewNode(walk(preview(tree), node => hasClass(node, 'bt-team-tpl-name'))[0]), '🧪 自动评测')
  assert.equal(preview(tree).props['aria-label'], '🧪 自动评测')
  const autoPreview = textOfPreviewNode(preview(tree))
  assert.match(autoPreview, /🧪 自动评测/u)
  assert.doesNotMatch(autoPreview, /软件工厂/u)
  assert.match(autoPreview, /确定评测目标/u)
  assert.match(autoPreview, /交付评测结果/u)
  assert.match(autoPreview, /实验执行员 1|实验执行员（多名）/u)
  assert.equal(walk(preview(tree), node => node.props?.['data-graph'] === 'workflow').length, 1)
  assert.equal(walk(preview(tree), node => node.props?.['data-graph'] === 'workflow')[0].props['data-graph'], 'workflow')
  assert.ok(walk(preview(tree), node => hasClass(node, 'bt-team-tpl-graph-node')).length === teamTemplateOf('auto-benchmark').workflow.stages.length)
  const multiChip = walk(preview(tree), node => hasClass(node, 'bt-team-tpl-role') && node.props['data-multiple'] === 2)
  assert.ok(multiChip.some(node => textOfPreviewNode(node) === '实验执行员（多名）'))
  const flowNode = walk(preview(tree), node => hasClass(node, 'bt-team-tpl-flow'))[0]
  assert.match(flowNode.props.title, /提出补充实验/u)
  assert.match(flowNode.props.title, /交付评测结果/u)

  applyOf(tree).props.onClick()
  await tick()
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 'chief')
  assert.ok(sent[0][1].includes('模板名称：🧪 自动评测'))
  assert.match(sent[0][1], /- 项目负责人（评测目标 \/ 实验预算 \/ 结束条件）/u)
  assert.match(sent[0][1], /严格流程（结构化步骤/u)
  assert.match(sent[0][1], /必须先调用 ask_user/u)
  assert.match(sent[0][1], /未得到用户回答前不得调用 list_bots/u)
  assert.ok(sent[0][1].includes('section 统一使用中文团队名「🧪 自动评测」'))
  assert.doesNotMatch(sent[0][1], /Factory|Auto Benchmark|Bug Finder|Auto Designer/u)
  tree = treeOf()
  assert.match(textOfPreviewNode(tree), /Sending…/u)
  assert.ok(items(tree).every(item => item.props.disabled === true))
  assert.equal(applyOf(tree).props.disabled, true)
  items(tree)[0].props.onClick()
  applyOf(tree).props.onClick()
  await tick()
  assert.equal(sent.length, 1, 'clicking during busy does not send twice')
  release(true)
  await tick()
  assert.deepEqual(opened, ['chief'])
  assert.equal(closed, 1)
  runtime.unmount()
})

const textOfPreviewNode = node => {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOfPreviewNode).join('')
  return textOfPreviewNode(node.children ?? node.props?.children)
}

test('the dialog previews legacy templates with a role graph fallback', async () => {
  const { runtime, NewTeamDialog } = mountDialog()
  const sent = []
  const actions = { send: async (botId, prompt) => { sent.push([botId, prompt]); return true }, openSession() {} }
  const roster = { mainBotId: 'chief', mainBotIds: ['chief'], byId: { chief: { id: 'chief', name: 'Chief' } }, bots: [{ id: 'chief', name: 'Chief' }] }
  const treeOf = () => runtime.render(runtime.React.createElement(NewTeamDialog, { roster, actions, onClose: () => {} }))
  let tree = treeOf()
  const items = walk(tree, node => node.type === 'button' && hasClass(node, 'bt-team-tpl-item'))
  items[4].props.onClick()
  tree = treeOf()
  assert.equal(sent.length, 0)
  const preview = walk(tree, node => hasClass(node, 'bt-team-tpl-preview'))[0]
  assert.match(textOfPreviewNode(preview), /🚀 创业小队/u)
  assert.equal(preview.props['aria-label'], '🚀 创业小队')
  assert.equal(textOfPreviewNode(walk(preview, node => hasClass(node, 'bt-team-tpl-name'))[0]), '🚀 创业小队')
  assert.doesNotMatch(textOfPreviewNode(preview), /Factory|Auto Benchmark|Bug Finder|Auto Designer/u)
  const fallbackGraph = walk(preview, node => hasClass(node, 'bt-team-tpl-graph'))[0]
  assert.equal(fallbackGraph.props['data-graph'], 'fallback')
  const roleNodes = walk(fallbackGraph, node => hasClass(node, 'bt-team-tpl-graph-node'))
  assert.equal(roleNodes.length, teamTemplateOf('startup-squad').roles.length)
  assert.ok(roleNodes.every(node => node.props['data-kind'] === 'role'))
  assert.ok(roleNodes.every(node => /[\u4e00-\u9fff]/u.test(textOfPreviewNode(node))))
  assert.ok(roleNodes.some(node => /主 Bot \/ 团队协调/u.test(textOfPreviewNode(node))))
  const orgEdges = walk(fallbackGraph, node => hasClass(node, 'bt-team-tpl-graph-edge-org'))
  assert.equal(orgEdges.length, teamTemplateOf('startup-squad').roles.length - 1)
  const legend = walk(fallbackGraph, node => hasClass(node, 'bt-team-tpl-graph-legend-item'))
  assert.deepEqual(legend.map(node => textOfPreviewNode(node)), ['Blue: Roles', 'Lines: Handoffs'])
  const apply = walk(tree, node => node.type === 'button' && hasClass(node, 'bt-team-tpl-apply'))[0]
  apply.props.onClick()
  await tick()
  await tick()
  assert.equal(sent.length, 1)
  assert.ok(sent[0][1].includes('模板名称：🚀 创业小队'))
  assert.match(sent[0][1], /你是 Chief（主 Bot \/ Chief）/u)
  assert.match(sent[0][1], /必须先调用 ask_user/u)
  assert.match(sent[0][1], /无需调整，直接创建/u)
  runtime.unmount()
})

test('the dialog shows failures as an alert with explicit retry, and disables Apply without a Main Bot or in read-only', async () => {
  const { runtime, NewTeamDialog } = mountDialog()
  const roster = { mainBotId: 'chief', mainBotIds: ['chief'], byId: { chief: { id: 'chief', name: 'Chief' } }, bots: [{ id: 'chief', name: 'Chief' }] }
  let calls = 0
  const opened = []
  const actions = {
    send: async () => { calls += 1; if (calls === 1) throw new Error('Chief is offline') },
    openSession: id => opened.push(id),
  }
  const draw = (currentRoster = roster) => runtime.render(runtime.React.createElement(NewTeamDialog, { roster: currentRoster, actions, onClose: () => {} }))
  const applyOf = tree => walk(tree, node => node.type === 'button' && hasClass(node, 'bt-team-tpl-apply'))[0]
  let tree = draw()
  applyOf(tree).props.onClick()
  await tick()
  await tick()
  tree = draw()
  const alert = walk(tree, node => node.props?.role === 'alert')[0]
  assert.ok(alert, 'failure renders a role=alert')
  assert.match(textOfPreviewNode(alert), /Chief is offline/u)
  assert.equal(calls, 1, 'failure does not auto-retry')
  await tick()
  assert.equal(calls, 1, 'failure still waits for the user')
  assert.equal(applyOf(tree).props.disabled, false)
  const listItems = walk(tree, node => node.type === 'button' && hasClass(node, 'bt-team-tpl-item'))
  assert.ok(listItems.every(item => item.props.disabled === false))
  const retry = walk(tree, node => node.type === 'button' && textOfPreviewNode(node) === 'Try again')[0]
  assert.ok(retry)
  retry.props.onClick()
  await tick()
  await tick()
  assert.equal(calls, 2)
  assert.deepEqual(opened, ['chief'])

  runtime.unmount()
  const noMain = { ...roster, mainBotId: null, mainBotIds: [], byId: {}, bots: [] }
  tree = draw(noMain)
  assert.match(textOfPreviewNode(tree), /No Main Bot yet\. Set one in Bots first\./u)
  assert.equal(applyOf(tree).props.disabled, true)
  assert.ok(walk(tree, node => node.type === 'button' && hasClass(node, 'bt-team-tpl-item')).some(item => !item.props.disabled), 'the list still previews templates without a Main Bot')
  const before = calls
  applyOf(tree).props.onClick()
  await tick()
  assert.equal(calls, before, 'disabled Apply does not send')
  runtime.unmount()

  tree = draw({ ...roster, readOnly: 'Profile is read-only' })
  assert.match(textOfPreviewNode(tree), /Profile is read-only/u)
  assert.equal(applyOf(tree).props.disabled, true)
  applyOf(tree).props.onClick()
  await tick()
  assert.equal(calls, before, 'read-only Apply does not send')
  runtime.unmount()
})

test('the sidebar NewTeamEntry opens the lazy dialog, injects its styles and only sends after Apply', async () => {
  const prevDoc = globalThis.document
  const doc = mockDocument()
  globalThis.document = doc.document
  globalThis.window = { addEventListener() {}, removeEventListener() {}, innerWidth: 1280, innerHeight: 800 }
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
    let tree = draw()
    const entry = walk(tree, node => node.type === 'button' && hasClass(node, 'bt-newteam'))[0]
    assert.ok(entry, 'the sidebar entry renders')
    assert.equal(entry.props['aria-label'], 'New team')
    assert.match(textOfPreviewNode(entry), /New team/u)
    entry.props.onClick()
    await tick()
    tree = draw()
    const items = walk(tree, node => node.type === 'button' && hasClass(node, 'bt-team-tpl-item'))
    assert.equal(items.length, 9, 'clicking the entry loads and opens the lazy dialog')
    assert.equal(doc.appended.length, 1, 'the dialog injects its stylesheet through installStyles')
    assert.equal(doc.appended[0].dataset.dshBot, 'team-template-dialog')
    assert.match(doc.appended[0].textContent, /\.bt-team-tpl-split\{/u)
    assert.equal(sent.length, 0)
    items[1].props.onClick()
    tree = draw()
    assert.equal(sent.length, 0, 'selecting a template in the lazy dialog sends nothing')
    assert.match(textOfPreviewNode(walk(tree, node => hasClass(node, 'bt-team-tpl-preview'))[0]), /自动评测/u)
    const apply = walk(tree, node => node.type === 'button' && hasClass(node, 'bt-team-tpl-apply'))[0]
    apply.props.onClick()
    await tick()
    await tick()
    assert.equal(sent.length, 1)
    assert.equal(sent[0][0], 'chief')
    assert.ok(sent[0][1].includes('模板名称：🧪 自动评测'))
    assert.match(sent[0][1], /必须先调用 ask_user/u)
    assert.ok(sent[0][1].includes('section 统一使用中文团队名「🧪 自动评测」'))
    assert.doesNotMatch(sent[0][1], /Factory|Auto Benchmark|Bug Finder|Auto Designer/u)
    assert.deepEqual(opened, ['chief'])
    tree = draw()
    assert.ok(walk(tree, node => node.type === 'button' && hasClass(node, 'bt-newteam'))[0], 'closing the dialog brings back the entry')
    assert.equal(doc.appended[0].removed, true, 'closing the dialog removes its lazy style element')
    runtime.unmount()
  } finally {
    globalThis.document = prevDoc
  }
})

test('template dialog CSS lives in the lazy module, styles the split graph layout and collapses on narrow screens', () => {
  const { TEAM_TEMPLATE_DIALOG_CSS } = mountDialog()
  const styles = readFileSync(join(PLUGIN, 'src/client/styles.js'), 'utf8')
  assert.doesNotMatch(styles, /\.bt-team-tpl-/u, 'template dialog styles stay out of the eager stylesheet')
  assert.match(styles, /\.bt-newteam\{/u, 'the sidebar entry keeps its eager style')
  const dialog = readFileSync(join(PLUGIN, 'src/client/team-template-dialog.js'), 'utf8')
  assert.match(dialog, /installStyles\(TEAM_TEMPLATE_DIALOG_CSS, 'team-template-dialog'\)/u)
  assert.match(dialog, /style\?\.remove\?\.\(\)/u)
  assert.match(dialog, /useEffect\(/u)
  assert.match(dialog, /variant: 'modal'/u)
  assert.match(dialog, /portal: true/u)
  assert.match(dialog, /focusTrap: true/u)
  assert.match(dialog, /size: 'xl'/u)
  assert.doesNotMatch(dialog, /size: 'lg'/u)
  assert.match(dialog, /teamTemplatePrompt\(selected, \{ mainBotName: mainBot\?\.name \}\)/u)
  assert.match(dialog, /actions\.send\(mainBotId, prompt\)/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-split\{[^}]*display:flex/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-list\{[^}]*flex-direction:column/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-item\[aria-current=true\]\{background:var\(--bt-active\)\}/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-preview\{[^}]*display:flex;flex-direction:column/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-preview-scroll\{[^}]*overflow-y:auto/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-actions\{[^}]*border-top/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-apply\{[^}]*background:var\(--bt-accent\)/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-graph-scroll\{[^}]*overflow:auto/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-graph-node\[data-kind=role\]\{[^}]*background:var\(--bt-accent-soft\)/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-graph-node\[data-kind=task\]\{[^}]*background:var\(--bt-card\)/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-graph-node\[data-kind=feedback\]\{[^}]*background:var\(--bt-danger-soft\)/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-graph-node\[data-kind=delivery\]\{[^}]*color:var\(--bt-green\)/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-graph-edge-loop\{stroke-dasharray:4 3\}/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /@media \(max-width:600px\)\{\.bt-team-tpl-split\{flex-direction:column\}/u)
  const narrow = TEAM_TEMPLATE_DIALOG_CSS.match(/@media \(max-width:600px\)\{(.+)\}\s*$/u)?.[1] ?? ''
  assert.match(narrow, /\.bt-team-tpl-list\{[^}]*flex-direction:row[^}]*overflow-x:auto/u)
  assert.match(narrow, /\.bt-team-tpl-preview\{flex:1 1 auto\}/u)
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-dialog\{max-height:min\(780px,calc\(100% - 16px\)\)\}/u, 'xl dialog height is allowed past the base max-height')
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-body\{flex:1 1 auto;min-height:0;min-width:0;[^}]*box-sizing:border-box\}/u, 'body fills the dialog height')
  assert.doesNotMatch(TEAM_TEMPLATE_DIALOG_CSS, /height:min\(560px|calc\(100vh - 140px\)/u, 'no fixed 560px body height')
  assert.match(TEAM_TEMPLATE_DIALOG_CSS, /\.bt-team-tpl-list\{[^}]*width:200px/u)
  assert.doesNotMatch(TEAM_TEMPLATE_DIALOG_CSS, /#[0-9a-f]{3,8}|rgba?\(/i, 'dialog CSS uses theme tokens only')
})

test('the sidebar entry loads the template dialog lazily on click', () => {
  const client = readFileSync(join(PLUGIN, 'src/client/sidebar.js'), 'utf8')
  assert.match(client, /import\('\.\/team-template-dialog\.js'\)/u)
  assert.doesNotMatch(client, /from '\.\/team-template-dialog\.js'/u, 'the dialog must not be a static import')
  assert.match(client, /className: 'bt-newteam'/u)
  assert.match(client, /t\('New team'\)/u)
})
