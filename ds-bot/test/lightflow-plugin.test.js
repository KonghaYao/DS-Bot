// The bundled lightflow entry (copied from lightflow/integrations/dsh-lightflow) must mount
// from the ds-bot package alone: nine tools, the two same-origin routes and the
// use-lightflow skill, whose SKILL.md sits beside lib/ rather than two levels up.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import { apply, inject, name } from '../src/lightflow/index.js'
import { SKILL_PATH } from '../src/lightflow/lib/skill.js'

function mount() {
  const tools = new Map()
  const routes = []
  const skills = []
  const ctx = {
    effect(fn) { const dispose = fn(); return () => { try { dispose?.() } catch {} } },
    tools: { register(definition) { tools.set(definition.name, definition); return () => {} } },
    webServer: { register(route) { routes.push(route.path); return () => {} } },
    skills: { register(skill) { skills.push(skill.name); return () => {} } },
  }
  apply(ctx, { binary: '', dataDir: '' })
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
