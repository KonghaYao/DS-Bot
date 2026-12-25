import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { manualDirectory } from '../src/host/manual-skills.js'
import { install } from '../src/host/prompt.js'
import { fakeContext } from './fake-ctx.js'
import { install as installBuiltinPacks, BUILTIN_PACKS } from '../src/host/builtin-packs.js'

function start() {
  const ctx = fakeContext()
  const bots = new Map([
    ['main', { name: 'Chief' }],
    ['worker', { name: 'Dev', instructions: 'Check files.' }],
  ])
  install({
    ctx,
    selfOf: id => id === 'group-worker' ? 'worker' : id,
    botOf: id => bots.get(id),
    roomOf: id => id === 'room' ? {} : undefined,
    isMain: id => id === 'main',
  })
  const prompt = id => [
    ctx.sections.get('bot-team-rules').text({ agent: { id } }),
    ctx.sections.get('bot-identity').text({ agent: { id } }),
  ].filter(Boolean).join('\n\n')
  return { ctx, prompt }
}

test('Bots get a scoped progress rule without changing the private/group prompt prefix', (t) => {
  const { ctx, prompt } = start()
  t.after(() => ctx.dispose())
  const rules = [
    '- Only for a direct user request in your own chat that needs several steps: write one short sentence of normal reply text before your first tool call, and make that tool call in the same response. Never start such a task with tools alone or end it with a promise. On long tasks, give brief factual updates only at meaningful milestones, then keep working.',
    '- For "[Work …]" or "[Reply from …]" messages, do not write plans or progress updates: use tools silently, then reply with the answer (or [PASS] when a completed work needs nothing told to the user). Simple answers do not need progress messages.',
    '- In a group chat, the group sees what you write while you work, not only your final reply. For work that takes more than a quick look, start with one short sentence on what you will do, in the same response as your first tool call. After that, write only when you find something the group should know or finish a part of the work, in a sentence or two, not at every step. End with the result. Simple answers need no updates.',
  ]
  for (const id of ['main', 'worker']) {
    for (const rule of rules) {
      assert.ok(prompt(id).split('\n').includes(rule))
      assert.equal(prompt(id).split(rule).length - 1, 1)
    }
  }
  assert.equal(prompt('group-worker'), prompt('worker'))
})

test('the shared Bot prompt distinguishes user mentions from same-group delegation', (t) => {
  const { ctx, prompt } = start()
  t.after(() => ctx.dispose())
  const groupRule = prompt('group-worker').split('\n').find(line => line.startsWith('- Each group has a separate conversation.'))
  assert.match(groupRule, /Group members see your messages as you work/)
  assert.match(groupRule, /The user can address members with @Name/)
  assert.match(groupRule, /Mentions in your replies are for display only/)
  assert.match(groupRule, /Use delegate_work for a concrete task or question/)
  assert.match(groupRule, /Your final answer to a delegated request goes back to its caller automatically/)
  assert.match(groupRule, /use intent "request" and put @Name for each assignee in the tool message/)
  assert.match(groupRule, /A summary of returned results is visible to the group and calls nobody/)
  assert.match(groupRule, /From outside a group use post_to_group/)
})

// 公开#1499: a Bot that is handed a saved path and finds `read` closed to a PDF has to know where to go next.
test('Bots are told how to open a PDF the user attached, once, in the shared prefix', (t) => {
  const { ctx, prompt } = start()
  t.after(() => ctx.dispose())
  for (const id of ['main', 'worker']) {
    const rule = prompt(id).split('\n').filter(line => line.startsWith('- A file the user attaches reaches you as a saved path'))
    assert.equal(rule.length, 1)
    assert.match(rule[0], /read tool opens text files only/)
    assert.match(rule[0], /scanned or not/)
    assert.match(rule[0], /office skill/)
    assert.match(rule[0], /office_render/)
    assert.match(rule[0], /never answer only that the file cannot be read/)
  }
  assert.equal(prompt('group-worker'), prompt('worker'))
})

