// The bundled lightflow entry (copied from lightflow/integrations/dsh-lightflow) must mount
// from the ds-bot package alone: nine tools, the two same-origin routes and the
// use-lightflow skill, whose SKILL.md sits beside lib/ rather than two levels up.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { lightflowInstallCommand } from '../src/shared/lightflow-release.js'
import { apply, inject, name } from '../src/lightflow/index.js'
import { createClient } from '../src/lightflow/lib/lightflow.js'
import { readSummary } from '../src/lightflow/lib/summary.js'
import { readGraph } from '../src/lightflow/lib/graph.js'
import { SKILL_PATH } from '../src/lightflow/lib/skill.js'

function mount(client) {
  const tools = new Map()
  const routes = []
  const skills = []
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { try { dispose?.() } catch {} } },
    tools: { register(definition) { tools.set(definition.name, definition); return () => {} } },
    webServer: { register(route) { routes.push(route.path); return () => {} } },
    skills: { register(skill) { skills.push(skill.name); return () => {} } },
  }
  apply(ctx, { binary: '', dataDir: '' }, client === undefined ? undefined : { client })
  return { tools, routes, skills }
}

test('the bundled lightflow entry registers its tools, routes and skill', () => {
  const { tools, routes, skills } = mount()

  assert.equal(name, 'lightflow')
  assert.deepEqual(inject, ['tools', 'webServer', 'skills'])
  assert.deepEqual([...tools.keys()].sort(), [
    'lightflow_run_list',
    'lightflow_run_show',
    'lightflow_run_start',
    'lightflow_task_complete',
    'lightflow_task_list',
    'lightflow_task_show',
    'lightflow_workflow_define',
    'lightflow_workflow_list',
    'lightflow_workflow_show',
  ])
  assert.deepEqual(routes, ['/lightflow/summary', '/lightflow/graph'])
  assert.deepEqual(skills, ['use-lightflow'])
})

test('the bundled use-lightflow skill is readable from the package', () => {
  assert.equal(existsSync(SKILL_PATH), true, `${SKILL_PATH} must ship with ds-bot`)
})

test('a host without a skills service still mounts the tools', () => {
  const tools = new Map()
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { try { dispose?.() } catch {} } },
    tools: { register(definition) { tools.set(definition.name, definition); return () => {} } },
    webServer: { register() { return () => {} } },
  }
  apply(ctx, {})
  assert.equal(tools.size, 9)
})

test('the graph route carries the run node fields the panel detail shows', () => {
  const client = {
    run(command) {
      const key = command.join(' ')
      if (key === 'status') return { port: 8787, version: '1.0.0', pid: 1, started_at: '2026-12-11T08:00:00Z', data_dir: '/tmp/lightflow' }
      if (key === 'workflow list') return [{ name: 'review', latest_version: 2, node_count: 2 }]
      if (key === 'workflow show review') {
        return {
          name: 'review',
          description: 'Review a change',
          latest_version: 2,
          definition: {
            policy: { join: 'all', on_failure: 'fail_run' },
            nodes: [
              { id: 'work', type: 'agent', title: 'Work', needs: [], iterations: 2, mode: 'single', join: 'any', on_failure: 'continue', instructions: 'do it' },
              { id: 'plain', type: 'noop', title: 'Plain', needs: ['work'] },
            ],
          },
        }
      }
      if (key === 'run list --workflow review') return [{ id: 'run-1', workflow: 'review', status: 'running', created_at: '2026-12-11T09:00:00Z' }]
      if (key === 'run show run-1') {
        return {
          id: 'run-1',
          workflow: 'review',
          status: 'running',
          progress: { total: 2 },
          created_at: '2026-12-11T09:00:00Z',
          nodes: [
            {
              node_id: 'work',
              task_id: 'task-12345678',
              type: 'agent',
              title: 'Work',
              status: 'succeeded',
              needs: [],
              join: 'all',
              on_failure: 'continue',
              instructions: 'do it',
              output_fields: { result: { type: 'string' } },
              decision: 'approve',
              summary: 'ok',
              content: 'body',
              output: { ok: true },
              actor: 'reviewer',
              error: null,
              waiting_since: '2026-12-11T09:00:00Z',
              not_before: '2026-12-11T09:00:10Z',
              completed_at: '2026-12-11T09:01:30Z',
            },
            { node_id: 'plain', type: 'noop', title: 'Plain', status: 'pending', needs: ['work'] },
          ],
        }
      }
      throw new Error(`unexpected lightflow command: ${key}`)
    },
  }
  const result = readGraph(client, { workflow: 'review' })
  assert.equal(result.status, 200)
  const node = result.body.run.nodes[0]
  assert.equal(node.task_id, 'task-12345678')
  assert.equal(node.join, 'all')
  assert.equal(node.on_failure, 'continue')
  assert.equal(node.instructions, 'do it')
  assert.deepEqual(node.output_fields, { result: { type: 'string' } })
  assert.equal(node.decision, 'approve')
  assert.equal(node.summary, 'ok')
  assert.equal(node.content, 'body')
  assert.deepEqual(node.output, { ok: true })
  assert.equal(node.actor, 'reviewer')
  assert.equal(node.error, null)
  assert.equal(node.waiting_since, '2026-12-11T09:00:00Z')
  assert.equal(node.not_before, '2026-12-11T09:00:10Z')
  assert.equal(node.completed_at, '2026-12-11T09:01:30Z')
  // A run node without the optional fields keeps the payload's shape, not `undefined`.
  const plain = result.body.run.nodes[1]
  assert.equal(plain.task_id, '')
  assert.equal(plain.join, null)
  assert.equal(plain.output_fields, null)
  assert.equal(plain.output, null)
  assert.equal(plain.actor, null)
  assert.equal(plain.waiting_since, null)
  assert.equal(plain.completed_at, null)
  // The definition side carries what the detail needs when the run has no node yet.
  const definition = result.body.definition.nodes[0]
  assert.equal(definition.instructions, 'do it')
  assert.equal(definition.join, 'any')
  assert.equal(definition.on_failure, 'continue')
  assert.equal(definition.iterations, 2)
  assert.equal(result.body.definition.nodes[1].instructions, null)
  // The workflow description is already carried; old CLIs omit the run description.
  assert.equal(result.body.workflow.description, 'Review a change')
  assert.equal(result.body.runs[0].description, null)
  assert.equal(result.body.run.description, null)
})

