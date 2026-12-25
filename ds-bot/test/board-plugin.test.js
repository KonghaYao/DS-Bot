// The bundled Board host plugin (copied from dsh-rs-board 0.3.0) must mount from
// the ds-bot package alone: five board_* tools, the /api/rs-board.read route and
// the dsh_board storage domain. Its nested package manifest also carries the
// browser client manifest that DSH Web and the desktop app discover.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { makeStatefulReact } from './stateful-react.js'

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))
const read = (file) => readFileSync(join(PLUGIN, file), 'utf8')
const BOARD_PACKAGE = JSON.parse(read('src/board/package.json'))

class MemoryTable {
  constructor() {
    this.records = new Map()
  }

  get(key) {
    return this.records.get(key)
  }

  entries() {
    return this.records.entries()
  }

  async put(key, value) {
    this.records.set(key, value)
  }
}

function context({ roster, summaries = [], eventsBySession = {}, tables: sharedTables } = {}) {
  const tables = sharedTables || Object.fromEntries(
    ['messages', 'events', 'mirror', 'attachments', 'inbox', 'follows', 'schedules', 'watchers', 'schemas', 'grants', 'members', 'meta']
      .map((name) => [name, new MemoryTable()]),
  )
  const opened = []
  const routes = new Map()
  const tools = new Map()
  const provided = new Map()
  const disposers = []
  const listeners = new Map()
  const services = new Map()
  const ctx = {
    provide(name, service) {
      provided.set(name, service)
      services.set(name, service)
    },
    effect(execute) {
      const dispose = execute()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => {}
    },
    on(name, listener) {
      listeners.set(name, [...(listeners.get(name) || []), listener])
      return () => {}
    },
    get(name) {
      return services.get(name)
    },
    storageDomain: {
      async open(domain) {
        opened.push(domain)
        return { table: (name) => tables[name], close() {} }
      },
    },
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route)
          return () => {}
        },
      },
    },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => {}
      },
    },
    sessionController: {
      async list() {
        return { items: summaries }
      },
      async events(request) {
        const sessionId = request?.address?.sessionId
        return { records: (eventsBySession[sessionId] || []).map((event) => ({ type: 'event', event })) }
      },
    },
    subagents: {
      namesOf() {
        return { self: 'dsh' }
      },
    },
  }
  if (roster !== undefined) services.set('dsBotRoster', roster)
  return { ctx, opened, routes, tools, provided, disposers, listeners, services, tables }
}

test('the Board host plugin is part of the ds-bot package and patch', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.ok(pkg.files.includes('src/board/'))
  assert.equal(BOARD_PACKAGE.name, 'dsh-rs-board')
  assert.equal(BOARD_PACKAGE.dsh?.client?.platform, 'web')
  assert.equal(BOARD_PACKAGE.exports['./client'], './client.js')
  assert.deepEqual(BOARD_PACKAGE.dsh?.client?.inject, [
    '@deepseek-ai/dsh-client-ui-sidebar-right',
    '@deepseek-ai/dsh-client-ui-conversation',
  ])
  assert.match(read('cordis.patch.yml'), /- id: rs-board\n\s+name: \.\/src\/board\/index\.js/u)
  assert.match(read('src/board/index.js'), /path: '\/api\/rs-board\.read'/u)
  assert.match(read('src/board/client.js'), /id: 'dsh-rs-board'/u)
  assert.equal(existsSync(join(PLUGIN, 'src/board/LICENSE')), true)
  assert.equal(existsSync(join(PLUGIN, 'src/board/NOTICE')), true)
})

test('the Board client prefers the task title for headings and keeps the full description body', () => {
  const client = read('src/board/client.js')
  assert.match(client, /const titleOf = \(m\) => \{[\s\S]*m\?\.task\?\.title[\s\S]*m\?\.title/u)
  assert.match(client, /collapse\(heading\) \|\| collapse\(m\.text\)/u)
  assert.match(client, /heading && !m\.deleted && h\("span", \{ className: "title cut" \}, heading\)/u)
  assert.match(client, /className: "body" \}, m\.deleted \? "消息已删除" : m\.text/u)
})

test('the Board client presents groups, participant chips, thread kinds, and a human composer', () => {
  const client = read('src/board/client.js')
  assert.match(client, /channels: '群组'/u)
  assert.match(client, /const primary = \['tasks', 'threads', 'inbox', 'members', 'schedules'\]/u)
  assert.doesNotMatch(client, /'tasks', 'threads', 'inbox', 'channels', 'members', 'schedules'/u)
  assert.match(client, /key !== 'channels'/u)
  assert.match(client, /aria-label": "参与者"/u)
  assert.match(client, /"aria-pressed": active === p\.id/u)
  assert.match(client, /api\/rs-board\.post/u)
  assert.match(client, /会话 = 该会话 Bot 与用户\/其他 Bot 的对话/u)
  assert.match(client, /会话根作者为会话 Bot/u)
  assert.match(client, /子代理不镜像/u)
  assert.match(client, /relayRoleNames/u)
  assert.match(client, /任务请求/u)
  assert.match(client, /key\.startsWith\("relay\."\)/u)
  assert.match(client, /threadKindNames = \{ task: "任务", session: "会话", discussion: "讨论" \}/u)
  assert.match(client, /className: "composer"/u)
  assert.doesNotMatch(client, /from ['"][^'"]*ds-bot/u)
})

test('the Board client registers a separate 群组 sidebar tab/slot and retries polling after failures', () => {
  const code = read('src/board/client.js')
  let registration = null
  const reactStub = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: 'fragment',
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useRef: current => ({ current }),
    useEffect() {},
  }
  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { registration = entry } } },
    document: { createElement: () => ({ dataset: {}, textContent: '', remove() {} }), head: { appendChild() {} } },
    URLSearchParams,
    AbortController,
    AbortSignal,
    console,
  }
  runInNewContext(code, sandbox)
  assert.equal(registration.id, 'dsh-rs-board')
  const plugin = registration.factory(() => reactStub)
  const tabs = []
  const slots = []
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
    sidebarRightTabs: { register(definition) { tabs.push(definition); return () => {} } },
    sidebarRight: { openTab() {} },
    slots: {
      inject(_name, fn) { return fn() },
      register(spec, component) { slots.push({ spec, component }); return () => {} },
    },
  }
  plugin.apply(ctx)
  assert.deepEqual(tabs.map(tab => [tab.id, tab.kind, tab.title(), tab.guide[0].id, tab.guide[0].title(), typeof tab.guide[0].icon]), [
    ['dsh-rs-board', 'rs-board', 'Board', 'board', 'Board', 'function'],
    ['dsh-rs-board-groups', 'rs-board-groups', '群组', 'board-groups', '群组', 'function'],
  ])
  assert.deepEqual(
    slots.filter(item => item.spec.name === 'sidebar.right.pane.tab').map(item => [item.spec.key, item.component.name]),
    [['dsh-rs-board', 'BoardPanel'], ['dsh-rs-board-groups', 'GroupsPanel']],
  )
  assert.notDeepEqual(tabs[0].guide[0].icon(), tabs[1].guide[0].icon(), '群组 tab has its own group icon')
  const client = read('src/board/client.js')
  assert.match(client, /groupsOnly \? \{ view: 'channels' \} : \{ view: 'tasks' \}/u)
  assert.match(client, /if \(auto\) timer = setTimeout\(load, 5000\)/u)
  assert.doesNotMatch(client, /auto && round/u)
  assert.match(client, /if \(!signal\.aborted\) setFailure\(\(e && e\.message\) \|\| String\(e\)\)/u)
  assert.match(client, /setPostError\(error\?\.message \|\| String\(error\)\)/u)
})

