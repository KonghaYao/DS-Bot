import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatBoardCommentNotice, install } from '../src/host/board-notify.js'

function makeHost(override = {}) {
  const state = {
    mainBotIds: ['main'],
    bots: {
      main: { id: 'main', name: '首席执行官', sessionId: 'main-chat-current' },
      coder: { id: 'coder', name: 'Coder', sessionId: 'coder-chat' },
      'coder-core': { id: 'coder-core', name: 'Coder Core', sessionId: 'coder-core-chat' },
      deploy: { id: 'deploy', name: 'Deploy', sessionId: 'deploy-chat' },
    },
    ...override,
  }
  const provided = new Map()
  const followups = []
  const flushes = []
  const warnings = []
  const capabilities = []
  const failures = new Map()
  const sessions = { flush: async (session) => { flushes.push(session?.id ?? session) } }
  const ctx = {
    provide(name, service) { provided.set(name, service) },
    get(name) { return name === 'sessions' ? sessions : undefined },
    sessions,
  }
  const agents = new Map()
  const rt = {
    ctx,
    state,
    botOf: id => state.bots[id],
    chatOf: id => state.bots[id]?.sessionId ?? id,
    ensureCapabilities: async id => { capabilities.push(id) },
    withSessionLease: async (_id, fn) => fn(),
    resolveAgent: async sessionId => {
      if (failures.has(sessionId)) throw failures.get(sessionId)
      let agent = agents.get(sessionId)
      if (agent === undefined) {
        agent = {
          session: { id: sessionId },
          followup(message, options) { followups.push({ sessionId, message, options }) },
          steer() { throw new Error('steer must not be used for Board comment notices') },
        }
        agents.set(sessionId, agent)
      }
      return agent
    },
    warn: (...args) => warnings.push(args.join(' ')),
  }
  install(rt)
  return { state, service: provided.get('dsBotBoardNotify'), followups, flushes, warnings, capabilities, failures, sessions }
}