test('the graph route carries run descriptions from the CLI', () => {
  const client = {
    run(command) {
      const key = command.join(' ')
      if (key === 'status') return { port: 8787, version: '1.0.0', pid: 1, started_at: '2026-12-11T08:00:00Z', data_dir: '/tmp/lightflow' }
      if (key === 'workflow list') return [{ name: 'review', latest_version: 1, node_count: 1 }]
      if (key === 'workflow show review') {
        return {
          name: 'review',
          description: 'Review a change',
          latest_version: 1,
          definition: { policy: { join: 'all', on_failure: 'fail_run' }, nodes: [{ id: 'work', type: 'agent', title: 'Work', needs: [] }] },
        }
      }
      if (key === 'run list --workflow review') {
        return [{ id: 'run-1', workflow: 'review', description: '审查登录改动', status: 'running', created_at: '2026-12-11T09:00:00Z' }]
      }
      if (key === 'run show run-1') {
        return { id: 'run-1', workflow: 'review', description: '审查登录改动', status: 'running', progress: { total: 1 }, created_at: '2026-12-11T09:00:00Z', nodes: [] }
      }
      throw new Error(`unexpected lightflow command: ${key}`)
    },
  }
  const result = readGraph(client, { workflow: 'review', run: 'run-1' })
  assert.equal(result.status, 200)
  assert.equal(result.body.workflow.description, 'Review a change')
  assert.equal(result.body.runs[0].description, '审查登录改动')
  assert.equal(result.body.run.description, '审查登录改动')
})

test('lightflow_run_start requires a description and passes it before --input -', async () => {
  const calls = []
  const client = {
    run(command, input) {
      calls.push({ command, input })
      return { id: 'run-1', description: '审查登录改动', status: 'running' }
    },
  }
  const start = mount(client).tools.get('lightflow_run_start')
  assert.deepEqual(start.parameters.required, ['workflow', 'description'])
  assert.equal(start.parameters.properties.description.type, 'string')
  assert.match(start.description, /description is required/)
  await assert.rejects(() => start.execute({ workflow: 'review', input: {} }), /description must be a non-empty string/)
  await assert.rejects(() => start.execute({ workflow: 'review', description: '   ', input: {} }), /description must be a non-empty string/)
  assert.equal(calls.length, 0)
  await start.execute({ workflow: 'review', description: '审查登录改动', input: { pr: 12 } })
  assert.deepEqual(calls[0].command, ['workflow', 'run', 'review', '--description', '审查登录改动', '--input', '-'])
  assert.deepEqual(JSON.parse(calls[0].input), { pr: 12 })
})

test('Lightflow distinguishes a missing binary from a stopped service and other failures without starting it', () => {
  const summary = readSummary(createClient({ binary: '/nonexistent/ds-bot-test/lightflow' }))
  assert.equal(summary.reason, 'missing')
  assert.match(summary.error, /releases\/tag\/v0\.5\.0/)
  assert.equal(summary.host, `${process.platform}-${process.arch}`)
  for (const [message, reason] of [['daemon is not running (no runtime file at /test)', 'stopped'], ['permission denied', 'unavailable']]) {
    const probes = []
    const result = readSummary({ run(args) { probes.push(args); throw new Error(message) } })
    assert.equal(result.reason, reason)
    assert.deepEqual(probes, [['status']])
  }
})

test('manual setup only uses pinned releases for the DSH host and checks the archive before installing', () => {
  for (const [host, target] of [['linux-x64', 'x86_64-unknown-linux-gnu'], ['linux-arm64', 'aarch64-unknown-linux-gnu'], ['darwin-arm64', 'aarch64-apple-darwin']]) {
    const command = lightflowInstallCommand(host)
    assert.ok(command.includes('lightflow-0.5.0-' + target + '.tar.gz'))
    assert.match(command, /[a-f0-9]{64}/)
    assert.match(command, /(?:sha256sum|shasum -a 256) -c -[\s\S]*tar -xzf[\s\S]*install -m 755[\s\S]*workflow list/)
    assert.doesNotMatch(command, /sudo|mise/)
  }
  for (const host of [undefined, 'win32-x64', 'constructor', 'linux-x64; echo bad', ['linux-arm64']]) {
    assert.equal(lightflowInstallCommand(host), null)
  }
})