test('the bundled Board entry serves human posts through /api/rs-board.post with strict validation and no dispatch', async () => {
  const { apply } = await import('../src/board/index.js')
  const { ctx, routes, tools, disposers } = context()
  let dispatches = 0
  ctx.subagents.startActivation = async () => {
    dispatches += 1
    throw new Error('human posts must not dispatch')
  }
  await apply(ctx, { autoDispatch: true })
  try {
    const me = JSON.parse(await tools.get('board_read').execute({ view: 'me' }, {}))
    const postRoute = routes.get('/api/rs-board.post')
    const post = async (body) => {
      const request = new Request('http://localhost/api/rs-board.post', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      })
      const response = await postRoute.fetch(request)
      return { status: response.status, body: await response.json() }
    }

    const created = await post({ channel: 'work', text: 'hello from human' })
    assert.equal(created.status, 200)
    assert.equal(created.body.ok, true)
    assert.equal(created.body.message.text, 'hello from human')
    assert.equal(created.body.message.channel, 'work')
    assert.equal(created.body.message.author.kind, 'person')
    assert.equal(created.body.message.author.name, me.name)
    assert.equal(created.body.message.by.actor, me.actor)
    assert.equal(created.body.message.by.profile, null)
    assert.equal(dispatches, 0)

    const reply = await post({ replyTo: created.body.message.id, text: 'reply from human' })
    assert.equal(reply.status, 200)
    assert.equal(reply.body.message.thread, created.body.message.thread)
    assert.equal(reply.body.message.channel, 'work')
    assert.equal(reply.body.message.re, created.body.message.id)
    assert.equal(reply.body.message.replyTo, null)
    const nested = await post({ replyTo: reply.body.message.id, text: 'nested' })
    assert.equal(nested.body.message.thread, created.body.message.thread)
    assert.equal(nested.body.message.replyTo, reply.body.message.id)

    const summary = JSON.parse(await tools.get('board_read').execute({ view: 'channel', channel: 'work' }, {}))
    assert.equal(summary.channel, 'work')
    assert.equal(summary.totals.messages, 3)
    assert.equal(summary.threads.find((item) => item.id === created.body.message.id).replies, 2)
    assert.equal(summary.participants.find((p) => p.kind === 'person').name, me.name)

    for (const body of [
      { channel: 'work', text: 'spoof', as: 'qa' },
      { channel: 'work', text: 'spoof', labels: { area: 'ui' } },
      { channel: 'work', text: 'spoof', blocks: [] },
      { channel: 'work', text: 'spoof', attachments: [] },
      { channel: 'work', text: 'spoof', task: { state: 'ready' } },
    ]) {
      const result = await post(body)
      assert.equal(result.status, 400)
      assert.equal(result.body.ok, false)
      assert.match(result.body.error, /Unsupported field/u)
    }
    assert.equal((await post({ channel: 'work', text: '   ' })).status, 400)
    assert.equal((await post({ channel: 'work', text: 123 })).status, 400)
    assert.equal((await post({ channel: 'work', text: 'x'.repeat(10001) })).status, 400)
    assert.equal((await post({ text: 'no channel' })).status, 400)
    assert.equal((await post({ channel: '', text: 'empty channel' })).status, 400)
    assert.equal((await post({ replyTo: '999', text: 'missing' })).status, 404)
    assert.equal((await post({ replyTo: 'bad id', text: 'bad' })).status, 400)
    assert.equal((await post({ channel: 'work', text: 'bad reply type', replyTo: 7 })).status, 400)
    assert.equal((await post('not json')).status, 400)
    assert.equal((await post([1, 2])).status, 400)
    assert.equal((await postRoute.fetch(new Request('http://localhost/api/rs-board.post'))).status, 405)

    const after = JSON.parse(await tools.get('board_read').execute({ view: 'channel', channel: 'work' }, {}))
    assert.equal(after.totals.messages, 3)
    assert.equal(after.threads[0].message.task, undefined)
    assert.equal(dispatches, 0)
  } finally {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
})

