// The Lightflow Side App's pure model: the panel rows, the merged DAG and its rank
// layout, plus the registration that gives it a strip tab and a `+` menu entry.
// The view itself is a client module that imports DSH's UI primitives, so it is
// probed through the same esbuild boundary the client bundle uses.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const requireFromTest = createRequire(import.meta.url)
const React = requireFromTest('react')
const ReactDOM = requireFromTest('react-dom')
const { renderToStaticMarkup } = requireFromTest('react-dom/server')

const PLUGIN = dirname(dirname(fileURLToPath(import.meta.url)))

const { outputFiles } = await build({
  stdin: {
    contents: "export * from './src/client/lightflow-app.js'\n",
    resolveDir: PLUGIN,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const module = { exports: {} }
runInNewContext(outputFiles[0].text, {
  module, exports: module.exports, console, URL, URLSearchParams, setTimeout, clearTimeout,
  setInterval, clearInterval, AbortController,
  window: { matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {} },
  document: { hidden: false, body: {} },
  localStorage: { getItem: () => null, setItem() {} },
  require: name => (name === 'react' ? React : name === 'react-dom' ? ReactDOM : {}),
})
const app = module.exports
const render = (type, props) => renderToStaticMarkup(React.createElement(type, props))

const workflow = {
  name: 'review-pr',
  description: 'Review a pull request',
  latest_version: 3,
  node_count: 4,
  run_counts: { running: 1, succeeded: 6, failed: 0, cancelled: 1 },
  last_run: { id: 'run-1', status: 'running', created_at: '2026-12-11T09:00:00Z' },
}

test('workflow rows keep the daemon order and drop nameless entries', () => {
  const rows = app.workflowListOf({ workflows: [workflow, { name: '' }, null, { name: 'ship', latest_version: '2', node_count: '5' }] })
  assert.equal(rows.map(row => row.name).join(','), 'review-pr,ship')
  assert.equal(rows[0].description, 'Review a pull request')
  assert.equal(rows[1].description, '')
  assert.equal(rows[0].latest_version, 3)
  assert.equal(rows[0].node_count, 4)
  assert.equal(rows[1].latest_version, 2)
  assert.equal(rows[1].node_count, 5)
  assert.equal(app.runTotalOf(workflow.run_counts), 8)
  assert.equal(app.runTotalOf(undefined), 0)
})

test('the Run prompt names the workflow with the version and node count the daemon gave', () => {
  const rows = app.workflowListOf({ workflows: [workflow] })
  assert.equal(
    app.runPromptOf(rows[0]),
    'Run the Lightflow workflow "review-pr" (v3, 4 nodes). Start it with lightflow_run_start, passing a short readable description of this run as the description argument; poll lightflow_task_list, complete every waiting task, and report the run result.',
  )
  assert.match(app.runPromptOf(rows[0]), /passing a short readable description of this run/)
  assert.match(app.runPromptOf({ name: 'ship', latest_version: 2, node_count: 0 }), /"ship" \(v2\)\./)
  assert.match(app.runPromptOf({ name: 'ship', latest_version: null, node_count: 5 }), /"ship" \(5 nodes\)\./)
  // Whatever the daemon did not report is left out instead of printed as undefined.
  assert.equal(
    app.runPromptOf({ name: 'ship', latest_version: null, node_count: 0 }),
    'Run the Lightflow workflow "ship". Start it with lightflow_run_start, passing a short readable description of this run as the description argument; poll lightflow_task_list, complete every waiting task, and report the run result.',
  )
  for (const row of [{ name: 'a', latest_version: null }, { name: 'b', node_count: null }, { name: 'c', latest_version: '2', node_count: '5' }]) {
    assert.doesNotMatch(app.runPromptOf(row), /undefined/)
  }
  assert.match(app.runPromptOf({ name: 'c', latest_version: '2', node_count: '5' }), /"c" \(v2, 5 nodes\)\./)
  assert.equal(app.runPromptOf(null), '')
  assert.equal(app.runPromptOf({ name: '' }), '')
})

test('the panel follows the first workflow with a run in flight', () => {
  const idle = { name: 'ship', run_counts: { running: 0, succeeded: 2 } }
  const busy = { name: 'review-pr', run_counts: { running: 1, succeeded: 6 } }
  assert.equal(app.activeWorkflowNameOf([idle, busy]), 'review-pr')
  assert.equal(app.activeWorkflowNameOf([idle]), null)
  assert.equal(app.activeWorkflowNameOf([]), null)
  assert.equal(app.activeWorkflowNameOf(undefined), null)
})

test('a workflow lists its own runs newest first, capped, never a foreign run', () => {
  const runs = [
    { id: 'a', workflow: 'review-pr', status: 'succeeded', created_at: '2026-12-11T07:00:00Z' },
    { id: 'b', workflow: 'other', status: 'running', created_at: '2026-12-11T09:00:00Z' },
    { id: 'c', workflow: 'review-pr', status: 'running', created_at: '2026-12-11T08:00:00Z' },
    { id: '', workflow: 'review-pr', status: 'failed', created_at: '2026-12-11T06:00:00Z' },
    { id: 'd', workflow: 'review-pr', status: 'failed', created_at: 'not a date' },
  ]
  const listed = app.runListOf({ runs }, 'review-pr')
  assert.equal(listed.map(run => run.id).join(','), 'c,a,d')
  assert.equal(app.runListOf({ runs }, 'review-pr', 2).map(run => run.id).join(','), 'c,a')
  assert.equal(app.runListOf({ runs }, '', 5).length, 0)
  assert.equal(app.runListOf({ runs }, 'missing').length, 0)
})

test('a run keeps its description, version, end time and progress counts', () => {
  const runs = [
    {
      id: 'run-12345678',
      workflow: 'review-pr',
      workflow_version: 3,
      description: '  Fix the retry loop\nin the client ',
      status: 'succeeded',
      created_at: '2026-12-11T09:00:00Z',
      ended_at: '2026-12-11T09:01:30Z',
      progress: { total: 4, pending: 0, waiting: 0, succeeded: 3, failed: 1, skipped: 0, cancelled: 0 },
    },
    { id: 'old', workflow: 'review-pr', status: 'succeeded', created_at: '2026-12-11T07:00:00Z' },
  ]
  const [run, old] = app.runListOf({ runs }, 'review-pr')
  assert.equal(run.description, 'Fix the retry loop in the client')
  assert.equal(run.workflow_version, 3)
  assert.equal(run.ended_at, '2026-12-11T09:01:30Z')
  assert.equal(JSON.stringify(run.progress), JSON.stringify({ total: 4, pending: 0, waiting: 0, succeeded: 3, failed: 1, skipped: 0, cancelled: 0 }))
  // Old runs stay readable: no description, no end time, no progress.
  assert.equal(old.description, '')
  assert.equal(old.workflow_version, null)
  assert.equal(old.ended_at, '')
  assert.equal(old.progress, null)
  assert.equal(app.runLabelOf(run), 'Fix the retry loop in the client')
  assert.equal(app.runLabelOf(old), 'old')
  // Runs older than the description field borrow their workflow's description for the row.
  assert.equal(app.runLabelOf(old, 'Review a pull request'), 'Review a pull request')
  assert.equal(app.progressOf(null), null)
  assert.equal(app.progressOf({}), null)
  assert.equal(
    JSON.stringify(app.progressOf({ succeeded: 2, waiting: 1 })),
    JSON.stringify({ total: 3, pending: 0, waiting: 1, succeeded: 2, failed: 0, skipped: 0, cancelled: 0 }),
  )
})

test('progress falls back to the DAG node statuses when the run carries none', () => {
  assert.equal(
    JSON.stringify(app.progressOfNodes([{ status: 'succeeded' }, { status: 'running' }, { status: '' }, null, { status: 'pending' }])),
    JSON.stringify({ total: 2, pending: 1, waiting: 0, succeeded: 1, failed: 0, skipped: 0, cancelled: 0 }),
  )
  assert.equal(app.progressOfNodes([]), null)
  assert.equal(app.progressOfNodes(null), null)
})

test('status words and tones cover the daemon statuses', () => {
  assert.equal(app.statusLabel('running'), 'Running')
  assert.equal(app.statusLabel('succeeded'), 'Succeeded')
  assert.equal(app.statusLabel('cancelled'), 'Cancelled')
  assert.equal(app.statusLabel('brand-new-status'), 'brand-new-status')
  assert.equal(app.statusLabel(''), '')
  assert.equal(app.toneOfStatus('running'), 'live')
  assert.equal(app.toneOfStatus('succeeded'), 'ok')
  assert.equal(app.toneOfStatus('failed'), 'bad')
  assert.equal(app.toneOfStatus('waiting'), 'warn')
  assert.equal(app.toneOfStatus('anything-else'), 'idle')
})

test('the DAG merges the definition with the run statuses by node id', () => {
  const graph = {
    workflow: { name: 'review-pr', latest_version: 3 },
    definition: {
      policy: { join: 'all' },
      nodes: [
        { id: 'plan', type: 'agent', title: 'Plan', needs: [] },
        { id: 'work', type: 'agent', title: '', needs: ['plan'], iterations: null, mode: 'single' },
      ],
    },
    run: {
      id: 'run-1',
      status: 'running',
      nodes: [
        { node_id: 'plan', type: 'agent', title: 'Plan', status: 'succeeded', needs: [] },
        { node_id: 'work', type: 'agent', title: 'Implement', status: 'running', needs: ['plan'] },
      ],
    },
  }
  const model = app.dagModelOf(graph)
  assert.equal(model.run.id, 'run-1')
  assert.equal(model.policy.join, 'all')
  assert.equal(model.nodes.map(node => node.id).join(','), 'plan,work')
  assert.equal(model.nodes[0].status, 'succeeded')
  assert.equal(model.nodes[1].title, 'Implement')
  assert.equal(model.nodes[1].needs.join(','), 'plan')
  assert.equal(model.layout.nodes.map(node => node.id).join(','), 'plan,work')
  assert.equal(model.layout.ranks.map(group => group.rank).join(','), '0,1')
})

test('a definition that is gone falls back to the run nodes', () => {
  const graph = {
    workflow: { name: 'w' },
    definition: null,
    run: {
      id: 'r',
      status: 'succeeded',
      nodes: [{ node_id: 'only', type: 'noop', title: 'Only', status: 'succeeded', needs: [] }],
    },
  }
  const model = app.dagModelOf(graph)
  assert.equal(JSON.stringify(model.nodes.map(node => [node.id, node.title, node.status])), JSON.stringify([['only', 'Only', 'succeeded']]))
  assert.equal(model.layout.nodes.length, 1)
})

test('the rank layout groups levels and keeps dependencies below their needs', () => {
  const nodes = [
    { id: 'root', needs: [] },
    { id: 'left', needs: ['root'] },
    { id: 'right', needs: ['root'] },
    { id: 'join', needs: ['left', 'right'] },
    { id: 'orphan', needs: [] },
  ]
  const layout = app.layoutDag(nodes)
  const rank = Object.fromEntries(layout.nodes.map(node => [node.id, node.rank]))
  assert.deepEqual(rank, { root: 0, orphan: 0, left: 1, right: 1, join: 2 })
  assert.equal(layout.ranks.length, 3)
  assert.equal(layout.ranks.map(group => group.nodes.length).join(','), '2,2,1')
  assert.equal(layout.nodes.map(node => node.id).join(','), 'root,orphan,left,right,join')
})

test('a node without a needs list still lays out', () => {
  const layout = app.layoutDag([{ id: 'solo' }])
  assert.equal(layout.nodes.length, 1)
  assert.equal(layout.ranks.length, 1)
  assert.equal(layout.nodes[0].rank, 0)
})

test('a dependency cycle still lays out every node once', () => {
  const layout = app.layoutDag([
    { id: 'a', needs: ['b'] },
    { id: 'b', needs: ['a'] },
  ])
  assert.equal(layout.nodes.length, 2)
  const rail = app.buildFlowGraph(layout.nodes, {})
  assert.ok(Number.isFinite(rail.railWidth) && rail.railWidth > 0)
  // Only a dependency that points down the rows can be drawn; the loop back is skipped.
  assert.equal(rail.edges.length, 1)
})

test('the flow rail draws adjacent dependencies straight and longer ones in a lane', () => {
  const layout = app.layoutDag([
    { id: 'root', needs: [], status: 'succeeded' },
    { id: 'left', needs: ['root'], status: 'running' },
    { id: 'right', needs: ['root'], status: '' },
  ])
  const rail = app.buildFlowGraph(layout.nodes, { root: 24, left: 88, right: 152 })
  assert.equal(rail.edges.length, 2)
  assert.equal(rail.points.map(point => [point.y, point.x].join(':')).join(','), '24:20,88:20,152:20')
  const [direct, lane] = rail.edges
  assert.match(direct.d, /^M [\d.]+ 24 L [\d.]+ 88$/)
  assert.match(lane.d, / Q /)
  assert.equal(rail.railWidth, 34)
  // The running child lights its own dot and the edge into it.
  assert.equal(rail.points[1].tone, 'live')
  assert.equal(direct.tone, 'live')
  assert.equal(lane.tone, '')
})

test('overlapping dependencies take separate lanes, and a failed node tints its edge', () => {
  const layout = app.layoutDag([
    { id: 'root', needs: [] },
    { id: 'a', needs: ['root'] },
    { id: 'b', needs: ['root'] },
    { id: 'c', needs: ['a'], status: 'failed' },
  ])
  const rail = app.buildFlowGraph(layout.nodes, null)
  // root->b spans rows 0..2 and a->c spans 1..3, so they cannot share a lane.
  assert.equal(rail.edges.find(edge => edge.id.endsWith('b')).lane, 0)
  assert.equal(rail.edges.find(edge => edge.id.endsWith('c')).lane, 1)
  assert.equal(rail.railWidth, 48)
  assert.equal(rail.edges.find(edge => edge.id.endsWith('c')).tone, 'bad')
  assert.equal(rail.points.find(point => point.id === 'c').tone, 'bad')
})

test('the flow rail reuses lanes past the cap instead of widening forever', () => {
  const layout = app.layoutDag([
    { id: 'root', needs: [] },
    { id: 'a', needs: ['root'] },
    { id: 'b', needs: ['root'] },
    { id: 'c', needs: ['root'] },
    { id: 'd', needs: ['root'] },
    { id: 'end', needs: ['a', 'b', 'c', 'd'] },
  ])
  const rail = app.buildFlowGraph(layout.nodes, null, { maxLanes: 2 })
  assert.equal(rail.railWidth, 14 + 2 * 14 + 6)
  assert.equal(rail.edges.every(edge => edge.lane < 2), true)
  assert.equal(rail.edges.length, 8)
})

test('LightflowView is now owned by the chat map, with no standalone Side App left', () => {
  assert.equal(typeof app.LightflowView, 'function')
  assert.equal(app.LIGHTFLOW_SIDE_APP, undefined)
})

const richGraph = {
  workflow: { name: 'review-pr', latest_version: 3 },
  definition: {
    policy: { join: 'all', on_failure: 'fail_run' },
    nodes: [
      { id: 'plan', type: 'agent', title: 'Plan', needs: [], join: 'any', on_failure: 'continue', instructions: 'Plan the change', mode: 'single' },
      { id: 'work', type: 'agent', title: 'Implement', needs: ['plan'], iterations: 2, mode: 'board' },
    ],
  },
  run: {
    id: 'run-1',
    description: 'Fix the retry loop',
    status: 'running',
    created_at: '2026-12-11T09:00:00Z',
    progress: { total: 2, pending: 0, waiting: 0, succeeded: 1, failed: 0, skipped: 0, cancelled: 0, running: 1 },
    nodes: [{
      node_id: 'work',
      task_id: 'task-1234567890',
      type: 'agent',
      title: 'Implement',
      status: 'succeeded',
      needs: ['plan'],
      join: 'all',
      on_failure: 'continue',
      instructions: 'Do the work',
      output_fields: { result: { type: 'string' } },
      decision: 'approve',
      summary: 'looks good',
      content: 'changed files',
      output: { ok: true },
      actor: 'reviewer',
      error: null,
      waiting_since: '2026-12-11T09:00:00Z',
      not_before: null,
      completed_at: '2026-12-11T09:01:30Z',
    }],
  },
}

test('the merged node carries every run field the detail reads', () => {
  const model = app.dagModelOf(richGraph)
  const work = model.nodes.find(node => node.id === 'work')
  const plan = model.nodes.find(node => node.id === 'plan')
  assert.equal(work.task_id, 'task-1234567890')
  assert.equal(work.actor, 'reviewer')
  assert.equal(work.join, 'all')
  assert.equal(work.on_failure, 'continue')
  assert.equal(work.instructions, 'Do the work')
  assert.equal(work.output_fields.result.type, 'string')
  assert.equal(work.output.ok, true)
  assert.equal(work.waiting_since, '2026-12-11T09:00:00Z')
  assert.equal(work.completed_at, '2026-12-11T09:01:30Z')
  assert.equal(work.decision, 'approve')
  assert.equal(work.iterations, 2)
  assert.equal(work.mode, 'board')
  // A node the run has not reached yet keeps its definition fields and an empty run half.
  assert.equal(plan.instructions, 'Plan the change')
  assert.equal(plan.join, 'any')
  assert.equal(plan.on_failure, 'continue')
  assert.equal(plan.status, '')
  assert.equal(plan.decision, null)
  // The brief above the DAG reads the run's own description and progress.
  assert.equal(model.run.description, 'Fix the retry loop')
  assert.equal(model.run.progress.succeeded, 1)
})

test('a duration renders in the shortest unit that keeps it readable', () => {
  assert.equal(app.durationBetween('2026-12-11T09:00:00Z', '2026-12-11T09:00:00.400Z'), '400ms')
  assert.equal(app.durationBetween('2026-12-11T09:00:00Z', '2026-12-11T09:00:05Z'), '5s')
  assert.equal(app.durationBetween('2026-12-11T09:00:00Z', '2026-12-11T09:01:30Z'), '1m 30s')
  assert.equal(app.durationBetween('2026-12-11T09:00:00Z', '2026-12-11T11:05:00Z'), '2h 5m')
  assert.equal(app.durationBetween('', '2026-12-11T09:00:00Z'), '')
  assert.equal(app.durationBetween('2026-12-11T09:00:00Z', '2026-12-11T08:00:00Z'), '')
})

test('the node detail resolves dependencies to titles and joins the waiting span', () => {
  const model = app.dagModelOf(richGraph)
  const detail = app.nodeDetailOf(model.nodes.find(node => node.id === 'work'), model.nodes)
  assert.equal(detail.id, 'work')
  assert.equal(detail.title, 'Implement')
  assert.equal(detail.type, 'agent')
  assert.equal(detail.status, 'succeeded')
  assert.equal(detail.statusLabel, 'Succeeded')
  assert.equal(detail.needs.length, 1)
  assert.equal(detail.needs[0].id, 'plan')
  assert.equal(detail.needs[0].title, 'Plan')
  assert.equal(detail.join, 'all')
  assert.equal(detail.onFailure, 'continue')
  assert.equal(detail.actor, 'reviewer')
  assert.equal(detail.taskId, 'task-1234567890')
  assert.equal(detail.waitingSince, '2026-12-11T09:00:00Z')
  assert.equal(detail.completedAt, '2026-12-11T09:01:30Z')
  assert.equal(detail.duration, '1m 30s')
  assert.equal(detail.decision, 'approve')
  assert.equal(detail.summary, 'looks good')
  assert.equal(detail.content, 'changed files')
  assert.equal(detail.output.ok, true)
  assert.equal(detail.outputFields.result.type, 'string')
  assert.equal(detail.instructions, 'Do the work')
  const unreached = app.nodeDetailOf(model.nodes.find(node => node.id === 'plan'), model.nodes)
  assert.equal(unreached.status, '')
  assert.equal(unreached.statusLabel, '')
  assert.equal(unreached.instructions, 'Plan the change')
  assert.equal(unreached.needs.length, 0)
})

test('the workflow row shows version and counts, and its menu items show the description', () => {
  const rows = app.workflowListOf({ workflows: [workflow] })
  const markup = render(app.WorkflowPicker, { workflows: rows, current: rows[0], onPick() {} })
  assert.match(markup, /class="bt-lf-pick"/)
  assert.match(markup, /aria-haspopup="menu"/)
  assert.match(markup, /aria-expanded="false"/)
  assert.match(markup, /review-pr/)
  assert.match(markup, /v3/)
  assert.match(markup, /4 nodes/)
  assert.match(markup, /8 runs/)
  // The menu item carries the description above the counts; the row itself stays one line.
  const option = render(app.WorkflowOption, { workflow: rows[0], selected: false, onPick() {} })
  assert.match(option, /class="bt-lf-opt-meta bt-lf-opt-desc" title="Review a pull request">Review a pull request</)
  assert.match(option, /8 runs/)
  const bareRows = app.workflowListOf({ workflows: [{ name: 'bare', latest_version: 1, node_count: 2 }] })
  const bareOption = render(app.WorkflowOption, { workflow: bareRows[0], selected: false, onPick() {} })
  assert.doesNotMatch(bareOption, /bt-lf-opt-desc/)
  const empty = render(app.WorkflowPicker, { workflows: [], current: null, onPick() {} })
  assert.match(empty, /disabled=""/)
  assert.match(empty, /—/)
})

test('the run row shows the run description and falls back to its short id', () => {
  const described = { id: 'run-12345678', description: 'Fix the retry loop', status: 'running', created_at: '2026-12-11T09:00:00Z' }
  const runs = app.runListOf({ runs: [{ ...described, workflow: 'review-pr' }] }, 'review-pr')
  const markup = render(app.RunPicker, { runs, run: described, onPick() {} })
  assert.match(markup, /bt-lf-pick/)
  assert.match(markup, /class="bt-lf-pick-name">Fix the retry loop</)
  assert.match(markup, /aria-label="Run: Fix the retry loop \(run-1234\)"/)
  assert.match(markup, /title="Fix the retry loop \(run-12345678\)"/)
  // The short hash lives in the title and the menu row, not in the closed row's text.
  assert.doesNotMatch(markup, /bt-lf-run-id/)
  assert.match(markup, /Running/)
  assert.match(markup, /bt-lf-run-time/)
  // The menu row keeps the description as its name and the hash as its meta.
  const option = render(app.RunOption, { run: described, selected: false, onPick() {} })
  assert.match(option, /class="bt-lf-opt-name">Fix the retry loop</)
  assert.match(option, /class="bt-lf-opt-meta bt-lf-mono">run-1234</)
  // Old runs without a description keep the short hash as their name.
  const old = { id: 'run-old', status: 'succeeded', created_at: '2026-12-11T09:00:00Z' }
  const oldMarkup = render(app.RunPicker, { runs: app.runListOf({ runs: [{ ...old, workflow: 'review-pr' }] }, 'review-pr'), run: old, onPick() {} })
  assert.match(oldMarkup, /class="bt-lf-pick-name bt-lf-mono">run-old</)
  assert.match(oldMarkup, /aria-label="Run: run-old"/)
  assert.doesNotMatch(oldMarkup, /bt-lf-run-id/)
  // A run older than the description field borrows its workflow's description on the row.
  const oldRuns = app.runListOf({ runs: [{ ...old, workflow: 'review-pr' }] }, 'review-pr')
  const workflowRow = app.workflowListOf({ workflows: [workflow] })[0]
  const inheritedMarkup = render(app.RunPicker, { runs: oldRuns, run: old, workflow: workflowRow, onPick() {} })
  assert.match(inheritedMarkup, /class="bt-lf-pick-name">Review a pull request</)
  assert.match(inheritedMarkup, /title="Review a pull request \(run-old\)"/)
  const inheritedOption = render(app.RunOption, { run: old, workflow: workflowRow, selected: false, onPick() {} })
  assert.match(inheritedOption, /class="bt-lf-opt-name">Review a pull request</)
  assert.match(inheritedOption, /class="bt-lf-opt-meta bt-lf-mono">run-old</)
  const empty = render(app.RunPicker, { runs: [], run: null, onPick() {} })
  assert.match(empty, /disabled=""/)
})

test('the panel briefs the picked run with its times and progress above the DAG', () => {
  const run = {
    id: 'run-12345678',
    description: 'Fix the retry loop',
    status: 'succeeded',
    created_at: '2026-12-11T09:00:00Z',
    ended_at: '2026-12-11T09:01:30Z',
    progress: { total: 4, pending: 1, waiting: 0, succeeded: 2, failed: 1, skipped: 0, cancelled: 0 },
  }
  const markup = render(app.LightflowBrief, { run })
  assert.match(markup, /class="bt-lf-brief"/)
  assert.match(markup, /bt-lf-brief-time/)
  assert.match(markup, /Created/)
  assert.match(markup, /Ended/)
  assert.match(markup, /Ran for 1m 30s/)
  assert.match(markup, /3\/4/)
  assert.match(markup, /2 Succeeded/)
  assert.match(markup, /1 Failed/)
  assert.match(markup, /1 Pending/)
  assert.match(markup, /bt-lf-seg/)
  // The description and the workflow identity belong to the picker rows, not this strip.
  assert.doesNotMatch(markup, /Fix the retry loop/)
  assert.doesNotMatch(markup, /bt-lf-brief-(name|desc|state|run)/)
  // Progress can come from the DAG when the run object has none.
  const fromNodes = render(app.LightflowBrief, {
    run: { id: 'run-x', status: 'running', created_at: '2026-12-11T09:00:00Z' },
    progress: app.progressOfNodes([{ status: 'succeeded' }, { status: 'pending' }]),
  })
  assert.match(fromNodes, /1\/2/)
  // A run with neither times nor progress leaves no strip, and so does no run at all.
  assert.equal(render(app.LightflowBrief, { run: { id: 'run-bare', status: 'running' } }), '')
  assert.equal(render(app.LightflowBrief, {}), '')
})

test('the node detail renders fields, blocks and the collapsible instructions', () => {
  const model = app.dagModelOf(richGraph)
  const node = model.nodes.find(item => item.id === 'work')
  const markup = render(app.NodeDetail, { node, nodes: model.nodes, onBack() {} })
  assert.match(markup, /class="bt-lf-detail"/)
  assert.match(markup, /aria-label="Back"/)
  assert.match(markup, /Implement/)
  assert.match(markup, /Succeeded/)
  assert.match(markup, /agent/)
  assert.match(markup, />needs</)
  assert.match(markup, />Plan</)
  assert.match(markup, />join</)
  assert.match(markup, />on_failure</)
  assert.match(markup, />actor</)
  assert.match(markup, /task-123/)
  assert.match(markup, />completed_at</)
  assert.match(markup, /1m 30s/)
  assert.match(markup, />decision</)
  assert.match(markup, />approve</)
  assert.match(markup, />summary</)
  assert.match(markup, />output_fields</)
  assert.match(markup, /bt-lf-pre/)
  assert.match(markup, />instructions</)
  assert.match(markup, /aria-expanded="false"/)
  assert.doesNotMatch(markup, /Do the work/)
})

test('a definition-only node detail still shows its definition fields', () => {
  const model = app.dagModelOf(richGraph)
  const plan = model.nodes.find(item => item.id === 'plan')
  const markup = render(app.NodeDetail, { node: plan, nodes: model.nodes, onBack() {}, defaultInstructionsOpen: true })
  assert.match(markup, /Plan/)
  assert.match(markup, />instructions</)
  assert.match(markup, /Plan the change/)
  assert.match(markup, />join</)
  assert.match(markup, />on_failure</)
  assert.doesNotMatch(markup, />task_id</)
})

test('the panel body is the daemon row, then the workflow and run dropdown rows', () => {
  const markup = render(app.LightflowView, { visible: true })
  assert.match(markup, /class="bt-sapp bt-lf"/)
  assert.match(markup, /bt-lf-bar/)
  assert.match(markup, /aria-label="Refresh"/)
  assert.match(markup, /class="bt-lf-pickers"/)
  const picks = markup.match(/class="bt-lf-pick"/g) ?? []
  assert.equal(picks.length, 2)
  // Both pickers and both run actions need an active workflow.
  assert.match(markup, /class="bt-soft bt-soft-sm bt-lf-run"/)
  assert.match(markup, /aria-label="Run"/)
  assert.match(markup, /bt-lf-run"[^>]*>Run</)
  assert.match(markup, /bt-lf-daemon.*bt-lf-refresh.*Add to draft.*bt-lf-run"/)
  assert.doesNotMatch(markup, /Run options|bt-lf-run-menu/)
  assert.equal((markup.match(/disabled=""/g) ?? []).length, 4)
  // Nothing is picked yet, so there is no workflow or run brief.
  assert.doesNotMatch(markup, /bt-lf-brief/)
  assert.doesNotMatch(markup, /bt-lf-list|bt-lf-wf/)
})

test('runs sharing an id prefix have distinct labels in the picker and its menu', () => {
  const runs = [{ id: '01a27ed9-321a-1234' }, { id: '01a27ed9-425b-5678' }]
  assert.match(render(app.RunPicker, { runs, run: runs[0] }), />01a27ed9-321a</)
  assert.match(render(app.RunOption, { runs, run: runs[1] }), />01a27ed9-425b</)
})
