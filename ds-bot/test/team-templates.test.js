import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../index.js'
import { COLORS } from '../src/host/constants.js'
import { mimeOf } from '../src/host/avatar.js'
import { AOS_TEAM_SECTION, DEFAULT_TEAM_TEMPLATE_ID, TEAM_TEMPLATES, teamTemplateOf } from '../src/host/team-templates.js'
import { fakeContext } from './fake-ctx.js'

function start(team, { models = [] } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-team-template-'))
  if (team !== undefined) writeFileSync(join(home, 'state.json'), JSON.stringify(team))
  const ctx = fakeContext()
  const workspaces = new Map()
  const sent = []
  let sessions = 0
  Object.assign(ctx, {
    llm: {
      listProviders: () => (models.length > 0 ? [{ id: 'deepseek', name: 'DeepSeek' }] : []),
      listModels: async () => models.map(id => ({ id })),
      resolveModelInfo: async () => ({}),
    },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async path => [...workspaces.values()].find(workspace => workspace.path === path),
      create: async (path) => {
        const workspace = { id: `w${workspaces.size + 1}`, path }
        workspaces.set(workspace.id, workspace)
        return workspace
      },
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sessions}` }),
      resolveAgent: async sessionId => ({
        agent: {
          id: sessionId,
          session: { id: sessionId },
          inbox: { nextStep: [], nextTurn: [] },
          followup: message => sent.push({ sessionId, message }),
          inject() {},
        },
      }),
      selectModel: async () => {},
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  const rt = createRuntime(ctx, { home })
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { call, stop, home, rt, sent }
}

const until = async (check, turns = 200, stepMs = 10) => {
  for (let turn = 0; turn < turns; turn += 1) {
    if (check()) return
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
  assert.ok(check(), 'condition did not hold')
}

const baseTeam = () => ({
  version: 1,
  mainBotIds: ['chief'],
  bots: {
    chief: { id: 'chief', sessionId: 'chief', name: '首席执行官', role: '首席幕僚长', instructions: '', createdAt: 1 },
  },
  rooms: {},
})

test('the default team template defines the six AOS company roles with usable instructions', () => {
  assert.equal(DEFAULT_TEAM_TEMPLATE_ID, 'aos-default')
  assert.deepEqual(Object.keys(TEAM_TEMPLATES), ['aos-default'])
  const template = teamTemplateOf()
  assert.equal(template.id, 'aos-default')
  assert.equal(template.name, 'AOS 公司研发团队')
  assert.equal(template.section, AOS_TEAM_SECTION)
  assert.equal(template.section, 'AOS 公司')
  // A missing or empty id means the default template.
  for (const id of [undefined, null, '', '  ', 'aos-default']) assert.equal(teamTemplateOf(id), template)
  assert.deepEqual(template.roles.map(role => role.name), ['首席执行官', 'Explorer', 'Coder', 'Coder UI', 'Coder Core', 'Deploy'])
  assert.deepEqual(template.roles.map(role => role.role), ['首席幕僚长', '探索与诊断', '代码实现', '前端与面板实现', '宿主与引擎实现', '验证与合并'])
  assert.deepEqual(template.roles.filter(role => role.main === true).map(role => role.name), ['首席执行官'])
  assert.equal(new Set(template.roles.map(role => role.name)).size, template.roles.length)
  assert.equal(new Set(template.roles.map(role => role.color)).size, template.roles.length)
  for (const role of template.roles) {
    assert.equal(COLORS.includes(role.color), true, role.color)
    assert.equal(typeof role.instructions, 'string')
    assert.ok(role.instructions.length > 150, `${role.name} should have complete instructions`)
    assert.match(role.instructions, /AGENTS\.md|工作|职责|团队/, role.name)
    assert.match(role.instructions, /board_post\(\{ reply_to: 自己负责的 taskId, text \}\)/, role.name)
    assert.match(role.instructions, /根任务时间线/, role.name)
    assert.match(role.instructions, /大任务/, role.name)
    assert.match(role.instructions, /parent/, role.name)
    assert.match(role.instructions, /取消/, role.name)
  }
  assert.match(template.roles.find(role => role.name === 'Explorer').instructions, /只读/)
  assert.match(template.roles.find(role => role.name === 'Coder UI').instructions, /ui-architecture-guard/)
  assert.match(template.roles.find(role => role.name === 'Coder Core').instructions, /src\/host/)
  assert.match(template.roles.find(role => role.name === 'Deploy').instructions, /merge|合并/)
  const chief = template.roles.find(role => role.name === '首席执行官').instructions
  assert.match(chief, /board_task/)
  assert.match(chief, /任务链分派模式/)
  assert.match(chief, /每个用户需求先建一个无 parent 的大任务作为容器根/)
  assert.match(chief, /parent 指向大任务或上级子任务/)
  assert.match(chief, /needs 只挂真实前置依赖，不用 needs 代替 parent 层级/)
  assert.match(chief, /先建带 parent 的子任务（或绑定已有子任务），调用 delegate_work\(to, goal, board_task: subtaskId\)/)
  assert.match(chief, /tracked 工作不得依赖 delegate_work 自动创建孤立根任务/)
  assert.match(chief, /delegate_work 自动建任务是给没有既有大任务的简单一次性交接用的/)
  assert.match(chief, /Explorer 只做只读探索、诊断与证据收集/)
  assert.match(chief, /Coder UI（以及 Coder UI 2\/3 等实例）负责 ds-bot\/src\/client、面板与 UI/)
  assert.match(chief, /Coder Core（以及 Coder Core 2）负责宿主\/引擎/)
  assert.match(chief, /Deploy 负责合并与验证；Quest 负责 quest 工作/)
  assert.match(chief, /不要把活都压给单个 Coder/)
  assert.match(chief, /Board member 自动派发边界/)
  assert.match(chief, /只有任务明确面向 Board 成员\/子代理或用户明确要求时，才把 assignee 设为已注册的小写 handle/)
  assert.match(chief, /DS-Bot 自举任务默认走团队自举 Bot \+ delegate_work 绑定已有子任务，不默认唤醒 Board member subagent/)
  assert.match(chief, /阻塞大任务并写清具体问题和选项/)
  assert.match(chief, /需求变更或重派时只取消或替换受影响的子任务/)
  assert.match(chief, /绝不取消或删除大任务/)
  assert.match(chief, /大任务在整个需求完成后再 complete\/认可归档/)
  assert.match(chief, /\.worktrees\/<task-id>-<slug> \/ task\/<id>-<slug>/)
  assert.match(chief, /链接 ds-bot、ds-bot\/dev\/harness、app 的 node_modules/)
  assert.match(chief, /同一 worktree 不并发跑两个任务/)
  assert.match(chief, /英文祈使句 commit，用户为作者，无 AI co-author，不 push、不 merge、不重启宿主/)
  assert.match(chief, /由 Deploy 把分支合入主工作区 dev/)
  assert.match(chief, /Deploy 合并任务同样作为子任务挂在大任务或实现任务下，并 needs 对应实现任务/)
  assert.match(chief, /Chief 协调合并顺序，在回复发出之后才调度所需的宿主重启/)
  assert.match(chief, /node app\/dev-web\.mjs（端口 56800，数据 \.local-data\/）/)
  assert.match(chief, /改动 ds-bot\/src\/client 只需 cd app && npm run build 并刷新页面，不重启宿主/)
  assert.match(chief, /只有改动 ds-bot\/index\.js 或 ds-bot\/src\/host\/ 才需重启/)
  assert.match(chief, /必须在回复发出之后以 detached 方式调度 scripts\/dev-web-restart\.sh/)
  assert.match(chief, /完成的改动提交到 dev，不 push 到上游；不碰 ~\/\.dsh、live team JSON\/DSH 存储/)
  assert.match(chief, /Call & Return/)
  assert.match(chief, /board_post\(\{ reply_to: 自己负责的 taskId, text \}\)/)
  assert.match(template.roles.find(role => role.name === 'Deploy').instructions, /合并任务作为子任务挂在大任务或对应实现任务下，并 needs 对应实现任务/)
  assert.match(template.roles.find(role => role.name === 'Deploy').instructions, /不自行重启宿主（由 Chief 在回复后调度）/)
  assert.throws(() => teamTemplateOf('nope'), (error) => {
    assert.equal(error.code, 'bot/invalid')
    assert.match(error.message, /Unknown team template: nope/)
    return true
  })
  // A prototype key is not a template.
  assert.throws(() => teamTemplateOf('constructor'), /Unknown team template/)
})

test('create-team-template creates the missing roles in the AOS company section and skips an existing Main Bot', async (t) => {
  const { call, stop, rt, home } = start(baseTeam())
  t.after(stop)
  const response = await call('create-team-template', {})
  assert.equal(response.ok, true)
  const result = response.value
  assert.equal(result.ok, true)
  assert.deepEqual(result.template, { id: 'aos-default', name: 'AOS 公司研发团队' })
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.skipped, [{ name: '首席执行官', reason: 'A Bot with this name already exists', id: 'chief' }])
  assert.deepEqual(result.created.map(bot => bot.name), ['Explorer', 'Coder', 'Coder UI', 'Coder Core', 'Deploy'])
  assert.deepEqual(result.created.map(bot => bot.role), ['探索与诊断', '代码实现', '前端与面板实现', '宿主与引擎实现', '验证与合并'])
  assert.ok(result.section?.id)
  assert.equal(result.section.name, 'AOS 公司')

  const state = (await call('state', {})).value
  assert.deepEqual(state.bots.map(bot => bot.name).sort(), ['Coder', 'Coder Core', 'Coder UI', 'Deploy', 'Explorer', '首席执行官'])
  assert.deepEqual(state.mainBotIds, ['chief'])
  assert.deepEqual(state.sections.map(section => section.name), ['AOS 公司'])
  const sectionId = state.sections[0].id
  assert.equal(result.section.id, sectionId)
  assert.equal(state.bots.find(bot => bot.name === '首席执行官').sectionId, undefined)
  for (const name of ['Explorer', 'Coder', 'Coder UI', 'Coder Core', 'Deploy']) {
    const bot = state.bots.find(entry => entry.name === name)
    assert.equal(bot.sectionId, sectionId, name)
    assert.equal(bot.role, result.created.find(entry => entry.name === name).role)
    assert.ok(bot.instructions.length > 150, name)
    assert.ok(COLORS.includes(bot.color), name)
  }
  // The template passes a brief that says the Bot is a template member.
  assert.match(rt.findBot('Explorer').kickoff.text, /AOS 公司研发团队/)
  assert.match(rt.findBot('Explorer').kickoff.text, /Explorer/)
  const saved = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8'))
  assert.deepEqual(saved.sections.map(section => section.name), ['AOS 公司'])
  assert.equal(Object.values(saved.bots).filter(bot => bot.sectionId === sectionId).length, 5)
})

test('create-team-template is idempotent: a second call skips every role and creates nothing', async (t) => {
  const { call, stop } = start(baseTeam())
  t.after(stop)
  const first = (await call('create-team-template', { template: 'aos-default' })).value
  assert.equal(first.created.length, 5)
  const second = await call('create-team-template', { template: 'aos-default' })
  assert.equal(second.ok, true)
  const result = second.value
  assert.equal(result.ok, true)
  assert.deepEqual(result.created, [])
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.skipped.map(entry => entry.name), ['首席执行官', 'Explorer', 'Coder', 'Coder UI', 'Coder Core', 'Deploy'])
  assert.deepEqual(result.section, first.section)
  for (const entry of result.skipped) {
    assert.ok(entry.reason.length > 0, entry.name)
    assert.equal(typeof entry.id, 'string')
  }
  const state = (await call('state', {})).value
  assert.equal(state.bots.length, 6)
  assert.equal(state.sections.length, 1)
  assert.equal(state.sections[0].id, first.section.id)
})

test('create-team-template creates Chief as the Main Bot when the team has none', async (t) => {
  const { call, stop } = start({ version: 1, mainBotIds: [], bots: {}, rooms: {} })
  t.after(stop)
  const response = await call('create-team-template', {})
  assert.equal(response.ok, true)
  const result = response.value
  assert.deepEqual(result.skipped, [])
  assert.deepEqual(result.errors, [])
  assert.deepEqual(result.created.map(bot => bot.name), ['首席执行官', 'Explorer', 'Coder', 'Coder UI', 'Coder Core', 'Deploy'])
  assert.equal(result.created[0].role, '首席幕僚长')
  const state = (await call('state', {})).value
  assert.equal(state.mainBotIds.length, 1)
  const chief = state.bots.find(bot => bot.id === state.mainBotIds[0])
  assert.equal(chief.name, '首席执行官')
  assert.equal(chief.role, '首席幕僚长')
  assert.equal(chief.color, 'deepseek')
  assert.equal(chief.avatar?.shape, undefined)
  assert.match(chief.avatar.image, /^data:image\/webp;base64,/)
  assert.equal(mimeOf(Buffer.from(chief.avatar.image.split(',')[1], 'base64')), 'image/webp')
  assert.equal(chief.sectionId, undefined)
  assert.equal(state.sections.length, 1)
  const sectionId = state.sections[0].id
  assert.equal(result.section.id, sectionId)
  for (const name of ['Explorer', 'Coder', 'Coder UI', 'Coder Core', 'Deploy']) {
    assert.equal(state.bots.find(bot => bot.name === name).sectionId, sectionId, name)
  }
})

test('create-team-template reuses an existing AOS 公司 section and does not duplicate it', async (t) => {
  const { call, stop } = start(baseTeam())
  t.after(stop)
  const created = await call('section-save', { name: 'AOS 公司', color: 'blue' })
  assert.equal(created.ok, true)
  const section = created.value
  const response = await call('create-team-template', {})
  assert.equal(response.ok, true)
  assert.deepEqual(response.value.section, { id: section.id, name: 'AOS 公司' })
  const state = (await call('state', {})).value
  assert.deepEqual(state.sections.map(entry => entry.id), [section.id])
  assert.equal(state.sections[0].color, 'blue')
  for (const name of ['Explorer', 'Coder', 'Coder UI', 'Coder Core', 'Deploy']) {
    assert.equal(state.bots.find(bot => bot.name === name).sectionId, section.id, name)
  }
})

test('create-team-template skips existing names without moving or rewriting their Bots, and creates no empty section', async (t) => {
  const team = baseTeam()
  team.bots.explorer = { id: 'explorer', sessionId: 'explorer', name: 'Explorer', role: '旧角色', instructions: '旧指令', createdAt: 2 }
  const { call, stop } = start(team)
  t.after(stop)
  const response = await call('create-team-template', {})
  assert.equal(response.ok, true)
  const result = response.value
  assert.deepEqual(result.skipped.find(entry => entry.name === '首席执行官'), { name: '首席执行官', reason: 'A Bot with this name already exists', id: 'chief' })
  assert.deepEqual(result.skipped.find(entry => entry.name === 'Explorer'), { name: 'Explorer', reason: 'A Bot with this name already exists', id: 'explorer' })
  assert.deepEqual(result.created.map(bot => bot.name), ['Coder', 'Coder UI', 'Coder Core', 'Deploy'])
  const state = (await call('state', {})).value
  const existing = state.bots.find(bot => bot.id === 'explorer')
  assert.equal(existing.role, '旧角色')
  assert.equal(existing.instructions, '旧指令')
  assert.equal(existing.sectionId, undefined)
  assert.equal(state.sections.length, 1)
  assert.equal(state.bots.find(bot => bot.name === 'Coder').sectionId, state.sections[0].id)

  // When every role already exists and there is no section yet, calling again
  // must not leave an empty section behind.
  const allExisting = baseTeam()
  allExisting.bots.explorer = { id: 'explorer', sessionId: 'explorer', name: 'Explorer', role: '', instructions: '', createdAt: 2 }
  allExisting.bots.coder = { id: 'coder', sessionId: 'coder', name: 'Coder', role: '', instructions: '', createdAt: 3 }
  allExisting.bots.coderUi = { id: 'coder-ui', sessionId: 'coder-ui', name: 'Coder UI', role: '', instructions: '', createdAt: 4 }
  allExisting.bots.coderCore = { id: 'coder-core', sessionId: 'coder-core', name: 'Coder Core', role: '', instructions: '', createdAt: 5 }
  allExisting.bots.deploy = { id: 'deploy', sessionId: 'deploy', name: 'Deploy', role: '', instructions: '', createdAt: 6 }
  const { call: call2, stop: stop2 } = start(allExisting)
  t.after(stop2)
  const none = await call2('create-team-template', {})
  assert.equal(none.ok, true)
  assert.deepEqual(none.value.created, [])
  assert.equal(none.value.skipped.length, 6)
  assert.equal(none.value.section, null)
  const state2 = (await call2('state', {})).value
  assert.deepEqual(state2.sections, [])
})

test('create-team-template skips Chief when another Bot is already the Main Bot', async (t) => {
  const team = {
    version: 1,
    mainBotIds: ['boss'],
    bots: {
      boss: { id: 'boss', sessionId: 'boss', name: 'Boss', role: 'Lead', instructions: '', createdAt: 1 },
    },
    rooms: {},
  }
  const { call, stop } = start(team)
  t.after(stop)
  const result = (await call('create-team-template', {})).value
  assert.deepEqual(result.skipped, [{ name: '首席执行官', reason: 'A Main Bot already exists' }])
  assert.deepEqual(result.created.map(bot => bot.name), ['Explorer', 'Coder', 'Coder UI', 'Coder Core', 'Deploy'])
  const state = (await call('state', {})).value
  assert.deepEqual(state.mainBotIds, ['boss'])
  assert.equal(state.bots.some(bot => bot.name === '首席执行官'), false)
  assert.equal(state.sections.length, 1)
  assert.equal(state.bots.find(bot => bot.name === 'Boss').sectionId, undefined)
})

test('create-team-template rejects an unknown template with a bot/invalid error and changes nothing', async (t) => {
  const { call, stop } = start(baseTeam())
  t.after(stop)
  const response = await call('create-team-template', { template: 'not-a-template' })
  assert.equal(response.ok, false)
  assert.equal(response.error.code, 'bot/invalid')
  assert.match(response.error.message, /Unknown team template: not-a-template/)
  const state = (await call('state', {})).value
  assert.deepEqual(state.bots.map(bot => bot.name), ['首席执行官'])
  assert.deepEqual(state.sections, [])
})

test('create-team-template collects a per-role failure and still creates the other roles', async (t) => {
  const { call, stop, rt } = start(baseTeam())
  t.after(stop)
  const realCreateBot = rt.createBot
  rt.createBot = async options => {
    if (options.name === 'Coder') throw new Error('session service is down')
    return realCreateBot(options)
  }
  t.after(() => { rt.createBot = realCreateBot })
  const response = await call('create-team-template', {})
  assert.equal(response.ok, true)
  const result = response.value
  assert.deepEqual(result.errors, [{ name: 'Coder', message: 'session service is down' }])
  assert.deepEqual(result.skipped, [{ name: '首席执行官', reason: 'A Bot with this name already exists', id: 'chief' }])
  assert.deepEqual(result.created.map(bot => bot.name), ['Explorer', 'Coder UI', 'Coder Core', 'Deploy'])
  const state = (await call('state', {})).value
  assert.equal(state.bots.some(bot => bot.name === 'Coder'), false)
  assert.equal(state.sections.length, 1)
  for (const name of ['Explorer', 'Coder UI', 'Coder Core', 'Deploy']) {
    assert.equal(state.bots.find(bot => bot.name === name).sectionId, state.sections[0].id, name)
  }
})

test('create-team-template greets new Bots with the template brief when a model is served', async (t) => {
  const { call, stop, sent } = start(baseTeam(), { models: ['deepseek-v4-flash'] })
  t.after(stop)
  const result = (await call('create-team-template', {})).value
  assert.equal(result.created.length, 5)
  await until(() => sent.length >= 5)
  for (const bot of result.created) {
    const greeting = sent.find(entry => entry.sessionId === bot.id)
    assert.ok(greeting, bot.name)
    const text = greeting.message.content[0].text
    assert.match(text, /AOS 公司研发团队/)
    assert.match(text, new RegExp(bot.name))
    assert.match(text, /Where your instructions say otherwise, follow them\./)
  }
})

test('create-team-template is refused in a read-only window', async (t) => {
  const { call, stop, rt } = start(baseTeam())
  t.after(stop)
  rt.readOnly = () => 'The team is open elsewhere'
  const response = await call('create-team-template', {})
  assert.equal(response.ok, false)
  assert.equal(response.error.code, 'bot/read-only')
})