test('the bundled Board entry archives completed tasks through /api/rs-board.archive without dispatch', async () => {
  const { apply } = await import('../src/board/index.js')
  const { ctx, routes, tools, disposers } = context()
  let dispatches = 0
  ctx.subagents.startActivation = async () => {
    dispatches += 1
    throw new Error('archive must not dispatch')
  }
  await apply(ctx, { autoDispatch: true })
  try {
    const archiveRoute = routes.get('/api/rs-board.archive')
    assert.ok(archiveRoute, 'archive route is registered')
    const boardTask = tools.get('board_task')
    const created = JSON.parse(await boardTask.execute({
      action: 'create',
      channel: 'work',
      title: 'Archive me',
      text: 'Archive body',
      as: 'qa',
    }, {}))
    const archive = async (body, method = 'POST') => {
      const request = new Request('http://localhost/api/rs-board.archive', {
        method,
        ...(method === 'POST'
          ? { headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }
          : {}),
      })
      const response = await archiveRoute.fetch(request)
      return { status: response.status, body: await response.json() }
    }

    const notCompleted = await archive({ id: created.id })
    assert.equal(notCompleted.status, 409)
    assert.equal(notCompleted.body.ok, false)
    assert.match(notCompleted.body.error, /只有已完成的任务可以归档/u)

    assert.equal((await archive(undefined, 'GET')).status, 405)
    assert.equal((await archive('not json')).status, 400)
    assert.equal((await archive([1, 2])).status, 400)
    assert.equal((await archive({})).status, 400)
    assert.equal((await archive({ id: '' })).status, 400)
    assert.equal((await archive({ id: 123 })).status, 400)
    assert.equal((await archive({ id: 'bad id' })).status, 400)
    assert.equal((await archive({ id: '9999' })).status, 404)
    for (const body of [
      { id: created.id, as: 'qa' },
      { id: created.id, labels: { area: 'ui' } },
      { id: created.id, task: { state: 'archived' } },
      { id: created.id, agent: 'qa' },
    ]) {
      const result = await archive(body)
      assert.equal(result.status, 400)
      assert.equal(result.body.ok, false)
      assert.match(result.body.error, /Unsupported field/u)
    }
    assert.equal(dispatches, 0)

    await boardTask.execute({ action: 'claim', id: created.id, as: 'qa' }, {})
    const completed = JSON.parse(await boardTask.execute({
      action: 'complete',
      id: created.id,
      as: 'qa',
      result: 'done',
    }, {}))
    assert.equal(completed.task.state, 'completed')
    assert.equal(boardTask.parameters.properties.action.enum.includes('archive'), false)
    await assert.rejects(
      boardTask.execute({ action: 'archive', id: created.id, as: 'qa' }, {}),
      /must be one of|未知任务动作/u,
    )

    const archived = await archive({ id: created.id })
    assert.equal(archived.status, 200)
    assert.equal(archived.body.ok, true)
    assert.equal(archived.body.message.id, created.id)
    assert.equal(archived.body.message.task.state, 'archived')
    assert.equal(archived.body.message.labels['board.task'], 'archived')
    assert.equal(dispatches, 0)

    const archivedEvents = async () => JSON.parse(
      await tools.get('board_read').execute({ view: 'events' }, {}),
    ).events.filter((event) => event.type === 'task.archived' && event.message?.id === created.id)
    assert.equal((await archivedEvents()).length, 1)
    const repeated = await archive({ id: created.id })
    assert.equal(repeated.status, 200)
    assert.equal(repeated.body.message.task.state, 'archived')
    assert.equal((await archivedEvents()).length, 1)

    const all = JSON.parse(await tools.get('board_read').execute({ view: 'tasks', state: 'all' }, {}))
      .tasks.find((row) => row.message.id === created.id)
    assert.equal(all.message.task.state, 'archived')
    const open = JSON.parse(await tools.get('board_read').execute({ view: 'tasks', state: 'open' }, {})).tasks
    assert.equal(open.some((row) => row.message.id === created.id), false)
    const onlyArchived = JSON.parse(await tools.get('board_read').execute({ view: 'tasks', state: 'archived' }, {})).tasks
    assert.equal(onlyArchived.some((row) => row.message.id === created.id), true)
    assert.equal(dispatches, 0)
  } finally {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
})

test('the bundled Board entry registers its tools, route and storage domain', async () => {
  const { apply, Config, inject } = await import('../src/board/index.js')
  assert.deepEqual(inject, ['connection', 'storageDomain', 'tools', 'sessionController', 'subagents'])
  assert.deepEqual(Config({}), { subagentProvider: 'spawn', autoDispatch: true })
  const { ctx, opened, routes, tools, disposers } = context()
  await apply(ctx, { autoDispatch: false })
  try {
    assert.deepEqual(opened.map((domain) => domain.name), ['dsh_board'])
    assert.deepEqual([...tools.keys()].sort(), [
      'board_inbox',
      'board_member',
      'board_post',
      'board_read',
      'board_task',
    ])
    assert.deepEqual([...routes.keys()].sort(), ['/api/rs-board.archive', '/api/rs-board.post', '/api/rs-board.read'])
    const route = routes.get('/api/rs-board.read')
    assert.deepEqual(route.methods, ['GET'])
    assert.deepEqual(routes.get('/api/rs-board.post').methods, ['POST'])
    assert.deepEqual(routes.get('/api/rs-board.archive').methods, ['POST'])
    assert.equal(tools.get('board_read').parameters.properties.view.enum.includes('channel'), true)
    assert.equal(tools.get('board_read').parameters.properties.state.enum.includes('archived'), true)
    const response = await route.fetch(new Request('http://localhost/api/rs-board.read?view=status'))
    assert.equal(response.status, 200)
    const status = await response.json()
    assert.equal(status.native, true)
    const read = JSON.parse(await tools.get('board_read').execute({ view: 'status' }, {}))
    assert.equal(read.native, true)
    const boardTask = tools.get('board_task')
    const taskParams = boardTask.parameters.properties
    assert.equal(taskParams.title?.type, 'string')
    assert.match(taskParams.title.description, /short task title/i)
    assert.match(taskParams.title.description, /separate from the full description/i)
    assert.match(taskParams.text.description, /full task description/i)
    assert.match(taskParams.text.description, /not the short title/i)
    assert.match(boardTask.description, /optional short title/i)
    const created = JSON.parse(await boardTask.execute({
      action: 'create',
      channel: 'work',
      title: '  Bundled   heading  ',
      text: 'Bundled Board task\nFull description line',
      as: 'qa',
    }, {}))
    assert.equal(created.task.state, 'ready')
    assert.equal(created.title, 'Bundled heading')
    assert.equal(created.task.title, 'Bundled heading')
    const tasksRead = JSON.parse(await tools.get('board_read').execute({ view: 'tasks', state: 'all' }, {}))
    const tasksRow = tasksRead.tasks.find((row) => row.message.id === created.id)
    assert.equal(tasksRow.message.task.title, 'Bundled heading')
    assert.equal(tasksRow.message.text, 'Bundled Board task\nFull description line')
    const threadRead = JSON.parse(await tools.get('board_read').execute({ view: 'thread', id: created.id }, {}))
    assert.equal(threadRead.message.task.title, 'Bundled heading')
    const threadsRead = JSON.parse(await tools.get('board_read').execute({ view: 'threads' }, {}))
    assert.equal(threadsRead.threads.find((row) => row.message.id === created.id).message.task.title, 'Bundled heading')
    const claimed = JSON.parse(await boardTask.execute({
      action: 'claim',
      id: created.id,
      as: 'qa',
    }, {}))
    assert.equal(claimed.task.state, 'claimed')
    assert.equal(claimed.title, 'Bundled heading')
    assert.equal(claimed.task.title, 'Bundled heading')
    const untitled = JSON.parse(await boardTask.execute({
      action: 'create',
      channel: 'work',
      text: 'No title task',
      as: 'qa',
    }, {}))
    assert.equal(Object.hasOwn(untitled, 'title'), false)
    assert.equal(Object.hasOwn(untitled.task, 'title'), false)
  } finally {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
})

test('the bundled Board entry provides the dsBotBoard task service for delegated work', async () => {
  const { apply } = await import('../src/board/index.js')
  const { ctx, provided, tools, disposers } = context()
  await apply(ctx, { autoDispatch: false })
  try {
    const service = provided.get('dsBotBoard')
    assert.ok(service, 'dsBotBoard service is provided')
    assert.equal(provided.get('dsBoard'), service, 'dsBoard is the same service alias')
    for (const name of ['createDelegatedTask', 'bindDelegatedTask', 'findDelegatedTask', 'settleDelegatedTask']) {
      assert.equal(typeof service[name], 'function', name)
    }
    const me = JSON.parse(await tools.get('board_read').execute({ view: 'me' }, {}))
    const created = await service.createDelegatedTask({
      sessionId: 'missing-session',
      cwd: '/Users/me/project',
      from: 'Chief',
      assignee: 'Writer',
      title: 'Delegated heading',
      text: 'Full goal body',
      workRef: 'W1',
    })
    assert.equal(created.channel, 'dsh/project', 'falls back to the cwd channel')
    assert.equal(created.state, 'claimed')
    assert.equal(created.title, 'Delegated heading')
    const tasks = JSON.parse(await tools.get('board_read').execute({ view: 'tasks', state: 'all' }, {})).tasks
    const row = tasks.find((item) => item.message.id === created.id)
    assert.equal(row.message.text, 'Full goal body')
    assert.equal(row.message.task.state, 'claimed')
    assert.equal(row.message.task.for, `${me.actor}+Writer`)
    assert.equal(row.message.task.claim.actor, `${me.actor}+Writer`)
    assert.equal(row.message.task.claim.until, null)
    assert.equal(row.message.author.name, 'Chief')
    assert.equal(row.message.labels.source, 'delegate_work')
    assert.equal(row.message.labels.work, 'W1')
    assert.equal(row.message.labels.bot, 'Writer')
    assert.equal(row.message.labels.from, 'Chief')
    assert.equal(row.message.labels['board.task'], 'claimed')
    assert.equal(JSON.parse(await tools.get('board_read').execute({ view: 'inbox' }, {})).items.length, 0)
    assert.equal((await service.findDelegatedTask({ workRef: 'W1' })).id, created.id)

    const existing = JSON.parse(await tools.get('board_task').execute({
      action: 'create', channel: 'work', title: 'Existing heading', text: 'Existing body', as: 'qa',
    }, {})).id
    const bound = await service.bindDelegatedTask({ taskId: existing, from: 'Chief', assignee: 'Writer', workRef: 'W2' })
    assert.equal(bound.state, 'claimed')
    const existingRow = JSON.parse(await tools.get('board_read').execute({ view: 'thread', id: existing }, {})).message
    assert.equal(existingRow.task.title, 'Existing heading')
    assert.equal(existingRow.task.claim.actor, `${me.actor}+Writer`)
    assert.equal(existingRow.labels.work, 'W2')

    const settled = await service.settleDelegatedTask({ workRef: 'W1', outcome: 'done', result: 'Finished.' })
    assert.equal(settled.state, 'completed')
    const blocked = await service.settleDelegatedTask({ taskId: existing, outcome: 'failed', reason: 'stuck' })
    assert.equal(blocked.state, 'blocked')
  } finally {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
})

const until = async (check, timeout = 2000) => {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    try {
      last = await check()
      if (last) return last
    } catch (error) {
      last = error
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('condition was not met in time: ' + String(last?.message || last))
}

const waitTicks = async (n = 4) => {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => setTimeout(resolve, 5))
}

test('Board live mirror keeps relay authors and labels, real Bot owners, and skips noise and room Sessions', async () => {
  const { apply } = await import('../src/board/index.js')
  const roster = {
    sessionOwner(sessionId) {
      if (sessionId === 'sess-coder') return { botId: 'coder', name: 'Coder UI' }
      if (sessionId === 'sess-room') return { botId: 'coder', name: 'Coder UI', roomId: 'r1' }
      return undefined
    },
  }
  const { ctx, tools, disposers, listeners } = context({ roster })
  await apply(ctx, { autoDispatch: false })
  try {
    const emit = (session, event) => {
      for (const listener of listeners.get('session/event') || []) listener(session, event)
    }
    const session = { id: 'sess-coder', header: { cwd: '/work/DS-Bot', createdAt: '2026-12-24T10:00:00.000Z' } }
    const relay = (seq, role, extra = {}) => ({
      type: 'user/message',
      seq,
      time: '2026-12-24T10:00:0' + seq + '.000Z',
      data: {
        content: [{ type: 'text', text: `[Work #W12 from Chief · reply closes work]\nBody ${seq}` }],
        source: { kind: 'bot', form: 'relay', role, senderName: 'Chief', workRef: 'W12', exchangeId: 'ex-' + seq, senderSessionId: 'chief-session', ...extra },
      },
    })
    emit(session, relay(1, 'request'))
    emit(session, { type: 'user/message', seq: 2, time: '2026-12-24T10:00:02.000Z', data: { content: [{ type: 'text', text: 'human question' }], source: { kind: 'user' } } })
    emit(session, { type: 'assistant/message', seq: 3, time: '2026-12-24T10:00:03.000Z', data: { message: { content: [{ type: 'text', text: 'Coder answer' }] } } })
    emit(session, { type: 'user/message', seq: 4, data: { content: [{ type: 'text', text: 'note noise' }], source: { kind: 'bot', form: 'relay', role: 'note', senderName: 'Chief' } } })
    emit(session, { type: 'user/message', seq: 5, data: { content: [{ type: 'text', text: 'cancel noise' }], source: { kind: 'bot', form: 'relay', role: 'cancelled', senderName: 'Chief' } } })
    emit(session, { type: 'user/message', seq: 6, data: { content: [{ type: 'text', text: 'internal' }], source: { kind: 'memory' } } })
    emit(session, { type: 'tool/call', seq: 7, data: { name: 'bash', arguments: '{}' } })
    emit({ id: 'sess-room', header: { cwd: '/work/DS-Bot' } }, relay(1, 'request'))
    emit({ id: 'sess-room' }, { type: 'assistant/message', seq: 2, data: { message: { content: [{ type: 'text', text: 'room member reply' }] } } })
    emit({ id: 'sess-sub', header: { origin: 'subagent', cwd: '/work/DS-Bot' } }, { type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text: 'subagent reply' }] } } })
    emit(session, relay(1, 'request'))

    const readChannel = async () => JSON.parse(await tools.get('board_read').execute({ view: 'channel', channel: 'dsh/DS-Bot' }, {}))
    const summary = await until(async () => {
      const value = await readChannel()
      return value.totals.threads === 1 && value.totals.messages === 4 ? value : null
    })
    await waitTicks()
    const after = await readChannel()
    assert.equal(after.totals.threads, 1)
    assert.equal(after.totals.messages, 4)
    const thread = after.threads[0]
    assert.equal(thread.kind, 'session')
    assert.equal(thread.author.name, 'Coder UI')
    assert.equal(thread.title, 'Coder UI 的会话')
    const detail = JSON.parse(await tools.get('board_read').execute({ view: 'thread', id: thread.id }, {}))
    assert.equal(detail.replies.length, 3)
    const request = detail.replies[0]
    assert.equal(request.author.name, 'Chief')
    assert.equal(request.author.kind, 'agent')
    assert.equal(request.text, 'Body 1')
    assert.deepEqual(request.labels, {
      'relay.role': 'request',
      'relay.from': 'Chief',
      'relay.to': 'Coder UI',
      'relay.workRef': 'W12',
    })
    assert.equal(detail.replies[1].author.kind, 'person')
    assert.equal(detail.replies[1].text, 'human question')
    assert.equal(detail.replies[2].author.name, 'Coder UI')
    assert.equal(detail.replies[2].text, 'Coder answer')
    assert.deepEqual(
      summary.participants.map((p) => [p.name, p.kind]).sort(),
      [['Chief', 'agent'], ['Coder UI', 'agent'], [summary.participants.find((p) => p.kind === 'person').name, 'person']],
    )
  } finally {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
})

