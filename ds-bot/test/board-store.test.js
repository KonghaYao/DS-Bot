import test from 'node:test'
import assert from 'node:assert/strict'
import { BOARD_TABLES, boardTaskPrompt, createBoardStore } from '../src/board/native.js'

class Table {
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

function makeStore(clock) {
  const tables = Object.fromEntries(BOARD_TABLES.map((name) => [name, new Table()]))
  let tick = 0
  let threads = 0
  const store = createBoardStore({
    tables,
    me: {
      actor: 'local:user:tester',
      principal: 'local:user:tester',
      kind: 'person',
      handle: 'tester',
      name: 'tester',
      avatar: null,
      profile: null,
      can: {},
    },
    now: clock || (() => new Date(Date.UTC(2026, 11, 18, 6, 0, tick++))),
    uuid: () => `thread-${threads++}`,
  })
  return { store, tables }
}

test('posts, replies and board views stay consistent', async () => {
  const { store } = makeStore()
  await store.init()
  const root = await store.postMessage({ channel: 'general', text: 'hello board', as: 'qa' })
  const reply = await store.postMessage({ replyTo: root.id, text: 'reply here', as: 'fixer' })
  assert.equal(root.re, null)
  assert.equal(reply.re, root.id)
  assert.equal(reply.thread, root.thread)
  assert.equal(store.read({ view: 'threads' }).threads.length, 1)
  assert.equal(store.read({ view: 'thread', id: root.id }).replies.length, 1)
  assert.equal(store.read({ view: 'channels' }).channels[0].path, 'general')
  assert.equal(store.read({ view: 'channels' }).channels[0].messages, 2)
  assert.equal(store.read({ view: 'actors' }).actors.length, 2)
  assert.ok(store.read({ view: 'actors' }).actors.every((actor) => actor.kind === 'agent'))
  assert.equal(store.read({ view: 'events' }).events.length, 2)
  assert.equal(store.read({ view: 'me' }).name, 'tester')
  assert.equal(store.read({ view: 'status' }).native, true)
  assert.deepEqual(store.read({ view: 'syncs' }), { sources: [], syncs: [], managed: false })
})

test('following a channel feeds the inbox and supports read/snooze actions', async () => {
  const { store } = makeStore()
  await store.init()
  await store.inboxAction({ action: 'follow', channel: 'general' })
  await store.postMessage({ channel: 'general', text: 'agent update', as: 'qa' })
  let inbox = store.read({ view: 'inbox' })
  assert.equal(inbox.items.length, 1)
  assert.equal(inbox.items[0].unread, 1)
  assert.equal(inbox.items[0].first.text, 'agent update')
  assert.deepEqual(inbox.items[0].reasons, ['channel'])

  const thread = inbox.items[0].thread
  await store.inboxAction({ action: 'mark', thread })
  assert.equal(store.read({ view: 'inbox', kind: 'unread' }).items.length, 0)
  assert.equal(store.read({ view: 'inbox', kind: 'read' }).items.length, 1)

  await store.inboxAction({ action: 'snooze', thread, until: '2h' })
  assert.equal(store.read({ view: 'inbox' }).items.length, 0)
  assert.equal(store.read({ view: 'inbox', kind: 'snoozed' }).items.length, 1)
  await store.inboxAction({ action: 'unsnooze', thread })
  assert.equal(store.read({ view: 'inbox' }).items.length, 1)

  await store.inboxAction({ action: 'remove', thread })
  assert.equal(store.read({ view: 'inbox' }).items.length, 0)
})

test('tasks enforce claims, results and dependency readiness', async () => {
  const { store } = makeStore()
  await store.init()
  const first = await store.createTask({ channel: 'work', text: 'first task', as: 'qa' })
  const second = await store.createTask({
    channel: 'work',
    text: 'second task',
    needs: [first.id],
    as: 'qa',
  })
  assert.equal(first.task.state, 'ready')
  assert.equal(second.task.state, 'waiting')
  await assert.rejects(store.taskAction({ action: 'claim', id: second.id, as: 'qa' }), /不能认领/)
  const claimed = await store.taskAction({ action: 'claim', id: first.id, as: 'qa' })
  assert.equal(claimed.task.state, 'claimed')
  assert.equal(claimed.task.claim.actor, 'local:user:tester+qa')
  const done = await store.taskAction({ action: 'complete', id: first.id, as: 'qa', result: 'done' })
  assert.equal(done.task.state, 'completed')
  const open = store.read({ view: 'tasks', state: 'open' })
  assert.equal(open.tasks.length, 1)
  assert.equal(open.tasks[0].message.id, second.id)
  assert.equal(open.tasks[0].message.task.state, 'ready')
  assert.equal(store.read({ view: 'tasks', state: 'completed' }).tasks.length, 1)
  assert.ok(store.read({ view: 'events' }).events.some((event) => event.type === 'task.ready'))
})

test('tasks store an optional trimmed title separate from the description and read views return it', async () => {
  const { store } = makeStore()
  await store.init()
  const untitled = await store.createTask({ channel: 'work', text: 'Full description only', as: 'qa' })
  assert.equal(Object.hasOwn(untitled.task, 'title'), false)
  const titled = await store.createTask({
    channel: 'work',
    title: '  Short   heading  ',
    text: 'Full description line\nSecond detail line',
    as: 'qa',
  })
  assert.equal(titled.task.title, 'Short heading')
  assert.equal(titled.text, 'Full description line\nSecond detail line')

  const tasksRow = store.read({ view: 'tasks' }).tasks.find((row) => row.message.id === titled.id)
  assert.equal(tasksRow.message.task.title, 'Short heading')
  assert.equal(tasksRow.message.text, 'Full description line\nSecond detail line')
  const threadsRow = store.read({ view: 'threads' }).threads.find((row) => row.message.id === titled.id)
  assert.equal(threadsRow.message.task.title, 'Short heading')
  const thread = store.read({ view: 'thread', id: titled.id })
  assert.equal(thread.message.task.title, 'Short heading')
  assert.equal(thread.message.text, 'Full description line\nSecond detail line')
  assert.deepEqual(
    store.read({ view: 'threads', text: 'short heading' }).threads.map((row) => row.message.id),
    [titled.id],
  )

  const blank = await store.createTask({ channel: 'work', title: '   ', text: 'Still no title', as: 'qa' })
  assert.equal(Object.hasOwn(blank.task, 'title'), false)
  const long = await store.createTask({
    channel: 'work',
    title: 'x'.repeat(250),
    text: 'Long title',
    as: 'qa',
  })
  assert.equal(long.task.title, 'x'.repeat(200))
})

test('legacy task records without a title still read and change state', async () => {
  const { store, tables } = makeStore()
  await tables.messages.put('7', {
    id: '7',
    channel: 'work',
    text: 'Legacy task description',
    thread: 't7',
    re: null,
    createdAt: '2026-12-18T06:00:00.000Z',
    labels: { 'board.task': 'ready' },
    by: { actor: 'local:user:tester', principal: 'local:user:tester', profile: 'dsh' },
    author: { kind: 'agent', handle: 'tester/dsh', name: 'dsh' },
    task: {
      state: 'ready',
      owner: 'local:user:tester',
      by: 'local:user:tester',
      for: null,
      assignedBy: { id: 'local:user:tester', kind: 'agent', handle: 'tester/dsh', name: 'dsh' },
      needs: [],
      needsBy: null,
      epoch: 0,
      claim: null,
      blocked: null,
      result: null,
      reason: null,
      dispatch: null,
    },
  })
  await store.init()
  const row = store.read({ view: 'tasks' }).tasks.find((item) => item.message.id === '7')
  assert.equal(row.message.text, 'Legacy task description')
  assert.equal(Object.hasOwn(row.message.task, 'title'), false)
  const claimed = await store.taskAction({ action: 'claim', id: '7', as: 'qa' })
  assert.equal(claimed.task.state, 'claimed')
  assert.equal(Object.hasOwn(claimed.task, 'title'), false)
  const completed = await store.taskAction({ action: 'complete', id: '7', as: 'qa', result: 'done' })
  assert.equal(completed.task.state, 'completed')
  assert.equal(Object.hasOwn(completed.task, 'title'), false)
})

test('task state actions preserve the optional title', async () => {
  const { store } = makeStore()
  await store.init()
  const completed = await store.createTask({ channel: 'work', title: 'Complete title', text: 'Description', as: 'qa' })
  assert.equal((await store.taskAction({ action: 'claim', id: completed.id, as: 'qa' })).task.title, 'Complete title')
  assert.equal(
    (await store.recordTaskDispatch({ id: completed.id, dispatch: { member: 'qa', mode: 'resumed' } })).task.title,
    'Complete title',
  )
  assert.equal((await store.taskAction({ action: 'complete', id: completed.id, as: 'qa', result: 'done' })).task.title, 'Complete title')

  const blocked = await store.createTask({ channel: 'work', title: 'Blocked title', text: 'Description', as: 'qa' })
  assert.equal((await store.taskAction({ action: 'block', id: blocked.id, as: 'qa', reason: 'wait' })).task.title, 'Blocked title')
  const canceled = await store.createTask({ channel: 'work', title: 'Canceled title', text: 'Description', as: 'qa' })
  assert.equal((await store.taskAction({ action: 'cancel', id: canceled.id, as: 'qa', reason: 'stop' })).task.title, 'Canceled title')
  const released = await store.createTask({ channel: 'work', title: 'Released title', text: 'Description', as: 'qa' })
  await store.taskAction({ action: 'claim', id: released.id, as: 'qa' })
  assert.equal((await store.taskAction({ action: 'release', id: released.id, as: 'qa' })).task.title, 'Released title')
  const needs = await store.createTask({ channel: 'work', title: 'Needs title', text: 'Description', as: 'qa' })
  assert.equal((await store.taskAction({ action: 'needs', id: needs.id, as: 'qa', needs: [] })).task.title, 'Needs title')

  const rows = store.read({ view: 'tasks' }).tasks
  for (const [id, title] of [
    [completed.id, 'Complete title'],
    [blocked.id, 'Blocked title'],
    [canceled.id, 'Canceled title'],
    [released.id, 'Released title'],
    [needs.id, 'Needs title'],
  ]) {
    assert.equal(rows.find((row) => row.message.id === id).message.task.title, title)
  }
})

test('expired claims show as ready and can be reclaimed', async () => {
  let at = Date.UTC(2026, 11, 18, 7, 0, 0)
  const { store } = makeStore(() => new Date(at))
  await store.init()
  const task = await store.createTask({ channel: 'work', text: 'lease task', as: 'qa' })
  await store.taskAction({ action: 'claim', id: task.id, as: 'qa' })
  at += 16 * 60_000

  const stale = store.read({ view: 'tasks' }).tasks[0].message
  assert.equal(stale.task.state, 'ready')
  assert.equal(stale.task.claim, null)

  await assert.rejects(
    store.taskAction({ action: 'complete', id: task.id, as: 'qa', result: 'late' }),
    /只有认领者/,
  )
  const reclaimed = await store.taskAction({ action: 'claim', id: task.id, as: 'fixer' })
  assert.equal(reclaimed.task.state, 'claimed')
  assert.equal(reclaimed.task.claim.actor, 'local:user:tester+fixer')
  assert.ok(store.read({ view: 'events' }).events.some((event) => event.type === 'task.expired'))
})

test('assigned tasks include the assignee and only the assignee can claim', async () => {
  const { store } = makeStore()
  await store.init()
  await store.saveMember({ handle: 'reviewer', as: 'lead', create: true })
  const assigned = await store.createTask({
    channel: 'work',
    text: 'assigned task',
    as: 'qa',
    assignee: 'reviewer',
  })
  assert.equal(assigned.task.for, 'local:user:tester+reviewer')
  const actors = store.read({ view: 'actors' }).actors
  assert.ok(actors.some((actor) => actor.handle === 'tester/reviewer'))
  assert.ok(actors.every((actor) => actor.kind === 'agent'))
  await assert.rejects(
    store.taskAction({ action: 'claim', id: assigned.id, as: 'qa' }),
    /任务已指派给 reviewer/,
  )
  const claimed = await store.taskAction({ action: 'claim', id: assigned.id, as: 'reviewer' })
  assert.equal(claimed.task.state, 'claimed')
  assert.equal(claimed.task.claim.actor, 'local:user:tester+reviewer')
})


test('members seed from existing agents and validate task assignees', async () => {
  const { store, tables } = makeStore()
  await tables.messages.put('1', {
    id: '1',
    channel: 'work',
    text: 'hello',
    thread: 't1',
    createdAt: '2026-12-18T06:00:00.000Z',
    labels: {},
    by: { actor: 'local:user:tester+reviewer', principal: 'local:user:tester', profile: 'reviewer' },
    author: { kind: 'agent', handle: 'tester/reviewer', name: 'reviewer' },
  })
  await store.init()
  const seeded = store.read({ view: 'members' }).members
  assert.ok(seeded.some((member) => member.handle === 'reviewer'))
  assert.equal(seeded.find((member) => member.handle === 'reviewer').source, 'seed')

  await assert.rejects(
    store.createTask({ channel: 'work', text: 'bad assignee', as: 'lead', assignee: 'ghost' }),
    /成员 ghost 不存在/,
  )
  const member = await store.saveMember({
    handle: 'researcher',
    name: 'Researcher',
    role: 'research',
    instructions: 'Search and summarize.',
    agentPreset: 'minimal',
    as: 'lead',
    create: true,
  })
  assert.equal(member.agentPreset, 'minimal')
  assert.match(member.actor, /\+researcher$/)
  const task = await store.createTask({
    channel: 'work',
    text: 'research task',
    as: 'lead',
    assignee: 'researcher',
  })
  assert.equal(task.task.for, 'local:user:tester+researcher')
  const listed = store.read({ view: 'members' }).members.find((item) => item.handle === 'researcher')
  assert.equal(listed.tasks, 1)
  assert.equal(listed.agentPreset, 'minimal')
  await assert.rejects(store.removeMember({ handle: 'lead', as: 'lead' }), /不能移除/)
  await assert.rejects(store.removeMember({ handle: 'researcher', as: 'lead' }), /未完成任务/)
})


test('member dispatch prompt carries the task id and text', () => {
  const prompt = boardTaskPrompt(
    { id: '42', text: 'verify the board', task: { state: 'ready' } },
    { handle: 'reviewer', name: 'Reviewer', role: 'reviewer', instructions: 'Stay concise.' },
  )
  assert.match(prompt, /Board 任务 #42/)
  assert.match(prompt, /verify the board/)
  assert.match(prompt, /board_task\(\{ action: "claim", id: "42" \}\)/)
  assert.match(prompt, /Stay concise\./)
  assert.doesNotMatch(prompt, /undefined/)
  assert.doesNotMatch(prompt, /任务标题/)
})

test('member dispatch prompt shows the task title separately from the full description', () => {
  const prompt = boardTaskPrompt(
    { id: '43', text: 'Full description line\nMore detail', task: { state: 'ready', title: 'Short heading' } },
    { handle: 'reviewer', name: 'Reviewer' },
  )
  assert.match(prompt, /Board 任务 #43/)
  assert.match(prompt, /任务标题：Short heading/)
  assert.match(prompt, /任务内容：Full description line\nMore detail/)
})


test('dispatch markers persist, release re-arms, and expired claims clear them', async () => {
  let tick = Date.UTC(2026, 11, 21, 6, 0, 0)
  const { store } = makeStore(() => new Date(tick))
  await store.init()
  await store.saveMember({ handle: 'reviewer', as: 'lead', create: true })
  const task = await store.createTask({ channel: 'work', text: 'dispatchable', as: 'lead', assignee: 'reviewer' })
  const marked = await store.recordTaskDispatch({
    id: task.id,
    dispatch: { member: 'reviewer', sessionId: 's-child', mode: 'started' },
  })
  assert.equal(marked.task.dispatch.sessionId, 's-child')
  let read = store.read({ view: 'tasks', state: 'ready' }).tasks.find((row) => row.message.id === task.id)
  assert.equal(read.message.task.dispatch.mode, 'started')
  await store.taskAction({ action: 'claim', id: task.id, as: 'reviewer' })
  const released = await store.taskAction({ action: 'release', id: task.id, as: 'reviewer' })
  assert.equal(released.task.dispatch, null)
  await store.recordTaskDispatch({ id: task.id, dispatch: { member: 'reviewer', mode: 'started' } })
  await store.taskAction({ action: 'claim', id: task.id, as: 'reviewer' })
  tick += 16 * 60_000
  read = store.read({ view: 'tasks', state: 'ready' }).tasks.find((row) => row.message.id === task.id)
  assert.equal(read.message.task.state, 'ready')
  assert.equal(read.message.task.dispatch, null)
})

test('completing a dependency makes the dependent task ready', async () => {
  const { store } = makeStore()
  await store.init()
  await store.saveMember({ handle: 'reviewer', as: 'lead', create: true })
  const parent = await store.createTask({ channel: 'work', text: 'parent', as: 'lead' })
  const child = await store.createTask({
    channel: 'work',
    text: 'child',
    as: 'lead',
    assignee: 'reviewer',
    needs: [parent.id],
  })
  assert.equal(child.task.state, 'waiting')
  await store.taskAction({ action: 'claim', id: parent.id, as: 'lead' })
  await store.taskAction({ action: 'complete', id: parent.id, as: 'lead', result: 'done' })
  const rows = store.read({ view: 'tasks', state: 'ready' }).tasks
  assert.ok(rows.some((row) => row.message.id === child.id))
})

test('session mirroring is deduplicated and follows title edits', async () => {
  const { store } = makeStore()
  await store.init()
  const root = await store.ensureSessionRoot({
    sessionId: 'session-a',
    title: 'Session title',
    channel: 'dsh/demo',
  })
  await store.mirrorSessionMessage({
    sessionId: 'session-a',
    seq: 1,
    role: 'user',
    text: 'hello dsh',
    time: new Date(Date.UTC(2026, 11, 18, 6, 0, 0)).toISOString(),
  })
  await store.mirrorSessionMessage({
    sessionId: 'session-a',
    seq: 1,
    role: 'user',
    text: 'duplicate',
  })
  await store.mirrorSessionMessage({
    sessionId: 'session-a',
    seq: 2,
    role: 'assistant',
    text: 'hello back',
  })
  const info = store.sessionInfo('session-a')
  assert.equal(info.rootId, root.id)
  const thread = store.read({ view: 'thread', id: info.rootId })
  assert.equal(thread.replies.length, 2)
  assert.equal(thread.replies[0].author.kind, 'person')
  assert.equal(thread.replies[1].author.name, 'DSH')
  await store.updateSessionTitle('session-a', 'Renamed session')
  assert.equal(store.sessionInfo('session-a').title, 'Renamed session')
  assert.equal(store.read({ view: 'threads' }).threads[0].message.labels.kind, 'dsh-session')
})

test('legacy schedules fire once through the native scheduler', async () => {
  const { store, tables } = makeStore()
  await store.init()
  const schedules = tables.schedules.get('all')
  schedules.s1 = {
    id: 's1',
    channel: 'general',
    text: 'scheduled reminder',
    first: '2026-12-18T07:00:00.000Z',
    next: '2026-12-18T07:00:00.000Z',
    state: 'pending',
    sent: 0,
    by: { profile: 'dsh' },
    createdAt: '2026-12-18T06:00:00.000Z',
  }
  await tables.schedules.put('all', schedules)
  assert.equal(store.nextSchedule().id, 's1')
  assert.equal(await store.fireSchedule('s1', Date.parse('2026-12-18T06:59:00.000Z')), null)
  const fired = await store.fireSchedule('s1', Date.parse('2026-12-18T07:00:00.000Z'))
  assert.equal(fired.message.text, 'scheduled reminder')
  assert.equal(fired.schedule.state, 'completed')
  assert.equal(store.nextSchedule(), null)
  assert.ok(store.read({ view: 'events' }).events.some((event) => event.text === undefined && event.message?.text === 'scheduled reminder'))
})

test('repeated schedules align to the next future occurrence', async () => {
  const { store, tables } = makeStore()
  await store.init()
  const schedules = tables.schedules.get('all')
  schedules.s2 = {
    id: 's2',
    channel: 'general',
    text: 'repeat reminder',
    first: '2026-12-18T07:00:00.000Z',
    next: '2026-12-18T07:00:00.000Z',
    every: 60_000,
    state: 'pending',
    sent: 0,
    by: { profile: 'dsh' },
  }
  await tables.schedules.put('all', schedules)
  const fired = await store.fireSchedule('s2', Date.parse('2026-12-18T07:05:00.000Z'))
  assert.equal(fired.message.text, 'repeat reminder')
  assert.equal(fired.schedule.state, 'pending')
  assert.equal(fired.schedule.next, '2026-12-18T07:06:00.000Z')
  assert.equal(fired.schedule.sent, 1)
})

test('schedules with a missing target are canceled instead of retried immediately', async () => {
  const { store, tables } = makeStore()
  await store.init()
  const schedules = tables.schedules.get('all')
  schedules.s9 = {
    id: 's9',
    channel: 'general',
    text: 'missing target',
    re: '999',
    first: '2026-12-18T07:00:00.000Z',
    next: '2026-12-18T07:00:00.000Z',
    state: 'pending',
    sent: 0,
    by: { profile: 'dsh' },
  }
  await tables.schedules.put('all', schedules)
  const fired = await store.fireSchedule('s9', Date.parse('2026-12-18T07:00:00.000Z'))
  assert.equal(fired.message, null)
  assert.equal(fired.schedule.state, 'canceled')
  assert.equal(fired.schedule.next, null)
  assert.equal(fired.schedule.canceled.reason, 'dropped')
  assert.equal(store.nextSchedule(), null)
})

test('channel view aggregates participants, thread types, tasks and activity in one message scan', async () => {
  const { store, tables } = makeStore()
  await store.init()
  await store.saveMember({ handle: 'qa', name: 'QA', role: 'Tester', as: 'lead', create: true })
  await store.saveMember({ handle: 'coder', name: 'Coder', role: 'Implementer', as: 'lead', create: true })
  const human = await store.postMessage({ channel: 'work', text: 'hello group' })
  await store.postMessage({ replyTo: human.id, text: 'agent reply', as: 'qa' })
  const task = await store.createTask({
    channel: 'work',
    title: 'Fix bug',
    text: 'Full task description',
    assignee: 'coder',
    as: 'lead',
  })
  await store.taskAction({ action: 'claim', id: task.id, as: 'coder' })
  const child = await store.createTask({
    channel: 'work',
    title: 'Follow-up',
    text: 'Dependent task body',
    needs: [task.id],
    as: 'lead',
  })
  const session = await store.ensureSessionRoot({ sessionId: 'sess-1', title: 'Session chat', channel: 'work' })
  await store.mirrorSessionMessage({
    sessionId: 'sess-1',
    seq: 1,
    role: 'assistant',
    text: 'DSH acknowledgement',
    time: new Date(Date.UTC(2026, 11, 18, 6, 10, 0)).toISOString(),
  })
  await store.postMessage({ channel: 'other', text: 'other channel message' })

  let scans = 0
  const originalEntries = tables.messages.entries.bind(tables.messages)
  tables.messages.entries = () => {
    scans += 1
    return originalEntries()
  }
  let summary
  try {
    summary = store.read({ view: 'channel', channel: 'work' })
  } finally {
    tables.messages.entries = originalEntries
  }
  assert.equal(scans, 1, 'channel summary scans messages once (no N+1)')
  assert.equal(summary.channel, 'work')
  assert.equal(summary.totals.messages, 6)
  assert.equal(summary.totals.threads, 4)
  assert.equal(summary.totals.participants, summary.participants.length)

  const humanParticipant = summary.participants.find((p) => p.id === 'local:user:tester')
  assert.equal(humanParticipant.kind, 'person')
  assert.equal(humanParticipant.name, 'tester')
  assert.equal(humanParticipant.handle, 'tester')
  assert.equal(humanParticipant.role, '')
  assert.equal(humanParticipant.messages, 1)
  assert.equal(humanParticipant.threads, 1)
  const qa = summary.participants.find((p) => p.id === 'local:user:tester+qa')
  assert.equal(qa.kind, 'agent')
  assert.equal(qa.name, 'QA')
  assert.equal(qa.role, 'Tester')
  assert.equal(qa.messages, 1)
  const coder = summary.participants.find((p) => p.id === 'local:user:tester+coder')
  assert.equal(coder.name, 'Coder')
  assert.equal(coder.role, 'Implementer')
  assert.equal(coder.tasks, 1)
  assert.equal(coder.threads, 1)
  const dsh = summary.participants.find((p) => p.id === 'local:user:tester+dsh')
  assert.equal(dsh.kind, 'agent')
  assert.equal(dsh.name, 'DSH')
  assert.equal(dsh.messages, 2)
  assert.ok(summary.participants.some((p) => p.kind === 'agent' && p.name === 'lead'))

  const discussion = summary.threads.find((item) => item.id === human.id)
  assert.equal(discussion.kind, 'discussion')
  assert.equal(discussion.title, 'hello group')
  assert.equal(discussion.summary, 'hello group')
  assert.equal(discussion.author.kind, 'person')
  assert.equal(discussion.owner.id, humanParticipant.id)
  assert.equal(discussion.replies, 1)
  assert.equal(discussion.last.text, 'agent reply')
  assert.equal(discussion.lastAt, discussion.last.createdAt)
  assert.deepEqual(discussion.participants, ['local:user:tester', 'local:user:tester+qa'].sort())

  const taskThread = summary.threads.find((item) => item.id === task.id)
  assert.equal(taskThread.kind, 'task')
  assert.equal(taskThread.title, 'Fix bug')
  assert.equal(taskThread.summary, 'Full task description')
  assert.equal(taskThread.taskTitle, 'Fix bug')
  assert.equal(taskThread.taskState, 'claimed')
  assert.deepEqual(taskThread.needs, [])
  assert.equal(taskThread.author.kind, 'agent')
  assert.equal(taskThread.author.name, 'lead')
  assert.equal(taskThread.assignee.id, 'local:user:tester+coder')
  assert.equal(taskThread.assignee.role, 'Implementer')
  assert.equal(taskThread.claimant.id, 'local:user:tester+coder')
  assert.equal(taskThread.owner.id, 'local:user:tester+coder')
  assert.equal(taskThread.message.task.title, 'Fix bug')
  assert.equal(taskThread.replies, 0)
  assert.equal(taskThread.last, null)
  assert.equal(taskThread.lastAt, task.createdAt)
  assert.ok(taskThread.participants.includes('local:user:tester+coder'))

  const childThread = summary.threads.find((item) => item.id === child.id)
  assert.equal(childThread.kind, 'task')
  assert.equal(childThread.title, 'Follow-up')
  assert.equal(childThread.taskState, 'waiting')
  assert.deepEqual(childThread.needs, [task.id])

  const sessionThread = summary.threads.find((item) => item.id === session.id)
  assert.equal(sessionThread.kind, 'session')
  assert.equal(sessionThread.title, 'Session chat')
  assert.equal(sessionThread.replies, 1)
  assert.equal(sessionThread.last.text, 'DSH acknowledgement')
  assert.equal(sessionThread.author.name, 'DSH')
  assert.equal(sessionThread.owner.kind, 'agent')
  assert.equal(summary.threads[0].id, session.id, 'newest activity first')
  assert.equal(summary.threads.some((item) => item.title === 'Other channel message'), false)
  assert.throws(() => store.read({ view: 'channel' }), /频道不能为空/)
})

test('postMessage without as writes as the human owner and replyTo resolves thread and channel', async () => {
  const { store } = makeStore()
  await store.init()
  await store.inboxAction({ action: 'follow', channel: 'work' })
  const root = await store.postMessage({ channel: '#work', text: 'human root' })
  assert.equal(root.channel, 'work')
  assert.equal(root.author.kind, 'person')
  assert.equal(root.author.name, 'tester')
  assert.equal(root.by.actor, 'local:user:tester')
  assert.equal(root.by.profile, null)
  const inbox = store.read({ view: 'inbox' }).items.find((item) => item.thread === root.id)
  assert.ok(inbox)
  assert.equal(inbox.unread, 0)
  assert.equal(store.read({ view: 'inbox', kind: 'unread' }).items.length, 0)
  const reply = await store.postMessage({ replyTo: root.id, text: 'human reply' })
  assert.equal(reply.thread, root.thread)
  assert.equal(reply.channel, 'work')
  assert.equal(reply.re, root.id)
  assert.equal(reply.replyTo, null)
  const nested = await store.postMessage({ replyTo: reply.id, text: 'nested reply' })
  assert.equal(nested.thread, root.thread)
  assert.equal(nested.re, root.id)
  assert.equal(nested.replyTo, reply.id)
  const events = store.read({ view: 'events' }).events
  assert.ok(events.some((event) => event.type === 'message.posted' && event.message?.id === root.id))
  assert.equal(events.some((event) => /^(?:task|member)\./.test(event.type)), false)
})

test('status sorting groups task states and keeps ordinary threads last', async () => {
  const { store } = makeStore()
  await store.init()
  const ready = await store.createTask({ channel: 'work', text: 'ready', as: 'qa' })
  await store.createTask({
    channel: 'work',
    text: 'waiting',
    needs: [ready.id],
    as: 'qa',
  })
  const claimed = await store.createTask({ channel: 'work', text: 'claimed', as: 'qa' })
  await store.taskAction({ action: 'claim', id: claimed.id, as: 'qa' })
  const blocked = await store.createTask({ channel: 'work', text: 'blocked', as: 'qa' })
  await store.taskAction({ action: 'block', id: blocked.id, reason: 'wait', as: 'qa' })
  const completed = await store.createTask({ channel: 'work', text: 'completed', as: 'qa' })
  await store.taskAction({ action: 'claim', id: completed.id, as: 'qa' })
  await store.taskAction({ action: 'complete', id: completed.id, as: 'qa' })
  const archived = await store.createTask({ channel: 'work', text: 'archived', as: 'qa' })
  await store.taskAction({ action: 'claim', id: archived.id, as: 'qa' })
  await store.taskAction({ action: 'complete', id: archived.id, as: 'qa' })
  await store.archiveTask(archived.id)
  const canceled = await store.createTask({ channel: 'work', text: 'canceled', as: 'qa' })
  await store.taskAction({ action: 'cancel', id: canceled.id, as: 'qa' })

  assert.deepEqual(
    store.read({ view: 'tasks' }).tasks.map((row) => row.message.task.state),
    ['ready', 'waiting', 'claimed', 'blocked', 'completed', 'canceled', 'archived'],
  )
  assert.deepEqual(
    store.read({ view: 'tasks', sort: 'status-desc' }).tasks.map((row) => row.message.task.state),
    ['archived', 'canceled', 'completed', 'blocked', 'claimed', 'waiting', 'ready'],
  )
  assert.equal(Number(store.read({ view: 'tasks', sort: 'time' }).tasks[0].message.id), Number(canceled.id))

  await store.inboxAction({ action: 'follow', channel: 'work' })
  const normal = await store.postMessage({ channel: 'work', text: 'ordinary thread', as: 'qa' })
  await store.ensureSessionRoot({ sessionId: 'sort-session', title: 'Sort session', channel: 'work' })
  const threadStates = store
    .read({ view: 'threads', sort: 'status' })
    .threads.map((row) => {
      if (row.message.task) return row.message.task.state
      return row.message.labels?.kind === 'dsh-session' ? 'session' : 'message'
    })
  assert.equal(threadStates.at(-1), 'message')
  assert.ok(threadStates.indexOf('session') < threadStates.indexOf('message'))
  assert.equal(threadStates.filter((state) => state === 'message').length, 1)
  const inbox = store.read({ view: 'inbox', sort: 'status' }).items
  assert.equal(inbox.at(-1).first.id, normal.id)
})

test('archive moves only completed tasks to archived with events and is idempotent', async () => {
  const { store, tables } = makeStore()
  await store.init()
  const task = await store.createTask({ channel: 'work', title: 'Archive title', text: 'body', as: 'qa' })
  const post = await store.postMessage({ channel: 'work', text: 'not a task', as: 'qa' })
  await assert.rejects(
    store.archiveTask(task.id),
    (error) => /只有已完成的任务可以归档/u.test(error.message) && error.statusCode === 409,
  )
  await assert.rejects(store.archiveTask('9999'), /不存在/u)
  await assert.rejects(store.archiveTask(post.id), /不是任务/u)
  assert.equal(store.read({ view: 'tasks', state: 'archived' }).tasks.length, 0)

  await store.taskAction({ action: 'claim', id: task.id, as: 'qa' })
  const completed = await store.taskAction({ action: 'complete', id: task.id, as: 'qa', result: 'done' })
  const versionBefore = completed.message.version
  const revisionBefore = completed.message.revision

  const archived = await store.archiveTask(task.id)
  assert.equal(archived.changed, true)
  assert.equal(archived.previous, 'completed')
  assert.equal(archived.task.state, 'archived')
  assert.equal(archived.task.title, 'Archive title')
  assert.equal(archived.message.labels['board.task'], 'archived')
  assert.equal(archived.message.version, versionBefore + 1)
  assert.equal(archived.message.revision, revisionBefore + 1)
  assert.equal(tables.messages.get(task.id).task.state, 'archived')
  const archivedEvents = () => store.read({ view: 'events' }).events
    .filter((event) => event.type === 'task.archived' && event.message?.id === task.id)
  assert.equal(archivedEvents().length, 1)
  assert.equal(archivedEvents()[0].payload.state, 'archived')

  const repeated = await store.archiveTask(task.id)
  assert.equal(repeated.changed, false)
  assert.equal(repeated.task.state, 'archived')
  assert.equal(repeated.message.version, versionBefore + 1)
  assert.equal(archivedEvents().length, 1)

  const archivedRows = store.read({ view: 'tasks', state: 'archived' }).tasks
  assert.equal(archivedRows.some((row) => row.message.id === task.id), true)
  assert.equal(store.read({ view: 'tasks', state: 'all' }).tasks.some((row) => row.message.id === task.id), true)
  assert.equal(store.read({ view: 'tasks', state: 'open' }).tasks.some((row) => row.message.id === task.id), false)

  await assert.rejects(store.taskAction({ action: 'archive', id: task.id, as: 'qa' }), /未知任务动作/u)
  await assert.rejects(store.taskAction({ action: 'claim', id: task.id, as: 'qa' }), /不能认领/u)
  await assert.rejects(store.taskAction({ action: 'block', id: task.id, as: 'qa', reason: 'x' }), /任务已结束/u)
  await assert.rejects(store.taskAction({ action: 'cancel', id: task.id, as: 'qa', reason: 'x' }), /完成的任务不能取消/u)
  await assert.rejects(store.taskAction({ action: 'needs', id: task.id, as: 'qa', needs: [] }), /任务已结束/u)
  assert.equal(store.read({ view: 'thread', id: task.id }).message.task.state, 'archived')
})

test('delegated work tasks start claimed for the assigned Bot with work labels and no inbox noise', async () => {
  let clock = Date.UTC(2026, 11, 18, 6, 0, 0)
  const { store } = makeStore(() => new Date(clock))
  await store.init()
  const message = await store.createDelegatedTask({
    channel: 'dsh/work',
    title: '  Delegated   heading  ',
    text: 'Full delegated goal',
    as: 'Chief',
    assignee: 'Writer',
    tags: { source: 'delegate_work', work: 'W1', bot: 'Writer', from: 'Chief' },
  })
  assert.equal(message.task.state, 'claimed')
  assert.equal(message.task.title, 'Delegated heading')
  assert.equal(message.task.for, 'local:user:tester+Writer')
  assert.equal(message.task.claim.actor, 'local:user:tester+Writer')
  assert.equal(message.task.claim.until, null)
  assert.equal(message.task.dispatch, null)
  assert.equal(message.author.name, 'Chief')
  assert.equal(message.by.actor, 'local:user:tester+Chief')
  assert.deepEqual(message.labels, {
    source: 'delegate_work',
    work: 'W1',
    bot: 'Writer',
    from: 'Chief',
    'board.task': 'claimed',
  })
  assert.equal(store.read({ view: 'inbox' }).items.length, 0, 'creating the task adds no inbox item')
  assert.equal(store.findDelegatedTask('W1').id, message.id)
  assert.equal(store.findDelegatedTask('#w1').id, message.id)
  assert.equal(store.findDelegatedTask('W99'), null)

  // The claim has no expiry, so the Board keeps showing the task as claimed later.
  clock += 365 * 24 * 60 * 60 * 1000
  const row = store.read({ view: 'tasks', state: 'claimed' }).tasks.find((item) => item.message.id === message.id)
  assert.equal(row.message.task.state, 'claimed')
  assert.equal(row.message.task.claim.until, null)
})

test('binding a delegated task claims a ready task for the Bot and attaches work labels', async () => {
  const { store } = makeStore()
  await store.init()
  const existing = await store.createTask({ channel: 'work', title: 'Existing heading', text: 'Existing body', as: 'qa' })
  const bound = await store.bindDelegatedTask({
    id: existing.id,
    assignee: 'Writer',
    workRef: 'W3',
    tags: { source: 'delegate_work', work: 'W3', bot: 'Writer', from: 'Chief' },
  })
  assert.equal(bound.changed, true)
  assert.equal(bound.task.state, 'claimed')
  assert.equal(bound.task.title, 'Existing heading')
  assert.equal(bound.task.for, 'local:user:tester+Writer')
  assert.equal(bound.task.claim.actor, 'local:user:tester+Writer')
  assert.equal(bound.task.claim.until, null)
  assert.equal(bound.message.labels.work, 'W3')
  assert.equal(bound.message.labels['board.task'], 'claimed')
  assert.equal(store.findDelegatedTask('W3').id, existing.id)

  // An already claimed task keeps its existing claimant; only the linkage labels are added.
  const other = await store.createDelegatedTask({
    channel: 'work',
    text: 'Other task',
    as: 'Chief',
    assignee: 'Tester',
    tags: { source: 'other', work: 'old' },
  })
  assert.equal(other.task.claim.actor, 'local:user:tester+Tester')
  const relinked = await store.bindDelegatedTask({
    id: other.id,
    assignee: 'Writer',
    workRef: 'W4',
    tags: { source: 'delegate_work', work: 'W4', bot: 'Tester', from: 'Chief' },
  })
  assert.equal(relinked.task.state, 'claimed')
  assert.equal(relinked.task.for, 'local:user:tester+Tester')
  assert.equal(relinked.task.claim.actor, 'local:user:tester+Tester')
  assert.equal(relinked.message.labels.work, 'W4')
})

test('settling a delegated task completes, blocks or cancels it idempotently', async () => {
  const { store } = makeStore()
  await store.init()
  const first = await store.createDelegatedTask({
    channel: 'work', text: 'first', as: 'Chief', assignee: 'Writer',
    tags: { source: 'delegate_work', work: 'W1', bot: 'Writer', from: 'Chief' },
  })
  const waiting = await store.createTask({ channel: 'work', text: 'after first', needs: [first.id], as: 'qa' })
  assert.equal(waiting.task.state, 'waiting')
  const completed = await store.updateDelegatedTask({ workRef: 'W1', outcome: 'done', result: 'Final answer' })
  assert.equal(completed.changed, true)
  assert.equal(completed.task.state, 'completed')
  assert.equal(completed.task.result, 'Final answer')
  assert.equal(completed.task.claim, null)
  assert.equal(completed.message.labels['board.task'], 'completed')
  assert.equal(store.read({ view: 'tasks', state: 'ready' }).tasks.some((row) => row.message.id === waiting.id), true)

  const again = await store.updateDelegatedTask({ id: first.id, outcome: 'done', result: 'changed' })
  assert.equal(again.changed, false)
  assert.equal(again.task.result, 'Final answer')

  await store.createDelegatedTask({
    channel: 'work', text: 'second', as: 'Chief', assignee: 'Writer',
    tags: { source: 'delegate_work', work: 'W2', bot: 'Writer', from: 'Chief' },
  })
  const blocked = await store.updateDelegatedTask({ workRef: 'W2', outcome: 'failed', reason: 'boom' })
  assert.equal(blocked.task.state, 'blocked')
  assert.equal(blocked.task.blocked.reason, 'boom')
  assert.equal(blocked.task.claim, null)
  assert.equal(blocked.message.labels['board.task'], 'blocked')
  const blockedAgain = await store.updateDelegatedTask({ workRef: 'W2', outcome: 'failed', reason: 'boom' })
  assert.equal(blockedAgain.changed, false)

  const third = await store.createDelegatedTask({
    channel: 'work', text: 'third', as: 'Chief', assignee: 'Writer',
    tags: { source: 'delegate_work', work: 'W3', bot: 'Writer', from: 'Chief' },
  })
  const canceled = await store.updateDelegatedTask({ id: third.id, outcome: 'stopped', reason: 'user cancelled' })
  assert.equal(canceled.task.state, 'canceled')
  assert.equal(canceled.task.reason, 'user cancelled')
  assert.equal(canceled.task.claim, null)
  assert.equal(canceled.message.labels['board.task'], 'canceled')
  const canceledAgain = await store.updateDelegatedTask({ id: third.id, outcome: 'canceled', reason: 'user cancelled' })
  assert.equal(canceledAgain.changed, false)
  assert.equal(await store.updateDelegatedTask({ workRef: 'W99', outcome: 'done' }), null)
})

test('session mirroring keeps real Bot authors, relay labels, and relabels legacy DSH rows once', async () => {
  const { store } = makeStore()
  await store.init()
  const root = await store.ensureSessionRoot({ sessionId: 'sess-owner', title: 'Coder UI chat', channel: 'work' })
  await store.mirrorSessionMessage({
    sessionId: 'sess-owner',
    seq: 1,
    role: 'assistant',
    text: 'legacy reply',
    time: new Date(Date.UTC(2026, 11, 18, 6, 0, 1)).toISOString(),
  })
  await store.mirrorSessionMessage({
    sessionId: 'sess-owner',
    seq: 2,
    role: 'user',
    text: 'hello',
    time: new Date(Date.UTC(2026, 11, 18, 6, 0, 2)).toISOString(),
  })
  const first = await store.relabelSession({ sessionId: 'sess-owner', owner: 'Coder UI' })
  assert.equal(first.updated, 2)
  const second = await store.relabelSession({ sessionId: 'sess-owner', owner: 'Coder UI' })
  assert.equal(second.updated, 0)
  assert.equal(store.read({ view: 'thread', id: root.id }).message.author.name, 'Coder UI')

  const relay = await store.mirrorSessionMessage({
    sessionId: 'sess-owner',
    seq: 3,
    role: 'relay',
    text: 'Please implement #340',
    time: new Date(Date.UTC(2026, 11, 18, 6, 0, 3)).toISOString(),
    author: 'Chief',
    labels: { 'relay.role': 'request', 'relay.from': 'Chief', 'relay.to': 'Coder UI', 'relay.workRef': 'W12' },
  })
  const duplicate = await store.mirrorSessionMessage({
    sessionId: 'sess-owner',
    seq: 3,
    role: 'relay',
    text: 'duplicate',
    author: 'Chief',
  })
  assert.equal(duplicate.id, relay.id)
  const thread = store.read({ view: 'thread', id: root.id })
  assert.equal(thread.replies.length, 3)
  assert.equal(thread.replies[0].author.name, 'Coder UI')
  assert.equal(thread.replies[0].author.kind, 'agent')
  assert.equal(thread.replies[1].author.kind, 'person')
  assert.equal(thread.replies[2].author.name, 'Chief')
  assert.equal(thread.replies[2].author.kind, 'agent')
  assert.deepEqual(thread.replies[2].labels, {
    'relay.role': 'request',
    'relay.from': 'Chief',
    'relay.to': 'Coder UI',
    'relay.workRef': 'W12',
  })
  assert.deepEqual(store.mirroredSessionIds(), ['sess-owner'])
  const summary = store.read({ view: 'channel', channel: 'work' })
  assert.deepEqual(
    summary.participants.map((p) => [p.name, p.kind]).sort(),
    [['Chief', 'agent'], ['Coder UI', 'agent'], ['tester', 'person']],
  )
})

test('room mirroring creates one thread per room, keeps authors, dedups by room seq and updates the title', async () => {
  const { store } = makeStore()
  await store.init()
  const first = await store.mirrorRoomLine({
    roomId: 'r1',
    title: 'Ops',
    channel: 'dsh/DS-Bot',
    seq: 1,
    text: 'hello room',
    time: new Date(Date.UTC(2026, 11, 18, 6, 10, 0)).toISOString(),
  })
  const reply = await store.mirrorRoomLine({
    roomId: 'r1',
    title: 'Ops',
    channel: 'dsh/DS-Bot',
    seq: 2,
    text: 'Writer: checked',
    time: new Date(Date.UTC(2026, 11, 18, 6, 10, 1)).toISOString(),
    author: 'Writer',
  })
  const duplicate = await store.mirrorRoomLine({
    roomId: 'r1',
    title: 'Ops',
    channel: 'dsh/DS-Bot',
    seq: 2,
    text: 'Writer: duplicate',
    author: 'Writer',
  })
  assert.equal(duplicate.id, reply.id)
  const threads = store.read({ view: 'channel', channel: 'dsh/DS-Bot' }).threads
  assert.equal(threads.length, 1)
  const root = threads[0].message
  assert.equal(root.text, 'Ops')
  assert.equal(root.author.name, 'room')
  assert.equal(threads[0].kind, 'discussion')
  const detail = store.read({ view: 'thread', id: root.id })
  assert.equal(detail.replies.length, 2)
  assert.equal(detail.replies[0].author.kind, 'person')
  assert.equal(detail.replies[0].author.name, 'tester')
  assert.equal(detail.replies[1].author.name, 'Writer')
  assert.equal(detail.replies[1].author.kind, 'agent')
  assert.equal(first.re, root.id)

  await store.mirrorRoomLine({ roomId: 'r1', title: 'Ops renamed', channel: 'dsh/DS-Bot', seq: 3, text: 'next', author: 'Writer' })
  assert.equal(store.read({ view: 'thread', id: root.id }).message.text, 'Ops renamed')
  const summary = store.read({ view: 'channel', channel: 'dsh/DS-Bot' })
  assert.equal(summary.totals.threads, 1)
  assert.equal(summary.totals.messages, 4)
  assert.deepEqual(
    summary.participants.map((p) => [p.name, p.kind, p.messages]).sort(),
    [['Writer', 'agent', 2], ['room', 'agent', 1], ['tester', 'person', 1]],
  )
  assert.deepEqual(store.mirroredSessionIds(), [])

  await store.mirrorRoomLine({ roomId: 'r2', title: 'Design', channel: 'dsh/DS-Bot', seq: 1, text: 'design talk' })
  assert.equal(store.read({ view: 'channel', channel: 'dsh/DS-Bot' }).totals.threads, 2)
})

test('task-timeline aggregates the root task chain replies, events and subagent nodes', async () => {
  const { store } = makeStore()
  await store.init()
  const root = await store.createTask({ channel: 'work', title: 'Root task', text: 'Root body', as: 'lead' })
  const child = await store.createTask({ channel: 'work', title: 'Child task', text: 'Child body', needs: [root.id], as: 'lead' })
  const grandchild = await store.createTask({ channel: 'work', title: 'Grandchild task', text: 'Grand body', needs: [child.id], as: 'lead' })
  const sidebar = await store.createTask({ channel: 'work', title: 'Other task', text: 'Other body', as: 'lead' })

  await store.postMessage({ replyTo: root.id, text: 'root comment', as: 'lead' })
  await store.postMessage({ replyTo: child.id, text: 'child comment', as: 'coder' })
  await store.postMessage({ replyTo: grandchild.id, text: 'grandchild comment', as: 'coder' })
  await store.postMessage({ replyTo: sidebar.id, text: 'other comment', as: 'qa' })

  await store.taskAction({ action: 'claim', id: root.id, as: 'lead' })
  await store.taskAction({ action: 'complete', id: root.id, as: 'lead', result: 'root done' })
  const claimedChild = await store.taskAction({ action: 'claim', id: child.id, as: 'coder' })
  assert.equal(claimedChild.task.state, 'claimed')
  await store.recordTaskDispatch({
    id: child.id,
    dispatch: { at: '2026-12-18T06:05:00.000Z', member: 'coder', sessionId: 'sub-child', mode: 'started', messageId: 'm-1' },
  })
  const sub = await store.recordSubagentSession({
    sessionId: 'sub-child',
    parentSessionId: 'parent-chat',
    label: 'Board task #child: Child task',
    name: 'coder',
    at: '2026-12-18T06:06:00.000Z',
  })
  assert.equal(sub.changed, true)
  assert.equal(sub.taskId, child.id)

  const rootTimeline = store.read({ view: 'task-timeline', id: root.id })
  const childTimeline = store.read({ view: 'task-timeline', id: child.id })
  const grandchildTimeline = store.read({ view: 'task-timeline', id: grandchild.id })

  for (const [timeline, requestedId] of [[rootTimeline, root.id], [childTimeline, child.id], [grandchildTimeline, grandchild.id]]) {
    assert.equal(timeline.rootId, root.id)
    assert.equal(timeline.requestedId, requestedId)
    assert.equal(timeline.message.id, root.id)
    assert.equal(timeline.message.text, 'Root body')
    assert.equal(timeline.root.id, root.id)
    assert.equal(timeline.root.title, 'Root task')
    assert.equal(timeline.root.state, 'completed')
    assert.deepEqual(timeline.tasks.map((task) => task.id), [root.id, child.id, grandchild.id])
    assert.deepEqual(timeline.tasks.map((task) => task.depth), [0, 1, 2])
    assert.deepEqual(timeline.tasks.map((task) => task.isSubtask), [false, true, true])
    assert.deepEqual(timeline.tasks.find((task) => task.id === child.id).parents, [root.id])
    assert.deepEqual(timeline.tasks.find((task) => task.id === grandchild.id).needs, [child.id])
  }

  assert.deepEqual(rootTimeline.replies.map((reply) => [reply.text, reply.taskId, reply.taskTitle, reply.taskState, reply.isSubtask, reply.depth]), [
    ['root comment', root.id, 'Root task', 'completed', false, 0],
    ['child comment', child.id, 'Child task', 'claimed', true, 1],
    ['grandchild comment', grandchild.id, 'Grandchild task', 'waiting', true, 2],
  ])
  assert.equal(rootTimeline.replies.some((reply) => reply.text === 'other comment'), false)

  const eventTypes = rootTimeline.events.map((event) => event.type)
  assert.ok(eventTypes.includes('task.created'))
  assert.ok(eventTypes.includes('task.claimed'))
  assert.ok(eventTypes.includes('task.completed'))
  assert.ok(eventTypes.includes('task.dispatched'))
  assert.ok(eventTypes.includes('task.subagent'))
  assert.equal(rootTimeline.events.some((event) => event.taskId === sidebar.id || event.messageId === sidebar.id), false)
  for (const event of rootTimeline.events) {
    assert.equal(typeof event.taskId, 'string')
    assert.equal(typeof event.taskTitle, 'string')
    assert.equal(typeof event.taskState, 'string')
    assert.equal(typeof event.isSubtask, 'boolean')
    assert.equal(typeof event.depth, 'number')
  }
  const times = rootTimeline.events.map((event) => Date.parse(event.createdAt))
  assert.deepEqual(times, [...times].sort((a, b) => a - b))

  const dispatched = rootTimeline.events.find((event) => event.type === 'task.dispatched')
  assert.deepEqual(dispatched.payload, { member: 'coder', sessionId: 'sub-child', mode: 'started', messageId: 'm-1' })
  assert.equal(dispatched.taskId, child.id)
  assert.equal(dispatched.isSubtask, true)
  assert.equal(dispatched.depth, 1)
  assert.equal(dispatched.messageId, child.id)

  const subagentEvent = rootTimeline.events.find((event) => event.type === 'task.subagent')
  assert.equal(subagentEvent.taskId, child.id)
  assert.equal(subagentEvent.messageId, child.id)
  assert.equal(subagentEvent.payload.sessionId, 'sub-child')
  assert.equal(subagentEvent.payload.parentSessionId, 'parent-chat')
  assert.equal(subagentEvent.payload.state, 'started')
  assert.equal(subagentEvent.payload.label, 'Board task #child: Child task')
  assert.equal(subagentEvent.payload.name, 'coder')

  assert.deepEqual(rootTimeline.subagentSessions, [{
    sessionId: 'sub-child',
    parentSessionId: 'parent-chat',
    label: 'Board task #child: Child task',
    name: 'coder',
    state: 'started',
    startedAt: '2026-12-18T06:06:00.000Z',
    taskId: child.id,
    taskTitle: 'Child task',
    taskState: 'claimed',
    parent: null,
    isSubtask: true,
    depth: 1,
  }])
  assert.equal(childTimeline.subagentSessions.length, 1)
  assert.equal(grandchildTimeline.subagentSessions.length, 1)
})

test('task-timeline resolves multi-parent joins to the earliest root and tolerates missing parents and cycles', async () => {
  const { store } = makeStore()
  await store.init()
  const rootA = await store.createTask({ channel: 'work', title: 'Root A', text: 'A', as: 'lead' })
  const rootB = await store.createTask({ channel: 'work', title: 'Root B', text: 'B', as: 'lead' })
  const joined = await store.createTask({ channel: 'work', title: 'Joined', text: 'Joined body', needs: [rootB.id, rootA.id], as: 'lead' })
  const leaf = await store.createTask({ channel: 'work', title: 'Leaf', text: 'Leaf body', needs: [joined.id], as: 'lead' })
  const missing = await store.createTask({ channel: 'work', title: 'Missing parent', text: 'needs gone', needs: ['9999'], as: 'lead' })
  const cycleA = await store.createTask({ channel: 'work', title: 'Cycle A', text: 'cycle A', as: 'lead' })
  const cycleB = await store.createTask({ channel: 'work', title: 'Cycle B', text: 'cycle B', needs: [cycleA.id], as: 'lead' })
  await store.taskAction({ action: 'needs', id: cycleA.id, needs: [cycleB.id], as: 'lead' })

  const fromJoined = store.read({ view: 'task-timeline', id: joined.id })
  assert.equal(fromJoined.rootId, rootA.id)
  assert.equal(fromJoined.requestedId, joined.id)
  assert.equal(fromJoined.message.id, rootA.id)
  assert.deepEqual(fromJoined.tasks.map((task) => task.id), [rootA.id, joined.id, leaf.id])
  assert.deepEqual(fromJoined.tasks.find((task) => task.id === joined.id).parents, [rootA.id, rootB.id])
  assert.equal(fromJoined.tasks.some((task) => task.id === rootB.id), false)
  assert.equal(fromJoined.tasks.find((task) => task.id === leaf.id).depth, 2)

  const fromRootB = store.read({ view: 'task-timeline', id: rootB.id })
  assert.equal(fromRootB.rootId, rootB.id)
  assert.deepEqual(fromRootB.tasks.map((task) => task.id), [rootB.id])

  const fromMissing = store.read({ view: 'task-timeline', id: missing.id })
  assert.equal(fromMissing.rootId, missing.id)
  assert.deepEqual(fromMissing.tasks.map((task) => task.id), [missing.id])
  assert.deepEqual(fromMissing.tasks[0].parents, [])
  assert.deepEqual(fromMissing.tasks[0].needs, ['9999'])

  const fromCycle = store.read({ view: 'task-timeline', id: cycleB.id })
  assert.equal(fromCycle.rootId, cycleA.id)
  assert.deepEqual(fromCycle.tasks.map((task) => task.id).sort(), [cycleA.id, cycleB.id].sort())
})

test('recordTaskDispatch records a task.dispatched event with dispatch details', async () => {
  const { store } = makeStore()
  await store.init()
  const task = await store.createTask({ channel: 'work', title: 'Dispatch task', text: 'body', as: 'lead' })
  const result = await store.recordTaskDispatch({
    id: task.id,
    dispatch: { at: '2026-12-18T07:00:00.000Z', member: 'coder', sessionId: 'sub-1', mode: 'started', messageId: 'msg-1' },
  })
  assert.equal(result.task.dispatch.sessionId, 'sub-1')
  const events = store.read({ view: 'events' }).events.filter((event) => event.type === 'task.dispatched' && event.message?.id === task.id)
  assert.equal(events.length, 1)
  assert.equal(events[0].taskId, task.id)
  assert.equal(events[0].message.id, task.id)
  assert.deepEqual(events[0].payload, { member: 'coder', sessionId: 'sub-1', mode: 'started', messageId: 'msg-1' })
  const timeline = store.read({ view: 'task-timeline', id: task.id })
  assert.equal(timeline.events.some((event) => event.type === 'task.dispatched' && event.taskId === task.id), true)
})

test('subagent timeline nodes resolve by dispatch, parent inheritance and roster owner, and stay idempotent', async () => {
  let clock = Date.UTC(2026, 11, 18, 7, 0, 0)
  const { store } = makeStore(() => new Date(clock))
  const advance = (ms) => { clock += ms }
  await store.init()
  await store.saveMember({ handle: 'coder', name: 'Coder', as: 'lead', create: true })

  const dispatched = await store.createTask({ channel: 'work', title: 'Dispatched', text: 'a', as: 'lead' })
  advance(10_000)
  await store.recordTaskDispatch({
    id: dispatched.id,
    dispatch: { at: '2026-12-18T07:00:10.000Z', member: 'coder', sessionId: 'sub-a', mode: 'started', messageId: 'm-a' },
  })
  advance(5_000)
  const first = await store.recordSubagentSession({
    sessionId: 'sub-a',
    parentSessionId: 'root-chat',
    at: '2026-12-18T07:00:15.000Z',
  })
  assert.equal(first.changed, true)
  assert.equal(first.taskId, dispatched.id)
  assert.equal(first.event.payload.name, 'coder')
  advance(5_000)
  const duplicate = await store.recordSubagentSession({
    sessionId: 'sub-a',
    parentSessionId: 'root-chat',
    at: '2026-12-18T07:00:20.000Z',
  })
  assert.equal(duplicate.changed, false)
  assert.equal(duplicate.event.cursor, first.event.cursor)
  assert.equal(
    store.read({ view: 'task-timeline', id: dispatched.id }).events
      .filter((event) => event.type === 'task.subagent' && event.payload?.sessionId === 'sub-a').length,
    1,
  )

  advance(10_000)
  const memberTask = await store.createTask({ channel: 'work', title: 'Member dispatched', text: 'm', as: 'lead' })
  await store.recordMemberDispatch({
    handle: 'coder',
    sessionId: 'sub-member',
    taskId: memberTask.id,
    mode: 'started',
    messageId: 'm-member',
    at: '2026-12-18T07:00:30.000Z',
  })
  advance(5_000)
  const fromMember = await store.recordSubagentSession({ sessionId: 'sub-member', at: '2026-12-18T07:00:35.000Z' })
  assert.equal(fromMember.taskId, memberTask.id)

  advance(10_000)
  const older = await store.createTask({ channel: 'work', title: 'Older Coder task', text: 'old', as: 'lead', tags: { bot: 'Coder' } })
  advance(10_000)
  const newer = await store.createTask({ channel: 'work', title: 'Newer Coder task', text: 'new', as: 'lead', tags: { bot: 'Coder' } })
  const owner = { botId: 'bot-coder', name: 'Coder' }
  advance(5_000)
  const pickedNewer = await store.recordSubagentSession({
    sessionId: 'sub-owner-1',
    parentSessionId: 'coder-chat',
    owner,
    at: '2026-12-18T07:01:05.000Z',
  })
  assert.equal(pickedNewer.taskId, newer.id)

  // Path b: a child of a recorded subagent inherits its task (the parent was not a dispatch session).
  advance(5_000)
  const inherited = await store.recordSubagentSession({
    sessionId: 'sub-owner-child',
    parentSessionId: 'sub-owner-1',
    at: '2026-12-18T07:01:10.000Z',
  })
  assert.equal(inherited.taskId, newer.id)
  assert.deepEqual(
    store.read({ view: 'task-timeline', id: newer.id }).subagentSessions.map((node) => node.sessionId),
    ['sub-owner-1', 'sub-owner-child'],
  )

  // A later claim makes the older task the newest activity for that Bot.
  advance(20_000)
  await store.taskAction({ action: 'claim', id: older.id, as: 'lead' })
  const pickedOlder = await store.recordSubagentSession({
    sessionId: 'sub-owner-2',
    parentSessionId: 'coder-chat',
    owner,
    at: '2026-12-18T07:01:35.000Z',
  })
  assert.equal(pickedOlder.taskId, older.id)

  // Group member/room owners (with roomId) and unknown parents write nothing.
  const skippedRoom = await store.recordSubagentSession({
    sessionId: 'sub-room',
    parentSessionId: 'room-member-chat',
    owner: { botId: 'bot-coder', name: 'Coder', roomId: 'room-1' },
    at: '2026-12-18T07:12:00.000Z',
  })
  assert.equal(skippedRoom, null)
  const unknown = await store.recordSubagentSession({ sessionId: 'sub-unknown', parentSessionId: 'unknown', at: '2026-12-18T07:13:00.000Z' })
  assert.equal(unknown, null)
  assert.equal(
    store.read({ view: 'events' }).events.some((event) => event.type === 'task.subagent' && event.payload?.sessionId === 'sub-unknown'),
    false,
  )

  const ended = await store.updateSubagentSession({ sessionId: 'sub-a', state: 'ended', endedAt: '2026-12-18T07:20:00.000Z' })
  assert.equal(ended.changed, true)
  assert.equal(ended.event.payload.state, 'ended')
  assert.equal(ended.event.payload.endedAt, '2026-12-18T07:20:00.000Z')
  const endedAgain = await store.updateSubagentSession({ sessionId: 'sub-a', state: 'ended', endedAt: '2026-12-18T07:21:00.000Z' })
  assert.equal(endedAgain.changed, false)
  const node = store.read({ view: 'task-timeline', id: dispatched.id }).subagentSessions.find((item) => item.sessionId === 'sub-a')
  assert.equal(node.state, 'ended')
  assert.equal(node.endedAt, '2026-12-18T07:20:00.000Z')
  assert.equal(await store.updateSubagentSession({ sessionId: 'sub-unknown', state: 'ended' }), null)
})

test('createTask validates parent and read views carry task.parent', async () => {
  const { store } = makeStore()
  await store.init()
  const big = await store.createTask({ channel: 'work', title: 'Big task', text: 'big', as: 'lead' })
  const child = await store.createTask({ channel: 'work', title: 'Child task', text: 'child', parent: big.id, as: 'lead' })
  assert.equal(child.task.parent, big.id)
  assert.equal(child.task.state, 'ready', 'parent does not make a task waiting')

  assert.equal(store.read({ view: 'thread', id: child.id }).message.task.parent, big.id)
  assert.equal(store.read({ view: 'tasks', state: 'all' }).tasks.find(row => row.message.id === child.id).message.task.parent, big.id)
  assert.equal(store.read({ view: 'threads' }).threads.find(row => row.message.id === child.id).message.task.parent, big.id)
  const channelRow = store.read({ view: 'channel', channel: 'work' }).threads.find(row => row.id === child.id)
  assert.equal(channelRow.parent, big.id)
  const timeline = store.read({ view: 'task-timeline', id: child.id })
  assert.equal(timeline.rootId, big.id)
  assert.equal(timeline.requestedId, child.id)
  assert.equal(timeline.tasks.find(task => task.id === child.id).parent, big.id)
  assert.equal(timeline.root.parent, null)

  await assert.rejects(
    store.createTask({ channel: 'work', text: 'missing parent', parent: '9999', as: 'lead' }),
    /父任务 9999 不存在/,
  )
  await assert.rejects(
    store.createTask({ channel: 'work', text: 'bad parent', parent: 'bad id', as: 'lead' }),
    /无效的父任务 ID/,
  )
  const post = await store.postMessage({ channel: 'work', text: 'not a task', as: 'lead' })
  await assert.rejects(
    store.createTask({ channel: 'work', text: 'non-task parent', parent: post.id, as: 'lead' }),
    /父任务 .* 不是任务/,
  )
  const orphan = await store.createTask({ channel: 'work', text: 'orphan', parent: '  ', as: 'lead' })
  assert.equal(Object.hasOwn(orphan.task, 'parent'), false)
})

test('taskAction parent sets, changes and clears a parent without changing state or needs', async () => {
  let clock = Date.UTC(2026, 11, 18, 8, 0, 0)
  const { store } = makeStore(() => new Date(clock))
  await store.init()
  const big = await store.createTask({ channel: 'work', title: 'Big', text: 'big', as: 'lead' })
  const other = await store.createTask({ channel: 'work', title: 'Other', text: 'other', as: 'lead' })
  const done = await store.createTask({ channel: 'work', title: 'Done', text: 'done', as: 'lead' })
  const canceled = await store.createTask({ channel: 'work', title: 'Canceled', text: 'cancel', as: 'lead' })
  const waiting = await store.createTask({ channel: 'work', title: 'Waiting', text: 'wait', needs: [big.id], as: 'lead' })

  await store.taskAction({ action: 'claim', id: done.id, as: 'lead' })
  await store.taskAction({ action: 'complete', id: done.id, as: 'lead', result: 'done' })
  await store.taskAction({ action: 'cancel', id: canceled.id, as: 'lead', reason: 'replaced' })
  const beforeDone = store.read({ view: 'thread', id: done.id }).message
  const versionBefore = beforeDone.version
  const revisionBefore = beforeDone.revision

  const linked = await store.taskAction({ action: 'parent', id: canceled.id, parent: big.id, as: 'lead' })
  assert.equal(linked.task.parent, big.id)
  assert.equal(linked.task.state, 'canceled')
  assert.equal(linked.task.reason, 'replaced')
  const doneLinked = await store.taskAction({ action: 'parent', id: done.id, parent: big.id, as: 'lead' })
  assert.equal(doneLinked.task.parent, big.id)
  assert.equal(doneLinked.task.state, 'completed')
  assert.equal(doneLinked.task.result, 'done')
  assert.equal(doneLinked.message.version, versionBefore + 1)
  assert.equal(doneLinked.message.revision, revisionBefore + 1)
  assert.equal(doneLinked.message.labels['board.task'], 'completed')

  const waitingLinked = await store.taskAction({ action: 'parent', id: waiting.id, parent: big.id, as: 'lead' })
  assert.equal(waitingLinked.task.parent, big.id)
  assert.equal(waitingLinked.task.state, 'waiting', 'parent does not change needs waiting state')
  assert.deepEqual(waitingLinked.task.needs, [big.id])

  // Changing the parent keeps the task state.
  const moved = await store.taskAction({ action: 'parent', id: canceled.id, parent: other.id, as: 'lead' })
  assert.equal(moved.task.parent, other.id)
  assert.equal(moved.task.state, 'canceled')

  let events = store.read({ view: 'events' }).events
  const parentEvents = () => events.filter(event => event.type === 'task.parent_changed')
  assert.ok(parentEvents().some(event => event.message?.id === canceled.id && event.payload?.parent === other.id && event.taskId === canceled.id))
  assert.ok(parentEvents().some(event => event.message?.id === waiting.id && event.payload?.parent === big.id))

  // Clearing with an empty string deletes the parent and records null.
  const cleared = await store.taskAction({ action: 'parent', id: canceled.id, parent: '', as: 'lead' })
  assert.equal(Object.hasOwn(cleared.task, 'parent'), false)
  assert.equal(cleared.task.state, 'canceled')
  events = store.read({ view: 'events' }).events
  assert.ok(events.some(event => event.type === 'task.parent_changed' && event.message?.id === canceled.id && event.payload?.parent === null))

  // Validation: self, missing, non-task and cycles are rejected.
  await assert.rejects(
    store.taskAction({ action: 'parent', id: big.id, parent: big.id, as: 'lead' }),
    /父任务不能是任务自身|父子关系不能成环/,
  )
  await assert.rejects(
    store.taskAction({ action: 'parent', id: big.id, parent: '9999', as: 'lead' }),
    /父任务 9999 不存在/,
  )
  await store.taskAction({ action: 'parent', id: done.id, parent: other.id, as: 'lead' })
  await assert.rejects(
    store.taskAction({ action: 'parent', id: other.id, parent: done.id, as: 'lead' }),
    /父子关系不能成环/,
  )

  // A parent change never expires a claimed task's claim or changes its state.
  const claimed = await store.createTask({ channel: 'work', title: 'Claimed', text: 'claimed', as: 'lead' })
  const claimedNow = await store.taskAction({ action: 'claim', id: claimed.id, as: 'lead' })
  assert.equal(claimedNow.task.state, 'claimed')
  clock += 20 * 60_000
  const claimedLinked = await store.taskAction({ action: 'parent', id: claimed.id, parent: big.id, as: 'lead' })
  assert.equal(claimedLinked.task.state, 'claimed')
  assert.equal(claimedLinked.task.claim?.actor, claimedNow.task.claim.actor)
  assert.equal(store.read({ view: 'events' }).events.some(event => event.type === 'task.expired' && event.message?.id === claimed.id), false)

  // Archived tasks reject parent changes; completed tasks can still be linked before archiving.
  await store.archiveTask(done.id)
  await assert.rejects(
    store.taskAction({ action: 'parent', id: done.id, parent: big.id, as: 'lead' }),
    /已归档的任务不能修改父任务/,
  )
})

test('delegated tasks support optional parent on create and bind', async () => {
  const { store } = makeStore()
  await store.init()
  const big = await store.createTask({ channel: 'work', title: 'Big', text: 'big', as: 'lead' })
  const other = await store.createTask({ channel: 'work', title: 'Other', text: 'other', as: 'lead' })
  const delegated = await store.createDelegatedTask({
    channel: 'work', title: 'Child', text: 'work', as: 'lead', assignee: 'Coder', parent: big.id, tags: { bot: 'Coder' },
  })
  assert.equal(delegated.task.parent, big.id)
  assert.equal(delegated.task.state, 'claimed')
  await assert.rejects(
    store.createDelegatedTask({ channel: 'work', text: 'x', as: 'lead', assignee: 'Coder', parent: '9999' }),
    /父任务 9999 不存在/,
  )

  const ready = await store.createTask({ channel: 'work', title: 'Bind me', text: 'bind', as: 'lead' })
  const bound = await store.bindDelegatedTask({
    id: ready.id, assignee: 'Coder', tags: { bot: 'Coder' }, workRef: 'W9', parent: big.id,
  })
  assert.equal(bound.changed, true)
  assert.equal(bound.task.parent, big.id)
  assert.equal(bound.task.state, 'claimed')
  assert.equal(store.read({ view: 'task-timeline', id: ready.id }).rootId, big.id)
  assert.ok(store.read({ view: 'events' }).events.some(event => (
    event.type === 'task.parent_changed' && event.message?.id === ready.id && event.payload?.parent === big.id
  )))

  const rebound = await store.bindDelegatedTask({ id: ready.id, assignee: 'Coder', tags: {}, workRef: 'W9', parent: other.id })
  assert.equal(rebound.task.parent, other.id)
  assert.equal(rebound.task.state, 'claimed')
  const cleared = await store.bindDelegatedTask({ id: ready.id, assignee: 'Coder', tags: {}, workRef: 'W9', parent: '' })
  assert.equal(Object.hasOwn(cleared.task, 'parent'), false)
  const unchanged = await store.bindDelegatedTask({ id: delegated.id, assignee: 'Coder', tags: {}, workRef: 'W10' })
  assert.equal(unchanged.task.parent, big.id)
})

test('task-timeline aggregates parent-only and canceled subtasks under the big task root', async () => {
  const { store } = makeStore()
  await store.init()
  const big = await store.createTask({ channel: 'work', title: 'Big requirement', text: 'big', as: 'lead' })
  const child = await store.createTask({ channel: 'work', title: 'Child no needs', text: 'child', parent: big.id, as: 'lead' })
  const grandchild = await store.createTask({ channel: 'work', title: 'Grandchild', text: 'grand', parent: child.id, as: 'lead' })
  const canceled = await store.createTask({ channel: 'work', title: 'Canceled child', text: 'canceled', parent: big.id, as: 'lead' })
  await store.taskAction({ action: 'cancel', id: canceled.id, as: 'lead', reason: 'replaced' })
  await store.postMessage({ replyTo: child.id, text: 'child progress', as: 'coder' })
  await store.postMessage({ replyTo: canceled.id, text: 'canceled note', as: 'coder' })
  await store.recordTaskDispatch({
    id: canceled.id,
    dispatch: { at: '2026-12-18T07:59:00.000Z', member: 'coder', sessionId: 'sub-canceled', mode: 'started', messageId: 'm-c' },
  })
  const sub = await store.recordSubagentSession({
    sessionId: 'sub-canceled',
    parentSessionId: 'root',
    label: 'Canceled helper',
    name: 'coder',
    at: '2026-12-18T08:00:00.000Z',
  })
  assert.equal(sub.taskId, canceled.id)

  for (const id of [big.id, child.id, grandchild.id, canceled.id]) {
    const timeline = store.read({ view: 'task-timeline', id })
    assert.equal(timeline.rootId, big.id)
    assert.equal(timeline.requestedId, id)
    assert.deepEqual(timeline.tasks.map(task => task.id), [big.id, child.id, grandchild.id, canceled.id])
    const byId = Object.fromEntries(timeline.tasks.map(task => [task.id, task]))
    assert.equal(byId[big.id].parent, null)
    assert.equal(byId[big.id].depth, 0)
    assert.equal(byId[child.id].parent, big.id)
    assert.equal(byId[child.id].depth, 1)
    assert.equal(byId[grandchild.id].parent, child.id)
    assert.equal(byId[grandchild.id].depth, 2)
    assert.equal(byId[canceled.id].state, 'canceled')
    assert.equal(byId[canceled.id].parent, big.id)
    assert.equal(byId[canceled.id].isSubtask, true)
    assert.deepEqual(timeline.replies.map(reply => [reply.text, reply.taskId, reply.parent]), [
      ['child progress', child.id, big.id],
      ['canceled note', canceled.id, big.id],
    ])
    assert.equal(timeline.events.some(event => event.type === 'task.canceled' && event.taskId === canceled.id), true)
    assert.equal(timeline.events.some(event => event.type === 'task.dispatched' && event.taskId === canceled.id), true)
    assert.equal(timeline.events.some(event => event.type === 'task.subagent' && event.taskId === canceled.id), true)
    assert.equal(timeline.events.some(event => event.parent === big.id), true)
    assert.equal(timeline.subagentSessions.length, 1)
    assert.equal(timeline.subagentSessions[0].taskId, canceled.id)
    assert.equal(timeline.subagentSessions[0].parent, big.id)
    assert.equal(timeline.subagentSessions[0].isSubtask, true)
    assert.equal(timeline.subagentSessions[0].depth, 1)
    assert.equal(timeline.root.parent, null)
  }
})
