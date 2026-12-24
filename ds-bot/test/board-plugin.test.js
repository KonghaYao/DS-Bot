// The bundled Board host plugin (copied from dsh-rs-board 0.3.0) must mount from
// the ds-bot package alone: five board_* tools, the /api/rs-board.read route and
// the dsh_board storage domain. Its nested package manifest also carries the
// browser client manifest that DSH Web and the desktop app discover.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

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
    assert.deepEqual([...routes.keys()], ['/api/rs-board.read'])
    const route = routes.get('/api/rs-board.read')
    assert.deepEqual(route.methods, ['GET'])
    const response = await route.fetch(new Request('http://localhost/api/rs-board.read?view=status'))
    assert.equal(response.status, 200)
    const status = await response.json()
    assert.equal(status.native, true)
    const read = JSON.parse(await tools.get('board_read').execute({ view: 'status' }, {}))
    assert.equal(read.native, true)
    const created = JSON.parse(await tools.get('board_task').execute({
      action: 'create',
      channel: 'work',
      text: 'Bundled Board task',
      as: 'qa',
    }, {}))
    assert.equal(created.task.state, 'ready')
    const claimed = JSON.parse(await tools.get('board_task').execute({
      action: 'claim',
      id: created.id,
      as: 'qa',
    }, {}))
    assert.equal(claimed.task.state, 'claimed')
  } finally {
    for (const dispose of disposers.splice(0).reverse()) dispose()
  }
})