test('Board backfill inserts missing relay messages, relabels old DSH rows, and is idempotent', async () => {
  const { apply } = await import('../src/board/index.js')
  const baseEvents = [
    { type: 'user/message', seq: 1, time: '2026-12-24T09:00:01.000Z', data: { content: [{ type: 'text', text: 'First human message' }], source: { kind: 'user' } } },
    { type: 'assistant/message', seq: 3, time: '2026-12-24T09:00:03.000Z', data: { message: { content: [{ type: 'text', text: 'Legacy reply' }] } } },
  ]
  const relayEvent = {
    type: 'user/message',
    seq: 2,
    time: '2026-12-24T09:00:02.000Z',
    data: {
      content: [{ type: 'text', text: '[Work #W7 from Coder UI · reply closes work]\nDone with the task' }],
      source: { kind: 'bot', form: 'relay', role: 'report', senderName: 'Coder UI', senderSessionId: 'coder', workRef: 'W7', exchangeId: 'ex-7' },
    },
  }
  const summaries = [
    { sessionId: 'sess-old', cwd: '/work/DS-Bot', updatedAt: '2026-12-24T09:00:00.000Z', origin: 'user' },
    { sessionId: 'sess-room', cwd: '/work/DS-Bot', updatedAt: '2026-12-24T09:00:00.000Z', origin: 'user' },
  ]
  // First start has no roster yet: the Session is mirrored the legacy way (DSH author).
  const first = context({ summaries: [summaries[0]], eventsBySession: { 'sess-old': baseEvents } })
  await apply(first.ctx, { autoDispatch: false })
  try {
    const readChannel = async () => JSON.parse(await first.tools.get('board_read').execute({ view: 'channel', channel: 'dsh/DS-Bot' }, {}))
    await until(async () => (await readChannel()).totals.messages === 3)
    const before = await readChannel()
    assert.equal(before.threads[0].author.name, 'DSH')
    const beforeDetail = JSON.parse(await first.tools.get('board_read').execute({ view: 'thread', id: before.threads[0].id }, {}))
    assert.ok(beforeDetail.replies.some((reply) => reply.author.name === 'DSH'))
  } finally {
    for (const dispose of first.disposers.splice(0).reverse()) dispose()
  }

  // Second start with the roster: relabel old rows and fill in the missing relay once.
  const roster = {
    sessionOwner(sessionId) {
      if (sessionId === 'sess-old') return { botId: 'coder', name: 'Coder UI' }
      if (sessionId === 'sess-room') return { botId: 'coder', name: 'Coder UI', roomId: 'r1' }
      return undefined
    },
  }
  const second = context({
    roster,
    summaries,
    eventsBySession: { 'sess-old': [...baseEvents, relayEvent], 'sess-room': [relayEvent] },
    tables: first.tables,
  })
  await apply(second.ctx, { autoDispatch: false })
  try {
    const readChannel = async () => JSON.parse(await second.tools.get('board_read').execute({ view: 'channel', channel: 'dsh/DS-Bot' }, {}))
    const after = await until(async () => {
      const value = await readChannel()
      const thread = value.threads[0]
      if (!thread) return null
      const detail = JSON.parse(await second.tools.get('board_read').execute({ view: 'thread', id: thread.id }, {}))
      return detail.replies.length === 3 ? { value, detail } : null
    })
    await waitTicks()
    assert.equal(after.value.totals.threads, 1, 'room member Session is not mirrored')
    assert.equal(after.value.totals.messages, 4)
    assert.equal(after.value.threads[0].author.name, 'Coder UI')
    assert.deepEqual(
      after.detail.replies.map((reply) => reply.text),
      ['First human message', 'Done with the task', 'Legacy reply'],
    )
    assert.equal(after.detail.replies[0].author.kind, 'person')
    const report = after.detail.replies[1]
    assert.equal(report.author.name, 'Coder UI')
    assert.equal(report.labels['relay.role'], 'report')
    assert.equal(after.detail.replies[2].author.name, 'Coder UI')
    assert.equal(after.detail.replies[2].author.kind, 'agent')
  } finally {
    for (const dispose of second.disposers.splice(0).reverse()) dispose()
  }
})