test('every Bot can read the manual directly when no skill loader is available', (t) => {
  const { ctx, prompt } = start()
  t.after(() => ctx.dispose())
  for (const id of ['main', 'worker', 'group-worker']) {
    assert.ok(prompt(id).includes(JSON.stringify(join(manualDirectory(), 'SKILL.md'))))
    assert.match(prompt(id), /if you have no skill loader, use your read tool/)
    assert.match(prompt(id), /linked references directly/)
  }
})

test('the group relay and non-Bot sessions do not get progress instructions', (t) => {
  const { ctx, prompt } = start()
  t.after(() => ctx.dispose())
  assert.match(prompt('room'), /end your turn with an empty reply/)
  assert.doesNotMatch(prompt('room'), /progress|milestone/)
  assert.equal(prompt('outside'), '')
})

test('only Main Bot gets the ds-bot-maintenance and ds-bot-plugin-dev rules while worker and group-worker stay unchanged', (t) => {
  const { ctx, prompt } = start()
  t.after(() => ctx.dispose())
  const maintenanceRule = '- When the user asks to inspect, diagnose, update, back up, migrate, or repair DS Bot itself, load the ds-bot-maintenance skill before acting, and never edit live team state or DSH files behind a running host.'
  const pluginDevRule = '- When the user asks to build, install, or attach a plugin, MCP server, reusable skill, capability pack, or extension for DS Bot, load the ds-bot-plugin-dev skill before acting.'
  const main = prompt('main')
  assert.equal(main.split(maintenanceRule).length - 1, 1)
  assert.equal(main.split(pluginDevRule).length - 1, 1)
  const worker = prompt('worker')
  assert.doesNotMatch(worker, /ds-bot-maintenance/)
  assert.doesNotMatch(worker, /ds-bot-plugin-dev/)
  assert.equal(prompt('group-worker'), worker)
})

test('Main Bot is told to give a new Bot a short role label, not a two-to-four character one', (t) => {
  const { ctx, prompt } = start()
  t.after(() => ctx.dispose())
  const main = prompt('main')
  assert.match(main, /Give it a short name, a short role label, and concrete instructions\./)
  assert.doesNotMatch(main, /two-to-four/i)
})