test('formatBoardCommentNotice carries root/subtask context and reply hints', () => {
  const text = formatBoardCommentNotice({
    text: 'hello there',
    author: 'Alice',
    rootTaskId: '100',
    rootTaskTitle: 'Big task',
    taskId: '101',
    taskTitle: 'Child task',
  })
  assert.match(text, /Board 任务评论/)
  assert.match(text, /来自人类：Alice/)
  assert.match(text, /根任务：#100 Big task/)
  assert.match(text, /评论任务：#101 Child task/)
  assert.match(text, /hello there/)
  assert.match(text, /board_read\(\{ view: "task-timeline", id: "100" \}\)/)
  assert.match(text, /board_post\(\{ reply_to: "101", text: "\.\.\." \}\)/)
})

test('a human task comment wakes the Main Bot own chat once by default', async () => {
  const { service, followups, flushes } = makeHost()
  const result = await service.notifyTaskComment({
    messageId: '9001',
    text: '请看一下这个进展',
    author: 'Alice',
    rootTaskId: '100',
    rootTaskTitle: '大任务：修复登录',
    taskId: '100',
    taskTitle: '大任务：修复登录',
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.notified, [{ botId: 'main', name: '首席执行官', sessionId: 'main-chat-current' }])
  assert.equal(followups.length, 1)
  const call = followups[0]
  assert.equal(call.sessionId, 'main-chat-current')
  assert.equal(call.message.role, 'user')
  assert.equal(call.message.source.kind, 'user')
  assert.deepEqual(call.options, { idempotencyKey: 'board-comment:9001:main' })
  const text = call.message.content.map(block => block.text).join('\n')
  assert.match(text, /Board 任务评论/)
  assert.match(text, /人类/)
  assert.match(text, /Alice/)
  assert.match(text, /根任务：#100 大任务：修复登录/)
  assert.match(text, /请看一下这个进展/)
  assert.match(text, /board_read\(\{ view: "task-timeline", id: "100" \}\)/)
  assert.match(text, /board_post\(\{ reply_to: "100", text: "\.\.\." \}\)/)
  assert.equal(flushes.length, 1)

  const duplicate = await service.notifyTaskComment({
    messageId: '9001',
    text: '请看一下这个进展',
    rootTaskId: '100',
    rootTaskTitle: '大任务：修复登录',
    taskId: '100',
    taskTitle: '大任务：修复登录',
  })
  assert.equal(duplicate.notified.length, 0)
  assert.equal(duplicate.skipped[0].reason, 'duplicate')
  assert.equal(followups.length, 1)
})

test('@ mentions choose the mentioned team Bots, including several and spaced names', async () => {
  const { service, followups } = makeHost()
  await service.notifyTaskComment({
    messageId: 'm1',
    text: '@Coder 请修复',
    rootTaskId: '100',
    rootTaskTitle: 'Big task',
    taskId: '101',
    taskTitle: 'Child task',
  })
  assert.deepEqual(followups.map(call => call.sessionId), ['coder-chat'])
  const text = followups[0].message.content.map(block => block.text).join('\n')
  assert.match(text, /根任务：#100 Big task/)
  assert.match(text, /评论任务：#101 Child task/)
  assert.match(text, /board_read\(\{ view: "task-timeline", id: "100" \}\)/)
  assert.match(text, /board_post\(\{ reply_to: "101", text: "\.\.\." \}\)/)

  await service.notifyTaskComment({
    messageId: 'm2',
    text: '@Coder Core and @Deploy please check; @Deploy again',
    rootTaskId: '100',
    rootTaskTitle: 'Big task',
    taskId: '100',
    taskTitle: 'Big task',
  })
  assert.deepEqual(followups.slice(1).map(call => call.sessionId), ['coder-core-chat', 'deploy-chat'])

  await service.notifyTaskComment({
    messageId: 'm3',
    text: '@cOdEr core case-insensitive',
    rootTaskId: '100',
    rootTaskTitle: 'Big task',
    taskId: '100',
    taskTitle: 'Big task',
  })
  assert.deepEqual(followups.slice(3).map(call => call.sessionId), ['coder-core-chat'])

  await service.notifyTaskComment({
    messageId: 'm4',
    text: '@all heads up',
    rootTaskId: '100',
    rootTaskTitle: 'Big task',
    taskId: '100',
    taskTitle: 'Big task',
  })
  assert.deepEqual(followups.slice(4).map(call => call.sessionId), ['main-chat-current'])

  await service.notifyTaskComment({
    messageId: 'm5',
    text: '@all @Coder only coder',
    rootTaskId: '100',
    rootTaskTitle: 'Big task',
    taskId: '100',
    taskTitle: 'Big task',
  })
  assert.deepEqual(followups.slice(5).map(call => call.sessionId), ['coder-chat'])
})

test('mentions in code, emails, links, paths and unknown names fall back to the Main Bot', async () => {
  const { service, followups } = makeHost()
  const cases = [
    '```\n@Coder\n```',
    '`@Deploy` inline code',
    'mail ops@Coder.example and @CoderX',
    'see [@Coder](https://example.com/@Deploy)',
    '@docs/guide.md',
    '@Nobody please look',
  ]
  for (let index = 0; index < cases.length; index += 1) {
    await service.notifyTaskComment({
      messageId: `ignored-${index}`,
      text: cases[index],
      rootTaskId: '100',
      rootTaskTitle: 'Big task',
      taskId: '100',
      taskTitle: 'Big task',
    })
  }
  assert.equal(followups.length, cases.length)
  assert.ok(followups.every(call => call.sessionId === 'main-chat-current'))
})

test('notification failures stay isolated per Bot and missing recipients are skipped safely', async () => {
  const { service, followups, failures, warnings } = makeHost()
  failures.set('coder-core-chat', new Error('activation failed'))
  const result = await service.notifyTaskComment({
    messageId: 'fail-1',
    text: '@Coder Core @Deploy',
    rootTaskId: '100',
    rootTaskTitle: 'Big task',
    taskId: '100',
    taskTitle: 'Big task',
  })
  assert.equal(result.ok, false)
  assert.deepEqual(result.notified.map(target => target.sessionId), ['deploy-chat'])
  assert.equal(result.errors.length, 1)
  assert.equal(result.errors[0].sessionId, 'coder-core-chat')
  assert.match(result.errors[0].error, /activation failed/)
  assert.deepEqual(followups.map(call => call.sessionId), ['deploy-chat'])
  assert.ok(warnings.some(line => /Board comment notice failed/.test(line)))

  const noMain = makeHost({ mainBotIds: [], bots: { coder: { id: 'coder', name: 'Coder', sessionId: 'coder-chat' } } })
  const skipped = await noMain.service.notifyTaskComment({
    messageId: 'none-1',
    text: 'no mention',
    rootTaskId: '100',
    rootTaskTitle: 'Big task',
    taskId: '100',
    taskTitle: 'Big task',
  })
  assert.equal(skipped.notified.length, 0)
  assert.equal(skipped.skipped[0].reason, 'no-recipient')
  assert.equal(noMain.followups.length, 0)

  const deletedMain = makeHost({ mainBotIds: ['missing'], bots: { coder: { id: 'coder', name: 'Coder', sessionId: 'coder-chat' } } })
  const missing = await deletedMain.service.notifyTaskComment({
    messageId: 'none-2',
    text: 'no mention',
    rootTaskId: '100',
    rootTaskTitle: 'Big task',
    taskId: '100',
    taskTitle: 'Big task',
  })
  assert.equal(missing.notified.length, 0)
})

test('waking a Bot uses its current own-chat part and queues instead of steering', async () => {
  const { service, followups, capabilities } = makeHost({
    bots: {
      main: { id: 'main', name: '首席执行官', sessionId: 'main-current-part', segments: [{ sessionId: 'main-old-part' }] },
    },
    mainBotIds: ['main'],
  })
  await service.notifyTaskComment({
    messageId: 'own-1',
    text: 'default main wake',
    rootTaskId: '100',
    rootTaskTitle: 'Big task',
    taskId: '100',
    taskTitle: 'Big task',
  })
  assert.deepEqual(capabilities, ['main-current-part'])
  assert.deepEqual(followups.map(call => call.sessionId), ['main-current-part'])
  assert.ok(followups[0].message.content.length > 0)
})