test('the Board plugin exposes the narrow dsBoardMirror bridge for room threads', async () => {
  const { apply } = await import('../src/board/index.js')
  const { ctx, tools, disposers } = context()
  await apply(ctx, { autoDispatch: false })
  try {
    const bridge = ctx.get('dsBoardMirror')
    assert.ok(bridge, 'dsBoardMirror service is provided')
    assert.deepEqual(Object.keys(bridge), ['mirrorRoomLine'])
    await bridge.mirrorRoomLine({
      roomId: 'r1',
      roomName: 'Ops',
      workspace: '/work/DS-Bot',
      seq: 1,
      time: Date.parse('2026-12-24T10:00:00.000Z'),
      text: 'hello room',
      author: null,
    })
    await bridge.mirrorRoomLine({
      roomId: 'r1',
      roomName: 'Ops',
      workspace: '/work/DS-Bot',
      seq: 2,
      time: Date.parse('2026-12-24T10:00:01.000Z'),
      text: 'Writer: on it',
      author: 'Writer',
    })
    await bridge.mirrorRoomLine({
      roomId: 'r1',
      roomName: 'Ops',
      workspace: '/work/DS-Bot',
      seq: 2,
      time: Date.parse('2026-12-24T10:00:01.000Z'),
      text: 'Writer: duplicate',
      author: 'Writer',
    })
    await bridge.mirrorRoomLine({
      roomId: 'r2',
      roomName: 'Design',
      seq: 1,
      text: 'no workspace falls back to dsh/DS-Bot',
      author: 'Reviewer',
    })
    const summary = JSON.parse(await tools.get('board_read').execute({ view: 'channel', channel: 'dsh/DS-Bot' }, {}))
    assert.equal(summary.totals.threads, 2)
    assert.equal(summary.totals.messages, 5)
    const ops = summary.threads.find((thread) => thread.title === 'Ops')
    assert.equal(ops.author.name, 'room')
    const detail = JSON.parse(await tools.get('board_read').execute({ view: 'thread', id: ops.id }, {}))
    assert.equal(detail.replies.length, 2)
    assert.equal(detail.replies[0].author.kind, 'person')
    assert.equal(detail.replies[1].author.name, 'Writer')
    assert.equal(detail.replies[1].text, 'Writer: on it')
  } finally {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
})

test('board_read task-timeline aggregates a root task chain and its subtask comments through the tool and read route', async () => {
  const { apply } = await import('../src/board/index.js')
  const { ctx, routes, tools, disposers } = context()
  await apply(ctx, { autoDispatch: false })
  try {
    const boardTask = tools.get('board_task')
    const boardPost = tools.get('board_post')
    const root = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Root task', text: 'Root body', as: 'lead',
    }, {}))
    const child = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Child task', text: 'Child body', needs: [root.id], as: 'lead',
    }, {}))
    const grandchild = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Grandchild task', text: 'Grand body', needs: [child.id], as: 'lead',
    }, {}))
    const other = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Other task', text: 'Other body', as: 'lead',
    }, {}))
    await boardPost.execute({ reply_to: root.id, text: 'root progress', as: 'lead' }, {})
    await boardPost.execute({ reply_to: child.id, text: 'child progress', as: 'coder' }, {})
    await boardPost.execute({ reply_to: grandchild.id, text: 'grandchild progress', as: 'coder' }, {})
    await boardPost.execute({ reply_to: other.id, text: 'other progress', as: 'qa' }, {})

    const postRoute = routes.get('/api/rs-board.post')
    const response = await postRoute.fetch(new Request('http://localhost/api/rs-board.post', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ replyTo: child.id, text: 'human child comment' }),
    }))
    assert.equal(response.status, 200)
    const human = await response.json()
    assert.equal(human.message.thread, child.thread)

    const viaTool = JSON.parse(await tools.get('board_read').execute({ view: 'task-timeline', id: grandchild.id }, {}))
    assert.equal(viaTool.rootId, root.id)
    assert.equal(viaTool.requestedId, grandchild.id)
    assert.equal(viaTool.message.id, root.id)
    assert.equal(viaTool.root.id, root.id)
    assert.deepEqual(viaTool.tasks.map((task) => task.id), [root.id, child.id, grandchild.id])
    assert.deepEqual(viaTool.tasks.map((task) => task.depth), [0, 1, 2])
    assert.deepEqual(viaTool.tasks.map((task) => task.isSubtask), [false, true, true])
    assert.deepEqual(viaTool.replies.map((reply) => [reply.text, reply.taskId, reply.isSubtask, reply.depth]), [
      ['root progress', root.id, false, 0],
      ['child progress', child.id, true, 1],
      ['grandchild progress', grandchild.id, true, 2],
      ['human child comment', child.id, true, 1],
    ])
    assert.equal(viaTool.events.some((event) => event.type === 'task.created' && event.taskId === root.id), true)
    assert.equal(viaTool.events.some((event) => event.type === 'message.posted' && event.taskId === child.id), true)
    assert.equal(viaTool.events.some((event) => event.taskId === other.id), false)
    assert.equal(viaTool.events.some((event) => event.payload?.text === 'other progress'), false)
    assert.equal(viaTool.events.some((event) => event.taskId === grandchild.id && event.type === 'message.posted'), true)
    assert.deepEqual(viaTool.subagentSessions, [])

    const readRoute = routes.get('/api/rs-board.read')
    const routeRes = await readRoute.fetch(new Request(`http://localhost/api/rs-board.read?view=task-timeline&id=${child.id}`))
    assert.equal(routeRes.status, 200)
    const viaRoute = await routeRes.json()
    assert.equal(viaRoute.rootId, root.id)
    assert.equal(viaRoute.requestedId, child.id)
    assert.deepEqual(viaRoute.replies, viaTool.replies)
    assert.deepEqual(viaRoute.tasks, viaTool.tasks)
    assert.equal(tools.get('board_read').parameters.properties.view.enum.includes('task-timeline'), true)
    assert.match(tools.get('board_read').description, /task-timeline/)
    assert.match(tools.get('board_post').description, /reply_to/)
    assert.match(tools.get('board_task').description, /progress comments/i)
  } finally {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
})

test('subagent session events add idempotent task.subagent nodes to the root task timeline without mirroring messages', async () => {
  const { apply } = await import('../src/board/index.js')
  const roster = {
    sessionOwner(sessionId) {
      if (sessionId === 'coder-chat') return { botId: 'bot-coder', name: 'Coder' }
      if (sessionId === 'room-chat') return { botId: 'bot-coder', name: 'Coder', roomId: 'room-1' }
      return undefined
    },
  }
  const { ctx, tools, disposers, listeners } = context({ roster })
  let activation = null
  ctx.subagents.rootOf = (agent) => agent
  ctx.subagents.getProvider = () => ({ capabilities: { agentPreset: true, agentOptions: true } })
  ctx.subagents.listDescendants = async () => []
  ctx.subagents.startActivation = async (spec) => {
    activation = spec
    return { childId: 'sub-dispatched', messageId: 'msg-dispatched' }
  }
  await apply(ctx, { autoDispatch: true })
  try {
    const emit = (session, event) => {
      for (const listener of listeners.get('session/event') || []) listener(session, event)
    }
    const emitEnd = (info) => {
      for (const listener of listeners.get('subagent/end') || []) listener(info)
    }
    const boardTask = tools.get('board_task')
    await tools.get('board_member').execute({
      action: 'create', handle: 'coder', name: 'Coder', role: '代码实现', as: 'lead',
    }, {})
    const exec = { agent: { id: 'root-session', session: { header: { cwd: '/work/DS-Bot' } } } }
    const root = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Root timeline task', text: 'Root body', as: 'lead',
    }, exec))
    const dispatched = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Dispatched child', text: 'Child body', needs: [root.id], as: 'lead', assignee: 'coder',
    }, exec))
    assert.equal(dispatched.task.state, 'waiting')
    await boardTask.execute({ action: 'claim', id: root.id, as: 'lead' }, exec)
    await boardTask.execute({ action: 'complete', id: root.id, as: 'lead', result: 'root done' }, exec)
    assert.ok(activation, 'the assigned child auto-dispatched when its dependency completed')
    const rosterTask = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Coder self task', text: 'Self body', needs: [root.id], as: 'lead', labels: { bot: 'Coder' },
    }, {}))

    emit({
      id: 'sub-dispatched',
      header: { origin: 'subagent', parentSession: 'root-session', label: 'Board task #child: Dispatched child', name: 'coder' },
    }, { type: 'assistant/message', seq: 1, time: Date.parse('2026-12-25T10:00:01.000Z'), data: { message: { content: [{ type: 'text', text: 'sub output' }] } } })
    emit({
      id: 'sub-dispatched',
      header: { origin: 'subagent', parentSession: 'root-session', label: 'Board task #child: Dispatched child', name: 'coder' },
    }, { type: 'assistant/message', seq: 2, time: Date.parse('2026-12-25T10:00:02.000Z'), data: { message: { content: [{ type: 'text', text: 'sub output 2' }] } } })
    emit({
      id: 'sub-roster',
      header: { origin: 'subagent', parentSession: 'coder-chat', label: 'Coder helper' },
    }, { type: 'assistant/message', seq: 1, time: Date.parse('2026-12-25T10:00:03.000Z'), data: { message: { content: [{ type: 'text', text: 'roster output' }] } } })
    // A child of the roster-resolved subagent inherits its task through the parent chain.
    emit({
      id: 'sub-roster-child',
      header: { origin: 'subagent', parentSession: 'sub-roster', name: 'helper' },
    }, { type: 'assistant/message', seq: 1, time: Date.parse('2026-12-25T10:00:04.000Z'), data: { message: { content: [{ type: 'text', text: 'nested helper output' }] } } })
    emit({
      id: 'sub-unknown',
      header: { origin: 'subagent', parentSession: 'unknown-session' },
    }, { type: 'assistant/message', seq: 1, time: Date.parse('2026-12-25T10:00:05.000Z'), data: { message: { content: [{ type: 'text', text: 'unknown output' }] } } })
    emit({
      id: 'sub-room',
      header: { origin: 'subagent', parentSession: 'room-chat' },
    }, { type: 'assistant/message', seq: 1, time: Date.parse('2026-12-25T10:00:06.000Z'), data: { message: { content: [{ type: 'text', text: 'room output' }] } } })

    await until(async () => {
      const value = JSON.parse(await tools.get('board_read').execute({ view: 'task-timeline', id: root.id }, {}))
      return value.subagentSessions.length === 3 ? value : null
    })
    await waitTicks()
    const after = JSON.parse(await tools.get('board_read').execute({ view: 'task-timeline', id: root.id }, {}))
    assert.deepEqual(after.subagentSessions.map((node) => [node.sessionId, node.taskId, node.taskTitle, node.isSubtask, node.depth, node.state]), [
      ['sub-dispatched', dispatched.id, 'Dispatched child', true, 1, 'started'],
      ['sub-roster', rosterTask.id, 'Coder self task', true, 1, 'started'],
      ['sub-roster-child', rosterTask.id, 'Coder self task', true, 1, 'started'],
    ])
    assert.equal(after.subagentSessions[0].parentSessionId, 'root-session')
    assert.equal(after.subagentSessions[0].label, 'Board task #child: Dispatched child')
    assert.equal(after.subagentSessions[0].name, 'coder')
    assert.equal(after.events.filter((event) => event.type === 'task.subagent' && event.payload?.sessionId === 'sub-dispatched').length, 1)
    assert.equal(after.events.some((event) => event.payload?.sessionId === 'sub-unknown' || event.payload?.sessionId === 'sub-room'), false)
    assert.equal(after.events.some((event) => event.type === 'task.dispatched' && event.taskId === dispatched.id), true)
    assert.equal(after.events.some((event) => event.type === 'task.created' && event.taskId === rosterTask.id), true)

    // Subagent messages are not mirrored as ordinary Board threads.
    const threads = JSON.parse(await tools.get('board_read').execute({ view: 'threads' }, {})).threads
    assert.equal(threads.some((row) => row.message.channel === 'dsh/DS-Bot'), false)

    emitEnd({ id: 'sub-dispatched', parentSessionId: 'root-session' })
    const ended = await until(async () => {
      const value = JSON.parse(await tools.get('board_read').execute({ view: 'task-timeline', id: root.id }, {}))
      const node = value.subagentSessions.find((item) => item.sessionId === 'sub-dispatched')
      return node?.state === 'ended' ? value : null
    })
    assert.ok(ended.subagentSessions.find((node) => node.sessionId === 'sub-dispatched').endedAt)
    assert.equal(ended.events.filter((event) => event.type === 'task.subagent' && event.payload?.sessionId === 'sub-dispatched').length, 1)
  } finally {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
})