test('Main Bot is told to dispatch tracked work through the big-task hierarchy on the DSH Board', (t) => {
  const { ctx, prompt } = start()
  t.after(() => ctx.dispose())
  const main = prompt('main')
  const worker = prompt('worker')
  assert.match(main, /Task-chain dispatch mode is the default for every user requirement on the DSH Board/)
  assert.match(main, /First call board_read\(\{view:"members"\}\) to learn the exact member handles/)
  assert.match(main, /board_read\(\{view:"tasks", state:"all"\}\)/)
  assert.match(main, /Create one root big task \(no parent\) as the container first with board_task\(\{action:"create", title, text, labels\}\)/)
  assert.match(main, /parent set to the big task or an upper subtask rather than more root tasks/)
  assert.match(main, /needs only marks real prerequisites and never replaces parent hierarchy/)
  assert.match(main, /cancel or replace only the affected subtask \(canceled subtasks stay in the hierarchy\) and never cancel or delete the big task/)
  assert.match(main, /complete or archive the big task only after the whole requirement is done/)
  assert.match(main, /Before handing tracked work to a Bot, create the subtask with parent first \(or bind an existing subtask\) and call delegate_work\(to, goal, board_task: subtaskId\)/)
  assert.match(main, /tracked work must not rely on delegate_work auto-creating an isolated root task/)
  assert.match(main, /delegate_work auto-creates and binds a DSH Board task .* only for a simple one-off hand-off when no big task exists/)
  assert.match(main, /Route work by role and do not pile everything onto one Coder/)
  assert.match(main, /Explorer does read-only exploration, diagnosis, and evidence/)
  assert.match(main, /Coder UI \(including Coder UI 2\/3 instances\) owns client, panels, and UI/)
  assert.match(main, /Coder Core \(including Coder Core 2\) owns host, engine, Board host\/shared, and tests/)
  assert.match(main, /Deploy merges and verifies; Quest handles quest work/)
  assert.match(main, /start each task from the latest clean dev HEAD in its own worktree and branch named \.worktrees\/<task-id>-<slug> and task\/<id>-<slug>/)
  assert.match(main, /with node_modules linked for ds-bot, ds-bot\/dev\/harness, and app/)
  assert.match(main, /Never run two tasks concurrently in the same worktree; keep the main workspace for serial work and small fixes/)
  assert.match(main, /edits, builds, tests, and commits only inside that worktree on its branch with an English imperative commit message, the user as author, and no AI co-author, and never pushes, merges, or restarts the host/)
  assert.match(main, /When implementation is ready, Deploy merges the branch into the main workspace dev: resolve conflicts, run tests, lint, build, and eager checks/)
  assert.match(main, /Make the Deploy merge a subtask under the big task or the implementation task with needs set to the implementation task id/)
  assert.match(main, /Chief coordinates the merge order and schedules any needed host restart only after its reply has been sent/)
  assert.match(main, /develop and verify on the web host only and never start the Electron app: run node app\/dev-web\.mjs \(port 56800, data in \.local-data\/\)/)
  assert.match(main, /Changes under ds-bot\/src\/client need only cd app && npm run build and a page refresh, with no host restart/)
  assert.match(main, /only changes to ds-bot\/index\.js or ds-bot\/src\/host\/ need a host restart, scheduled detached via scripts\/dev-web-restart\.sh after the reply is sent/)
  assert.match(main, /Commit finished changes to dev without pushing; never touch ~\/\.dsh or live team JSON\/DSH storage/)
  assert.match(main, /To ask a group for work from outside that group, call post_to_group with intent "request"\. Send it one way only\./)
  assert.match(main, /Orchestrate multi-stage or multi-Bot work on the DSH Board instead of a long chain of delegate_work calls or a Lightflow run/)
  assert.match(main, /When calling board_task\(\{action:"create"\}\), pass a short title in title as the task title and put the full description in text; keep the task title separate from the description\./)
  assert.doesNotMatch(worker, /pass a short title in title as the task title/)
  assert.match(main, /Board auto-dispatches a ready task only when board_task create passes assignee set to a registered member handle \(lowercase\)/)
  assert.match(main, /a plain @name in the task text does NOT dispatch/)
  assert.match(main, /@explorer, @coder, or @deploy/)
  assert.match(main, /set assignee to that lowercase handle only when that member should do the task/)
  assert.match(main, /one task per mentioned member, and split multi-role work by role instead of putting several @names on one task/)
  assert.match(main, /Use Board member auto-dispatch only for tasks explicitly meant for a Board member or subagent or when the user explicitly asks for it/)
  assert.match(main, /DS-Bot self-bootstrap tasks delegate to the team's Bots with delegate_work and board_task bound to an existing subtask, not by default waking a Board member subagent/)
  assert.match(main, /Only ready tasks with an assignee are dispatched; lead is the root dispatcher and is not dispatched/)
  assert.match(main, /block the big task with board_task\(\{action:"block", id, reason\}\) with the concrete question and tell the user; do not guess/)
  assert.match(main, /Board 0\.3\.0 has no unblock action, so after the user answers create new follow-up subtask\(s\) or cancel the blocked big task with a reason/)
  assert.match(main, /Verify dispatch and read completed task results from the Board when needed \(no busy-poll loop\), then report back to the user/)
  assert.match(main, /Use Lightflow only when the user explicitly asks for a Lightflow run or workflow/)
  assert.doesNotMatch(main, /orchestrate it with Lightflow instead of a long chain/)
  assert.doesNotMatch(main, /lightflow_workflow_define|lightflow_run_start|lightflow_task_list|lightflow_task_complete/)
  assert.doesNotMatch(main, /automatically creates and binds a DSH Board task for the work.*do not call board_task create for the same hand-off/)
  assert.doesNotMatch(worker, /board_task|board_read/)
  assert.doesNotMatch(worker, /lightflow_workflow_define/)
  for (const id of ['main', 'worker']) {
    const text = prompt(id)
    assert.match(text, /board_post\(\{ reply_to: taskId, text \}\)/)
    assert.match(text, /root task timeline aggregates them/)
    assert.match(text, /one root big task \(no parent\)/)
    assert.match(text, /canceled subtasks stay in the hierarchy/)
    assert.match(text, /parent marks hierarchy/)
  }
  assert.match(main, /create or use one root big task \(no parent\) as the container/)
  assert.match(main, /parent set to the big task or an upper subtask/)
  assert.match(main, /complete or archive the big task only after the whole requirement is done/)
})

test('Main Bot gets coordination rules with direct-work escape hatches and no retired tool names', (t) => {
  const { ctx, prompt } = start()
  t.after(() => ctx.dispose())
  const main = prompt('main')
  const worker = prompt('worker')
  const groupWorker = prompt('group-worker')
  const rules = [
    '- In your own chat with the user, hand multi-step implementation, test runs, verification, and investigations to a Bot whose role fits via a Board task or delegate_work (or a group via post_to_group with intent "request"). Handle quick looks, short answers, and small fixes directly, or do the work yourself when no fitting Bot exists on the team or the user explicitly asks you to do it yourself. Inside a group chat, complete work assigned to you there.',
    '- Never take over another Bot\'s work or run its commands on your own because it is waiting on an approval or its sandbox — that bypasses the permissions the user set. Tell the user which Bot is waiting and what it needs instead; take over yourself only if the user explicitly asks you to.',
    '- If a delegated Bot appears stalled, check its status once with list_bots. If it is waiting on the user (approval, answer, pause, or verification), leave it open and report it to the user; only when the run itself is genuinely stuck and not waiting on the user, cancel that specific work reference with cancel_work (use stop_bot only if it does not stop) before reassigning to another Bot or reporting to the user, rather than redoing the work yourself.',
    '- While delegated work that returns to you, or a group request that reports back, is running, end your turn instead of polling list_bots or read_group_chat in a loop; its result returns automatically (a single status check when a Bot appears stalled is fine).',
  ]
  for (const rule of rules) {
    assert.equal(main.split(rule).length - 1, 1)
    assert.equal(worker.includes(rule), false)
    assert.equal(groupWorker.includes(rule), false)
  }
  assert.doesNotMatch(main, /\btask_start\b|\bjob_output\b/)
  assert.equal(groupWorker, worker)
})

test('ordinary Bot prompts never direct calls to team-admin tools', (t) => {
  const { ctx, prompt } = start()
  t.after(() => ctx.dispose())
  for (const id of ['worker', 'group-worker']) {
    for (const name of BUILTIN_PACKS['team-admin'].tools) assert.ok(!prompt(id).includes(name), name)
    assert.match(prompt(id), /update_bot changes your own settings/)
    assert.match(prompt(id), /change the group with update_group/)
  }
  for (const name of BUILTIN_PACKS['team-admin'].tools) assert.ok(prompt('main').includes(name), name)
})

test('role-dependent prompt guidance stays frozen until the next turn in both directions', (t) => {
  const ctx = fakeContext()
  t.after(() => ctx.dispose())
  let main = false
  const rt = { ctx, selfOf: id => id, botOf: () => ({ name: 'Writer' }), roomOf: () => undefined, isMain: () => main, isBotSession: () => true }
  installBuiltinPacks(rt)
  install(rt)
  const prompt = () => [
    ctx.sections.get('bot-team-rules').text({ agent: { id: 'worker' } }),
    ctx.sections.get('bot-identity').text({ agent: { id: 'worker' } }),
  ].filter(Boolean).join('\n\n')
  const emit = type => ctx.listeners.get('session/event')[0]({ id: 'worker' }, { type })
  for (const initial of [false, true]) {
    main = initial
    emit('turn/start')
    const before = prompt()
    main = !initial
    assert.equal(prompt(), before)
    emit('turn/end')
    emit('turn/start')
    assert.notEqual(prompt(), before)
    assert.equal(prompt().includes('create_bot'), !initial)
    emit('turn/end')
  }
})
