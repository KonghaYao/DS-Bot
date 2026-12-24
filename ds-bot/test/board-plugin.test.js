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

function context() {
  const tables = Object.fromEntries(
    ['messages', 'events', 'mirror', 'attachments', 'inbox', 'follows', 'schedules', 'watchers', 'schemas', 'grants', 'members', 'meta']
      .map((name) => [name, new MemoryTable()]),
  )
  const opened = []
  const routes = new Map()
  const tools = new Map()
  const disposers = []
  const ctx = {
    effect(execute) {
      const dispose = execute()
      if (typeof dispose === 'function') disposers.push(dispose)
      return () => {}
    },
    on() {
      return () => {}
    },
    get() {
      return undefined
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
        return { items: [] }
      },
      async events() {
        return { records: [] }
      },
    },
    subagents: {
      namesOf() {
        return { self: 'dsh' }
      },
    },
  }
  return { ctx, opened, routes, tools, disposers }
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
  assert.match(client, /会话 = 你和 DSH 的对话/u)
  assert.match(client, /子代理不镜像/u)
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
    assert.deepEqual([...routes.keys()].sort(), ['/api/rs-board.post', '/api/rs-board.read'])
    const route = routes.get('/api/rs-board.read')
    assert.deepEqual(route.methods, ['GET'])
    assert.deepEqual(routes.get('/api/rs-board.post').methods, ['POST'])
    assert.equal(tools.get('board_read').parameters.properties.view.enum.includes('channel'), true)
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