test('board_task parent hierarchy validates, re-parents canceled tasks, and aggregates the big-task timeline', async () => {
  const { apply } = await import('../src/board/index.js')
  const { ctx, routes, tools, disposers } = context()
  await apply(ctx, { autoDispatch: false })
  try {
    const boardTask = tools.get('board_task')
    const boardPost = tools.get('board_post')
    const big = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Big requirement', text: 'Big body', as: 'lead',
    }, {}))
    const child = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Child', text: 'Child body', parent: big.id, as: 'lead',
    }, {}))
    const grand = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Grandchild', text: 'Grand body', parent: child.id, as: 'lead',
    }, {}))
    const canceled = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Canceled child', text: 'old', parent: big.id, as: 'lead',
    }, {}))
    assert.equal(child.task.parent, big.id)
    assert.equal(child.task.state, 'ready')
    assert.equal(grand.task.parent, child.id)

    await boardTask.execute({ action: 'cancel', id: canceled.id, reason: 'replaced', as: 'lead' }, {})
    const reattached = JSON.parse(await boardTask.execute({
      action: 'parent', id: canceled.id, parent: grand.id, as: 'lead',
    }, {}))
    assert.equal(reattached.task.parent, grand.id)
    assert.equal(reattached.task.state, 'canceled')
    assert.equal(reattached.previous, 'canceled')
    await boardPost.execute({ reply_to: canceled.id, text: 'kept note', as: 'coder' }, {})
    await boardPost.execute({ reply_to: grand.id, text: 'grand progress', as: 'coder' }, {})

    await assert.rejects(
      boardTask.execute({ action: 'create', channel: 'work', text: 'bad parent', parent: '9999', as: 'lead' }, {}),
      /父任务 9999 不存在/,
    )
    await assert.rejects(
      boardTask.execute({ action: 'parent', id: big.id, parent: grand.id, as: 'lead' }, {}),
      /父子关系不能成环/,
    )
    await assert.rejects(
      boardTask.execute({ action: 'parent', id: big.id, parent: big.id, as: 'lead' }, {}),
      /父任务不能是任务自身/,
    )

    const thread = JSON.parse(await tools.get('board_read').execute({ view: 'thread', id: grand.id }, {}))
    assert.equal(thread.message.task.parent, child.id)
    const tasks = JSON.parse(await tools.get('board_read').execute({ view: 'tasks', state: 'all' }, {})).tasks
    assert.equal(tasks.find(row => row.message.id === canceled.id).message.task.parent, grand.id)
    assert.equal(tasks.find(row => row.message.id === big.id).message.task.parent, undefined)

    const viaTool = JSON.parse(await tools.get('board_read').execute({ view: 'task-timeline', id: grand.id }, {}))
    assert.equal(viaTool.rootId, big.id)
    assert.equal(viaTool.requestedId, grand.id)
    assert.deepEqual(viaTool.tasks.map(task => [task.id, task.parent, task.depth]), [
      [big.id, null, 0],
      [child.id, big.id, 1],
      [grand.id, child.id, 2],
      [canceled.id, grand.id, 3],
    ])
    assert.deepEqual(viaTool.replies.map(reply => [reply.text, reply.taskId, reply.parent, reply.depth]), [
      ['kept note', canceled.id, grand.id, 3],
      ['grand progress', grand.id, child.id, 2],
    ])
    assert.equal(
      viaTool.events.some(event => event.type === 'task.parent_changed' && event.taskId === canceled.id && event.payload?.parent === grand.id),
      true,
    )
    assert.equal(viaTool.subagentSessions.length, 0)

    const readRoute = routes.get('/api/rs-board.read')
    const routeRes = await readRoute.fetch(new Request(`http://localhost/api/rs-board.read?view=task-timeline&id=${canceled.id}`))
    assert.equal(routeRes.status, 200)
    const viaRoute = await routeRes.json()
    assert.equal(viaRoute.rootId, big.id)
    assert.equal(viaRoute.requestedId, canceled.id)
    assert.deepEqual(viaRoute.tasks, viaTool.tasks)
    assert.deepEqual(viaRoute.replies, viaTool.replies)

    const cleared = JSON.parse(await boardTask.execute({ action: 'parent', id: canceled.id, as: 'lead' }, {}))
    assert.equal(Object.hasOwn(cleared.task, 'parent'), false)
    assert.equal(cleared.task.state, 'canceled')

    // Completed tasks accept a parent; archived tasks reject parent changes.
    const done = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Done', text: 'done', as: 'lead',
    }, {}))
    await boardTask.execute({ action: 'claim', id: done.id, as: 'lead' }, {})
    await boardTask.execute({ action: 'complete', id: done.id, result: 'ok', as: 'lead' }, {})
    const movedDone = JSON.parse(await boardTask.execute({
      action: 'parent', id: done.id, parent: big.id, as: 'lead',
    }, {}))
    assert.equal(movedDone.task.parent, big.id)
    assert.equal(movedDone.task.state, 'completed')
    const archiveRes = await routes.get('/api/rs-board.archive').fetch(new Request('http://localhost/api/rs-board.archive', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: done.id }),
    }))
    assert.equal(archiveRes.status, 200)
    await assert.rejects(
      boardTask.execute({ action: 'parent', id: done.id, parent: big.id, as: 'lead' }, {}),
      /已归档的任务不能修改父任务/,
    )

    // The delegated task service forwards parent on create and bind.
    const service = ctx.get('dsBotBoard')
    const delegated = await service.createDelegatedTask({
      sessionId: 'sess', cwd: '/work/DS-Bot', from: 'lead', assignee: 'Writer', title: 'Delegated', text: 'body', workRef: 'W1', parent: big.id,
    })
    assert.equal(delegated.parent, big.id)
    const bound = await service.bindDelegatedTask({
      taskId: delegated.id, from: 'lead', assignee: 'Writer', workRef: 'W1', parent: child.id,
    })
    assert.equal(bound.parent, child.id)
    assert.equal(tools.get('board_task').parameters.properties.parent.type, 'string')
    assert.equal(tools.get('board_task').parameters.properties.action.enum.includes('parent'), true)
  } finally {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
})

test('human task comments notify the host service; channels, discussions and Bot posts never wake', async () => {
  const { apply } = await import('../src/board/index.js')
  const { ctx, routes, tools, disposers, services } = context()
  await apply(ctx, { autoDispatch: false })
  try {
    const boardTask = tools.get('board_task')
    const boardPost = tools.get('board_post')
    const calls = []
    services.set('dsBotBoardNotify', {
      async notifyTaskComment(comment) {
        calls.push(comment)
        return { ok: true, notified: [] }
      },
    })
    const postRoute = routes.get('/api/rs-board.post')
    const post = async (body) => {
      const res = await postRoute.fetch(new Request('http://localhost/api/rs-board.post', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }))
      return { status: res.status, body: await res.json() }
    }
    const root = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Big task', text: 'Big body', as: 'lead',
    }, {}))
    const child = JSON.parse(await boardTask.execute({
      action: 'create', channel: 'work', title: 'Child task', text: 'Child body', parent: root.id, as: 'lead',
    }, {}))

    const human = await post({ replyTo: child.id, text: '@Coder please check the timeline' })
    assert.equal(human.status, 200)
    assert.deepEqual(Object.keys(human.body).sort(), ['message', 'ok'])
    assert.equal(human.body.ok, true)
    assert.equal(human.body.message.text, '@Coder please check the timeline')
    assert.equal(calls.length, 1)
    const notified = calls[0]
    assert.equal(notified.messageId, human.body.message.id)
    assert.equal(notified.text, '@Coder please check the timeline')
    assert.equal(typeof notified.author, 'string')
    assert.equal(notified.rootTaskId, root.id)
    assert.equal(notified.rootTaskTitle, 'Big task')
    assert.equal(notified.taskId, child.id)
    assert.equal(notified.taskTitle, 'Child task')

    // The comment is stored once in the subtask thread and aggregates in the root timeline.
    const thread = JSON.parse(await tools.get('board_read').execute({ view: 'thread', id: child.id }, {}))
    assert.equal(thread.replies.length, 1)
    assert.equal(thread.replies[0].id, human.body.message.id)
    const timeline = JSON.parse(await tools.get('board_read').execute({ view: 'task-timeline', id: root.id }, {}))
    assert.equal(timeline.replies.filter(reply => reply.taskId === child.id && reply.text === '@Coder please check the timeline').length, 1)
    assert.equal(timeline.events.filter(event => event.type === 'message.posted' && event.messageId === human.body.message.id).length, 1)
    const taskRows = JSON.parse(await tools.get('board_read').execute({ view: 'tasks', state: 'all' }, {})).tasks
    assert.equal(taskRows.find(row => row.message.id === child.id).message.task.state, 'ready')

    // A root-task comment notifies with task == root.
    const rootComment = await post({ replyTo: root.id, text: 'root level note' })
    assert.equal(rootComment.status, 200)
    assert.equal(calls.length, 2)
    assert.equal(calls[1].rootTaskId, root.id)
    assert.equal(calls[1].rootTaskTitle, 'Big task')
    assert.equal(calls[1].taskId, root.id)
    assert.equal(calls[1].taskTitle, 'Big task')

    // Ordinary channels and discussions never call the notifier.
    const channelPost = await post({ channel: 'work', text: 'channel hello' })
    assert.equal(channelPost.status, 200)
    const discussion = await post({ channel: 'work', text: 'discussion root' })
    const discussionReply = await post({ replyTo: discussion.body.message.id, text: 'discussion reply' })
    assert.equal(discussionReply.status, 200)
    assert.equal(calls.length, 2)

    // Agent/Bot board_post comments never call the notifier.
    await boardPost.execute({ reply_to: child.id, text: 'bot progress', as: 'coder' }, {})
    assert.equal(calls.length, 2)

    // A failing notifier never fails or drops the comment.
    services.set('dsBotBoardNotify', {
      async notifyTaskComment() { throw new Error('wake exploded') },
    })
    const originalWarn = console.warn
    const warnings = []
    console.warn = (...args) => { warnings.push(args.join(' ')) }
    let failedNotify
    try {
      failedNotify = await post({ replyTo: child.id, text: 'comment with failing notify' })
    } finally {
      console.warn = originalWarn
    }
    assert.equal(failedNotify.status, 200)
    assert.equal(failedNotify.body.ok, true)
    assert.equal(failedNotify.body.message.text, 'comment with failing notify')
    assert.ok(warnings.some(line => /human task comment notice failed/.test(line)))
    const afterFailure = JSON.parse(await tools.get('board_read').execute({ view: 'thread', id: child.id }, {}))
    assert.equal(afterFailure.replies.some(reply => reply.text === 'comment with failing notify'), true)

    // A standalone Board with no host notifier safely no-ops.
    services.delete('dsBotBoardNotify')
    const standalone = await post({ replyTo: child.id, text: 'standalone comment' })
    assert.equal(standalone.status, 200)
    assert.equal(standalone.body.ok, true)
  } finally {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
})

// --- Board client behavior (caching, prefetch, poll debounce, visibility) ---

const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve))
}

const channelSummary = (title) => ({
  channel: 'alpha',
  totals: { threads: 1, messages: 2, participants: 1 },
  participants: [{ id: 'dsh', kind: 'agent', handle: 'dsh', name: 'DSH', role: 'Agent' }],
  threads: [
    {
      id: '101',
      thread: '101',
      kind: 'discussion',
      title,
      summary: '',
      author: { id: 'dsh', name: 'DSH' },
      replies: 1,
      lastAt: '2026-12-24T10:00:00.000Z',
      participants: ['dsh'],
      needs: [],
      message: {
        id: '101',
        thread: '101',
        channel: 'alpha',
        text: 'hello alpha',
        author: { id: 'dsh', name: 'DSH' },
        createdAt: '2026-12-24T10:00:00.000Z',
      },
    },
  ],
})

function boardState() {
  return {
    error: '',
    channels: {
      channels: [
        { path: 'alpha', threads: 1, messages: 2 },
        { path: 'beta', threads: 1, messages: 1 },
      ],
      next: null,
    },
    alpha: channelSummary('Alpha 对话'),
    beta: channelSummary('Beta 对话'),
  }
}

function boardResponder(state) {
  return (params) => {
    if (state.error) return { __error: state.error }
    if (params.view === 'status') return { native: true }
    if (params.view === 'channels') return state.channels
    if (params.view === 'channel') {
      if (params.channel === 'alpha') return state.alpha
      if (params.channel === 'beta') return state.beta
      return { channel: params.channel, totals: { threads: 0, messages: 0, participants: 0 }, participants: [], threads: [] }
    }
    return { list: [] }
  }
}

function createBoardHarness(responder) {
  const base = makeStatefulReact()
  let objectSets = 0
  const React = {
    ...base.React,
    useState(init) {
      const [value, set] = base.React.useState(init)
      return [value, (next) => {
        if (next && typeof next === 'object') objectSets += 1
        set(next)
      }]
    },
  }
  const requests = []
  const timers = new Map()
  let timerSeq = 1
  const listeners = new Map()
  const document = {
    hidden: false,
    addEventListener(type, fn) {
      listeners.set(type, [...(listeners.get(type) || []), fn])
    },
    removeEventListener(type, fn) {
      listeners.set(type, (listeners.get(type) || []).filter((item) => item !== fn))
    },
    createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
    head: { appendChild() {} },
  }
  let registration = null
  const sandbox = {
    window: { __ModuleLoader__: { load(entry) { registration = entry } } },
    document,
    URLSearchParams,
    AbortController,
    AbortSignal,
    console,
    setTimeout(fn, ms) {
      const id = timerSeq++
      timers.set(id, { fn, ms })
      return id
    },
    clearTimeout(id) { timers.delete(id) },
    fetch: async (url, options) => {
      const parsed = new URL(String(url), 'http://localhost/')
      const params = Object.fromEntries(parsed.searchParams)
      requests.push({ url: String(url), params, signal: options?.signal, aborted: Boolean(options?.signal?.aborted) })
      const result = await responder(params)
      if (result && result.__error) throw new Error(result.__error)
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(result)) }
    },
  }
  runInNewContext(read('src/board/client.js'), sandbox)
  const plugin = registration.factory(() => React)
  const slots = []
  plugin.apply({
    effect(fn) { fn() },
    sidebarRightTabs: { register() { return () => {} } },
    sidebarRight: { openTab() {} },
    slots: {
      inject(_name, fn) { return fn() },
      register(spec, component) { slots.push({ spec, component }); return () => {} },
    },
  })
  const tab = { visible: true, signal: new AbortController().signal }
  const componentOf = (key) => slots.find((slot) => slot.spec.key === key).component
  function renderPanel(key = 'dsh-rs-board-groups') {
    return base.render(React.createElement(componentOf(key), { useTabInfo: () => ({ tab }) }))
  }
  return {
    renderPanel,
    tab,
    document,
    requests,
    timers,
    objectSets: () => objectSets,
    listenerCount: (type) => (listeners.get(type) || []).length,
    dispatch(type) {
      for (const fn of listeners.get(type) || []) fn()
    },
    unmount: base.unmount,
  }
}

function treeText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(treeText).join(' ')
  if (typeof node === 'object' && node.children) return treeText(node.children)
  return ''
}

function findNode(node, match) {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, match)
      if (found) return found
    }
    return null
  }
  if (match(node)) return node
  return findNode(node.children, match)
}

test('the Board client caches read results, shows loading only once, and prefetches group summaries', async () => {
  const state = boardState()
  const harness = createBoardHarness(boardResponder(state))
  let tree = harness.renderPanel()
  assert.match(treeText(tree), /正在读取 Board…/u, 'first visit without cache shows loading')
  await flush()
  tree = harness.renderPanel()
  assert.doesNotMatch(treeText(tree), /正在读取 Board…/u)
  assert.match(treeText(tree), /# alpha/u)
  await flush()
  const prefetched = harness.requests
    .filter((item) => item.params.view === 'channel')
    .map((item) => item.params.channel)
  assert.deepEqual(prefetched.slice(0, 2), ['alpha', 'beta'], 'channel summaries are prefetched serially')
  assert.equal(
    harness.requests.filter((item) => item.params.view === 'channel' && item.params.channel === 'alpha').length,
    1,
    'each channel summary is prefetched once',
  )
  const row = findNode(tree, (node) => node.props?.className === 'trow clickable')
  assert.ok(row)
  row.props.onClick()
  tree = harness.renderPanel()
  assert.doesNotMatch(treeText(tree), /正在读取 Board…/u, 'a cached group renders without the loading flash')
  assert.match(treeText(tree), /Alpha 对话/u)
  await flush()
  tree = harness.renderPanel()
  assert.match(treeText(tree), /Alpha 对话/u)
  assert.equal(
    harness.requests.filter((item) => item.params.view === 'channel' && item.params.channel === 'alpha').length,
    2,
    'a cached group still refreshes silently in the background',
  )
  harness.unmount()
  tree = harness.renderPanel()
  assert.doesNotMatch(treeText(tree), /正在读取 Board…/u, 'the response cache survives remounting the tab')
  assert.match(treeText(tree), /# alpha/u)
  harness.unmount()
})

test('the Board client renders relay labels as a friendly pill and shows the real Bot author', async () => {
  const root = {
    id: '101',
    thread: '101',
    channel: 'alpha',
    text: 'Please implement this',
    author: { id: 'local:user:tester+Chief', kind: 'agent', name: 'Chief' },
    labels: {
      'relay.role': 'request',
      'relay.from': 'Chief',
      'relay.to': 'Coder UI',
      'relay.workRef': 'W12',
    },
    createdAt: '2026-12-24T10:00:00.000Z',
  }
  const responder = (params) => {
    if (params.view === 'threads') return { threads: [{ id: '101', thread: '101', message: root, first: root, replies: 0, lastAt: root.createdAt }] }
    if (params.view === 'channels') return { channels: [], next: null }
    if (params.view === 'tasks') return { tasks: [], cursor: '0' }
    return { list: [] }
  }
  const harness = createBoardHarness(responder)
  let tree = harness.renderPanel('dsh-rs-board')
  await flush()
  tree = harness.renderPanel('dsh-rs-board')
  const tab = findNode(tree, (node) => node.type === 'button' && treeText(node.children) === '动态')
  assert.ok(tab, 'the 动态 tab renders')
  tab.props.onClick()
  tree = harness.renderPanel('dsh-rs-board')
  await flush()
  tree = harness.renderPanel('dsh-rs-board')
  const text = treeText(tree)
  assert.match(text, /Chief/)
  assert.match(text, /Chief → Coder UI · 任务请求 · #W12/u)
  assert.doesNotMatch(text, /relay\.role=/u)
  harness.unmount()
})

test('the Board client caps channel summary prefetch at 20 and skips repeats', async () => {
  const state = boardState()
  state.channels = {
    channels: Array.from({ length: 25 }, (_, index) => ({
      path: 'c' + String(index).padStart(2, '0'),
      threads: 0,
      messages: 0,
    })),
    next: null,
  }
  const harness = createBoardHarness(boardResponder(state))
  harness.renderPanel()
  await flush()
  harness.renderPanel()
  await flush()
  let channelRequests = harness.requests.filter((item) => item.params.view === 'channel')
  assert.equal(channelRequests.length, 20, 'prefetch is capped at 20 channels')
  assert.deepEqual(
    channelRequests.slice(0, 3).map((item) => item.params.channel),
    ['c00', 'c01', 'c02'],
    'prefetch runs serially in channel order',
  )
  ;[...harness.timers.values()][0].fn()
  await flush()
  channelRequests = harness.requests.filter((item) => item.params.view === 'channel')
  assert.equal(channelRequests.length, 20, 'later polls do not prefetch past the cap')
  harness.unmount()
})

test('the Board client aborts its background prefetch controller on unmount', async () => {
  const state = boardState()
  let release = null
  const harness = createBoardHarness(async (params) => {
    if (params.view === 'channel') await new Promise((resolve) => { release = resolve })
    return boardResponder(state)(params)
  })
  harness.renderPanel()
  await flush()
  harness.renderPanel()
  await flush()
  const request = harness.requests.find((item) => item.params.view === 'channel')
  assert.ok(request, 'channel summary prefetch started')
  assert.equal(request.aborted, false)
  harness.unmount()
  assert.equal(request.signal.aborted, true, 'unmount aborts the prefetch controller')
  release?.()
  await flush()
})

test('the Board client skips setResponse when a 5s poll returns unchanged data and updates on change', async () => {
  const state = boardState()
  const harness = createBoardHarness(boardResponder(state))
  harness.renderPanel()
  await flush()
  harness.renderPanel()
  await flush()
  const baseline = harness.objectSets()
  assert.equal(harness.timers.size, 1)
  assert.equal([...harness.timers.values()][0].ms, 5000)
  ;[...harness.timers.values()][0].fn()
  await flush()
  assert.equal(harness.objectSets(), baseline, 'unchanged poll does not call setResponse')
  assert.equal(harness.timers.size, 1, 'poll reschedules after an unchanged result')
  state.channels = {
    channels: [...state.channels.channels, { path: 'gamma', threads: 1, messages: 1 }],
    next: null,
  }
  ;[...harness.timers.values()][0].fn()
  await flush()
  assert.equal(harness.objectSets(), baseline + 1, 'changed poll updates the board state')
  const tree = harness.renderPanel()
  assert.match(treeText(tree), /# gamma/u)
  harness.unmount()
})

test('the Board client keeps the old list on failure, retries on the poll timer, and recovers on retry', async () => {
  const state = boardState()
  const harness = createBoardHarness(boardResponder(state))
  harness.renderPanel()
  await flush()
  harness.renderPanel()
  await flush()
  state.error = '网络断开'
  ;[...harness.timers.values()][0].fn()
  await flush()
  let tree = harness.renderPanel()
  assert.match(treeText(tree), /网络断开/u)
  assert.match(treeText(tree), /# alpha/u, 'existing data stays visible during a failure')
  assert.equal(harness.timers.size, 1, 'a failed poll still schedules the next retry')
  state.error = ''
  const retry = findNode(tree, (node) => node.type === 'button' && treeText(node.children).includes('重试'))
  assert.ok(retry)
  const before = harness.requests.length
  retry.props.onClick()
  harness.renderPanel()
  await flush()
  tree = harness.renderPanel()
  assert.doesNotMatch(treeText(tree), /网络断开/u)
  assert.ok(harness.requests.length > before, 'the retry button reloads the view')
  assert.match(treeText(tree), /# alpha/u)
  harness.unmount()
})

test('the Board client stops polling while hidden and resumes when visible', async () => {
  const state = boardState()
  const harness = createBoardHarness(boardResponder(state))
  harness.renderPanel()
  await flush()
  harness.renderPanel()
  await flush()
  assert.equal(harness.timers.size, 1)
  assert.equal(harness.listenerCount('visibilitychange'), 1)
  const before = harness.requests.length
  harness.tab.visible = false
  harness.renderPanel()
  assert.equal(harness.timers.size, 0, 'hiding the tab clears its poll timer')
  assert.equal(harness.listenerCount('visibilitychange'), 0, 'hiding the tab removes its visibility listener')
  await flush()
  assert.equal(harness.requests.length, before, 'a hidden tab does not fetch')
  harness.tab.visible = true
  harness.renderPanel()
  await flush()
  assert.ok(harness.requests.length > before, 'showing the tab reloads immediately')
  assert.equal(harness.timers.size, 1)
  const afterShow = harness.requests.length
  harness.document.hidden = true
  ;[...harness.timers.values()][0].fn()
  await flush()
  assert.equal(harness.requests.length, afterShow, 'a hidden document skips the poll')
  assert.equal(harness.timers.size, 0, 'a hidden document does not reschedule')
  harness.document.hidden = false
  harness.dispatch('visibilitychange')
  await flush()
  assert.ok(harness.requests.length > afterShow, 'returning to the page reloads')
  assert.equal(harness.timers.size, 1)
  harness.unmount()
})

test('the Board client caches responses, prefetches group summaries, and debounces polls in source', () => {
  const client = read('src/board/client.js')
  assert.match(client, /const boardCache = new Map\(\)/u)
  assert.match(client, /const cached = boardCache\.get\(key\)/u)
  assert.match(client, /previous\.json !== json/u)
  assert.match(client, /current\.view === 'channels'\) prefetchChannels\(result\.channels\)/u)
  assert.match(client, /if \(!round && !boardCache\.has\(key\)\) setBusy\(true\)/u)
  assert.match(client, /if \(!tab\.visible\) stopPrefetch\(\)/u)
  assert.match(client, /useEffect\(\(\) => \(\) => stopPrefetch\(\), \[\]\)/u)
  assert.match(client, /function JsonDetail/u)
})
