import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildTaskChain,
  buildTaskChainTree,
  groupTaskChains,
  groupTodosByTask,
  normalizeBoardTasks,
  normalizeLinkedTodos,
  orderTaskChains,
  taskChainGroupOf,
} from '../src/shared/board-tasks.js'

const row = (id, task, extra = {}, message = {}) => ({
  message: {
    id,
    text: `Task ${id} title\nFull body for ${id}`,
    channel: 'dsh/DS-Bot',
    createdAt: '2026-12-24T02:00:00.000Z',
    author: { name: 'lead', handle: 'konghayao/lead' },
    labels: { kind: 'dogfood', area: 'board', 'board.task': 'completed' },
    task,
    ...message,
  },
  replies: 0,
  last: null,
  ...extra,
})

test('normalizeLinkedTodos keeps valid linked to-dos, skips malformed/duplicate rows, and fills defaults', () => {
  const todos = normalizeLinkedTodos([
    {
      id: 'td-1',
      boardTaskId: '247',
      scopeId: 'bot-1',
      scopeKind: 'bot',
      scopeName: 'Chief',
      text: 'Trim cold CSS',
      done: true,
      source: 'user',
      createdAt: '2026-12-24T02:00:00.000Z',
      updatedAt: 2000,
      nodeId: 'n1',
      turn: 3,
      anchorSessionId: 's1',
      messageId: 'm1',
      snippet: 'Trim',
    },
    { id: 'td-1', boardTaskId: '247', scopeId: 'bot-1', text: 'Duplicate' },
    { id: '', boardTaskId: '247', scopeId: 'bot-1', text: 'No id' },
    { id: 'bad-task', boardTaskId: '#bad id', scopeId: 'bot-1', text: 'Bad task id' },
    { id: 'no-scope', boardTaskId: '247', scopeId: '', text: 'No scope' },
    { id: 'empty-text', boardTaskId: '247', scopeId: 'bot-1', text: '   ' },
    null,
    'junk',
    {
      id: 42,
      boardTaskId: 'r1',
      scopeId: 'room-1',
      scopeKind: 'room',
      scopeName: 'Design',
      text: 'Shared launch checklist',
      done: false,
      source: 'room',
      syncedRoomTodoId: 'rt-1',
      createdAt: 'not-a-date',
    },
  ])
  assert.equal(todos.length, 2)
  const [first, second] = todos
  assert.equal(first.id, 'td-1')
  assert.equal(first.boardTaskId, '247')
  assert.equal(first.scopeId, 'bot-1')
  assert.equal(first.scopeKind, 'bot')
  assert.equal(first.scopeName, 'Chief')
  assert.equal(first.text, 'Trim cold CSS')
  assert.equal(first.done, true)
  assert.equal(first.source, 'user')
  assert.equal(first.createdAt, Date.parse('2026-12-24T02:00:00.000Z'))
  assert.equal(first.updatedAt, 2000)
  assert.equal(first.nodeId, 'n1')
  assert.equal(first.turn, 3)
  assert.equal(first.anchorSessionId, 's1')
  assert.equal(first.messageId, 'm1')
  assert.equal(first.snippet, 'Trim')

  assert.equal(second.id, '42')
  assert.equal(second.boardTaskId, 'r1')
  assert.equal(second.scopeKind, 'room')
  assert.equal(second.source, 'room')
  assert.equal(second.syncedRoomTodoId, 'rt-1')
  assert.equal(second.done, false)
  assert.equal(second.createdAt, 0)
  assert.equal(second.updatedAt, 0)
  assert.equal(second.nodeId, null)
  assert.equal(second.turn, null)
})

test('groupTodosByTask groups by board task id and sorts open items before done, oldest first', () => {
  const grouped = groupTodosByTask([
    { id: 'b', boardTaskId: '247', text: 'B', done: true, createdAt: 5 },
    { id: 'a', boardTaskId: '247', text: 'A', done: false, createdAt: 10 },
    { id: 'c', boardTaskId: '247', text: 'C', done: false, createdAt: 2 },
    { id: 'd', boardTaskId: '999', text: 'D', done: false, createdAt: 1 },
    { id: 'e', boardTaskId: '', text: 'Ignored', done: false },
    null,
    'junk',
  ])
  assert.deepEqual([...grouped.keys()], ['247', '999'])
  assert.deepEqual(grouped.get('247').map(todo => todo.id), ['c', 'a', 'b'])
  assert.deepEqual(grouped.get('999').map(todo => todo.id), ['d'])
  assert.deepEqual(groupTodosByTask(null).size, 0)
})

test('normalizeBoardTasks reads task rows, strips board.task, and skips invalid or duplicate rows', () => {
  const rows = [
    row(157, {
      state: 'completed',
      for: 'local:user:konghayao+deploy',
      needs: [156, '156', 155],
      result: 'Done',
      reason: 'Because',
      blocked: { reason: 'Waiting on 156' },
    }, { replies: 2, last: { id: 'm2' } }, { text: 'First line\nSecond line detail', author: { name: 'Explorer', handle: 'konghayao/explorer' } }),
    row('157', { state: 'ready' }),
    { message: { id: 'no-task', text: 'Skip me' }, task: null },
    { message: { id: '', task: { state: 'ready' } } },
    { message: { id: 'empty-task', task: [] } },
    null,
    'junk',
    row(158, { for: 'writer' }, {}, { text: 'x'.repeat(140), createdAt: 'not-a-date', labels: null }),
  ]
  const tasks = normalizeBoardTasks(rows)
  assert.equal(tasks.length, 2)
  const [first, second] = tasks
  assert.equal(first.id, '157')
  assert.equal(first.title, 'First line')
  assert.equal(first.text, 'First line\nSecond line detail')
  assert.equal(first.state, 'completed')
  assert.deepEqual(first.needs, ['156', '155'])
  assert.equal(first.assignee, 'deploy')
  assert.equal(first.author, 'Explorer')
  assert.equal(first.result, 'Done')
  assert.equal(first.reason, 'Because')
  assert.equal(first.blockedReason, 'Waiting on 156')
  assert.equal(first.createdAt, Date.parse('2026-12-24T02:00:00.000Z'))
  assert.equal(first.channel, 'dsh/DS-Bot')
  assert.deepEqual(first.labels, { kind: 'dogfood', area: 'board' })
  assert.equal(first.replies, 2)
  assert.deepEqual(first.last, { id: 'm2' })

  assert.equal(second.id, '158')
  assert.equal(second.state, 'ready')
  assert.equal(second.assignee, 'writer')
  assert.equal(second.title.length, 120)
  assert.ok(second.title.endsWith('…'))
  assert.equal(second.text.length, 140)
  assert.equal(second.createdAt, 0)
  assert.deepEqual(second.labels, {})
})

test('normalizeBoardTasks reads a short title and keeps the full description in text', () => {
  const tasks = normalizeBoardTasks([
    row(1, { state: 'ready', title: '  Short heading  ' }, {}, { text: 'Full description line\nSecond detail line' }),
    row(2, { state: 'ready', title: '   ' }, {}, { text: 'Fallback title\nMore detail' }),
    row(3, { state: 'ready' }, {}, { text: 'No title line' }),
    row(4, { state: 'ready' }, {}, { title: 'Message heading', text: 'Message description' }),
    row(5, { state: 'ready', title: 123 }, {}, { text: 'Invalid title type' }),
    row(6, { state: 'ready', title: 'T'.repeat(180) }, {}, { text: 'Long title description' }),
  ])
  assert.equal(tasks[0].title, 'Short heading')
  assert.equal(tasks[0].text, 'Full description line\nSecond detail line')
  assert.equal(tasks[1].title, 'Fallback title')
  assert.equal(tasks[1].text, 'Fallback title\nMore detail')
  assert.equal(tasks[2].title, 'No title line')
  assert.equal(tasks[2].text, 'No title line')
  assert.equal(tasks[3].title, 'Message heading')
  assert.equal(tasks[3].text, 'Message description')
  assert.equal(tasks[4].title, 'Invalid title type')
  assert.equal(tasks[5].title, 'T'.repeat(180))
  assert.equal(tasks[5].text, 'Long title description')
})

test('buildTaskChain draws needs edges from parent to child, handles multi-parent joins, and sorts stably', () => {
  const tasks = normalizeBoardTasks([
    row(159, { needs: ['157'], for: 'writer' }, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
    row(157, {}, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
    row(161, { needs: ['157', '159', '160'] }, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
    row(160, { needs: ['157'] }, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
    row(170, {}, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
  ])
  const chain = buildTaskChain(tasks)
  assert.deepEqual(chain.nodes.map(node => node.id), ['170', '157', '159', '160', '161'])
  assert.deepEqual(chain.roots, ['170', '157'])
  assert.deepEqual(chain.edges.map(edge => edge.id), ['157->159', '157->160', '157->161', '159->161', '160->161'])
  assert.deepEqual(chain.childrenOf.get('157'), ['159', '160', '161'])
  assert.deepEqual(chain.childrenOf.get('161'), [])
  assert.equal(chain.missingNeeds.length, 0)
  assert.equal(chain.hasCycle, false)
  assert.deepEqual(chain.brokenEdges, [])

  const depth = Object.fromEntries(chain.nodes.map(node => [node.id, node.depth]))
  assert.deepEqual(depth, { 170: 0, 157: 0, 159: 1, 160: 1, 161: 2 })
  const node161 = chain.nodes.find(node => node.id === '161')
  assert.deepEqual(node161.parents, ['157', '159', '160'])
  assert.equal(chain.nodes.find(node => node.id === '159').assignee, 'writer')
  assert.deepEqual(chain.chains.map(entry => entry.rootId), ['170', '157'])
  assert.deepEqual(chain.chains.map(entry => entry.descendants), [0, 3])
  assert.deepEqual(chain.chains[0].items, [])
  assert.deepEqual(chain.chains[1].items.map(node => node.id), ['159', '160', '161'])
  assert.deepEqual([...chain.rootOf], [['170', '170'], ['157', '157'], ['159', '157'], ['160', '157'], ['161', '157']])
})

test('buildTaskChain marks missing needs without fake nodes, ignores self references, and tolerates cycles', () => {
  const simple = buildTaskChain(normalizeBoardTasks([
    row(10, { needs: ['99', '10'] }),
    row(20, { needs: ['10', '99'] }),
  ]))
  assert.deepEqual(simple.nodes.map(node => node.id), ['10', '20'])
  assert.deepEqual(simple.nodes[0].needs, ['99'])
  assert.deepEqual(simple.nodes[0].missingNeeds, ['99'])
  assert.deepEqual(simple.nodes[1].missingNeeds, ['99'])
  assert.deepEqual(simple.missingNeeds, ['99'])
  assert.deepEqual(simple.nodes[1].parents, ['10'])
  assert.equal(simple.hasCycle, false)
  assert.deepEqual(simple.brokenEdges, [])
  assert.deepEqual(simple.chains.map(entry => [entry.rootId, entry.items.map(node => node.id)]), [['10', ['20']]])
  assert.deepEqual([...simple.rootOf], [['10', '10'], ['20', '10']])
  assert.deepEqual(simple.nodes[1].needs, ['10', '99'])

  const selfOnly = buildTaskChain(normalizeBoardTasks([row(5, { needs: ['5'] })]))
  assert.deepEqual(selfOnly.nodes[0].needs, [])
  assert.equal(selfOnly.hasCycle, false)

  const cyclic = buildTaskChain(normalizeBoardTasks([
    row(2, { needs: ['1'] }),
    row(1, { needs: ['2'] }),
    row(3, { needs: ['1'] }),
  ]))
  assert.equal(cyclic.hasCycle, true)
  assert.deepEqual(cyclic.nodes.map(node => node.id), ['1', '2', '3'])
  assert.deepEqual(cyclic.edges.map(edge => edge.id), ['1->2', '1->3'])
  assert.deepEqual(cyclic.brokenEdges.map(edge => edge.id), ['2->1'])
  assert.deepEqual(cyclic.roots, ['1'])
  assert.ok(cyclic.nodes.every(node => node.cycle === true))
  assert.deepEqual(cyclic.nodes.map(node => node.depth), [0, 1, 1])
  assert.deepEqual(cyclic.chains.map(entry => [entry.rootId, entry.items.map(node => node.id)]), [['1', ['2', '3']]])
  assert.deepEqual([...cyclic.rootOf], [['1', '1'], ['2', '1'], ['3', '1']])
})

test('buildTaskChain sorts equal dates by numeric id and keeps input order as the final tiebreak', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row('10', {}, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
    row('2', {}, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
    row('b', {}, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
    row('a', {}, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
  ]))
  assert.deepEqual(chain.nodes.map(node => node.id), ['2', '10', 'a', 'b'])
  assert.deepEqual(chain.roots, ['2', '10', 'a', 'b'])
})

test('buildTaskChain flattens every descendant into its root list and keeps every task once', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row(157, {}),
    row(159, { needs: ['157'] }),
    row(160, { needs: ['159'] }),
    row(161, { needs: ['157'] }),
    row(170, {}),
  ]))
  assert.deepEqual(chain.chains.map(entry => entry.rootId), ['157', '170'])
  const [main, lonely] = chain.chains
  assert.deepEqual(main.items.map(node => node.id), ['159', '160', '161'])
  assert.equal(main.descendants, 3)
  assert.equal(main.root.id, '157')
  assert.deepEqual(lonely.items, [])
  assert.equal(lonely.descendants, 0)
  assert.equal(lonely.root.id, '170')
  // Grandchild 160 is flattened into the same single list, not nested a third level.
  assert.equal(main.items.find(node => node.id === '160').depth, 2)
  const seen = chain.chains.flatMap(entry => [entry.rootId, ...entry.items.map(node => node.id)])
  assert.equal(seen.length, chain.nodes.length)
  assert.equal(new Set(seen).size, chain.nodes.length)
  for (const node of chain.nodes) {
    const rootId = chain.rootOf.get(node.id)
    assert.ok(chain.chains.some(entry => entry.rootId === rootId))
    if (rootId === node.id) assert.ok(chain.chains.some(entry => entry.rootId === node.id && entry.root.id === node.id))
    else assert.ok(chain.chains.some(entry => entry.rootId === rootId && entry.items.some(item => item.id === node.id)))
  }
})

test('chains keep roots ordered by createdAt, numeric id, and string id', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row('10', {}, {}, { createdAt: '2026-12-24T00:00:20.000Z' }),
    row('b', {}, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
    row('2', {}, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
    row('a', {}, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
  ]))
  assert.deepEqual(chain.chains.map(entry => entry.rootId), ['2', 'a', 'b', '10'])
  assert.deepEqual(chain.roots, ['2', 'a', 'b', '10'])
  assert.deepEqual(chain.chains.map(entry => entry.items), [[], [], [], []])
})

test('a multi-root join picks one deterministic primary root regardless of input order', () => {
  const build = (order) => {
    const rows = {
      rootA: row(10, {}, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
      rootB: row(20, {}, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
      join: row(30, { needs: ['10', '20'] }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
      tail: row(40, { needs: ['30'] }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
    }
    return buildTaskChain(normalizeBoardTasks(order.map(key => rows[key])))
  }
  const forward = build(['rootA', 'rootB', 'join', 'tail'])
  const shuffled = build(['tail', 'rootB', 'join', 'rootA'])
  for (const chain of [forward, shuffled]) {
    assert.deepEqual(chain.chains.map(entry => entry.rootId), ['10', '20'])
    assert.equal(chain.rootOf.get('10'), '10')
    assert.equal(chain.rootOf.get('20'), '20')
    assert.equal(chain.rootOf.get('30'), '10')
    assert.equal(chain.rootOf.get('40'), '10')
    assert.deepEqual(chain.chains[0].items.map(node => node.id), ['30', '40'])
    assert.deepEqual(chain.chains[1].items, [])
    assert.deepEqual(chain.nodes.find(node => node.id === '30').needs, ['10', '20'])
  }
})

test('missing needs and broken cycles stay attached to exactly one root chain', () => {
  const missing = buildTaskChain(normalizeBoardTasks([
    row(10, {}),
    row(20, { needs: ['10', '99'] }),
    row(30, { needs: ['999'] }),
  ]))
  assert.deepEqual(missing.chains.map(entry => [entry.rootId, entry.items.map(node => node.id)]), [['10', ['20']], ['30', []]])
  assert.equal(missing.rootOf.get('20'), '10')
  assert.equal(missing.rootOf.get('30'), '30')
  assert.deepEqual(missing.nodes.find(node => node.id === '20').needs, ['10', '99'])
  assert.deepEqual(missing.nodes.find(node => node.id === '20').missingNeeds, ['99'])
  assert.deepEqual(missing.nodes.find(node => node.id === '30').missingNeeds, ['999'])

  const cyclic = buildTaskChain(normalizeBoardTasks([
    row(1, { needs: ['2'] }),
    row(2, { needs: ['1'] }),
    row(3, { needs: ['1'] }),
    row(4, {}),
  ]))
  assert.equal(cyclic.hasCycle, true)
  assert.deepEqual(cyclic.chains.map(entry => entry.rootId), ['1', '4'])
  assert.deepEqual(cyclic.chains[0].items.map(node => node.id), ['2', '3'])
  assert.deepEqual(cyclic.chains[1].items, [])
  assert.equal(cyclic.rootOf.get('2'), '1')
  assert.equal(cyclic.rootOf.get('3'), '1')
  assert.equal(cyclic.rootOf.get('4'), '4')
  assert.ok(cyclic.chains[0].items.every(node => node.cycle === true))
  assert.ok(cyclic.nodes.find(node => node.id === '3').cycle)
  assert.equal(cyclic.nodes.find(node => node.id === '4').cycle, false)
  const all = cyclic.chains.flatMap(entry => [entry.rootId, ...entry.items.map(node => node.id)])
  assert.equal(new Set(all).size, 4)
})

test('orderTaskChains puts needs-human roots first, mixes completed with claimed, then other states and archived last', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row(10, { state: 'blocked' }),
    row(11, { state: 'claimed', blocked: { reason: 'Approve plan' } }),
    row(9, { state: 'waiting', blockedReason: 'Need a decision' }),
    row(12, { state: 'claimed' }),
    row(13, { state: 'ready' }),
    row(14, { state: 'waiting' }),
    row(15, { state: 'failed' }),
    row(16, { state: 'weird' }),
    row(17, { state: 'canceled' }),
    row(18, { state: 'completed' }),
    row(19, { state: 'completed', blocked: { reason: 'Closed with note' } }),
    row(20, { state: 'archived' }),
  ]))
  assert.deepEqual(chain.chains.map(entry => entry.rootId), ['9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20'])
  const ordered = orderTaskChains(chain.chains)
  assert.deepEqual(ordered.map(entry => entry.rootId), ['11', '10', '9', '19', '18', '12', '13', '14', '15', '16', '17', '20'])
  assert.deepEqual(chain.chains.map(entry => entry.rootId), ['9', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20'], 'input is not mutated')
})

test('orderTaskChains orders the same bucket newest first and numeric/string ids descending', () => {
  const built = buildTaskChain(normalizeBoardTasks([
    row('5', {}, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    row('10', {}, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    row('b', {}, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    row('a', {}, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    row('2', {}, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    row('z', {}, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    row('1', {}, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
  ]))
  assert.deepEqual(built.chains.map(entry => entry.rootId), ['2', 'z', '1', '5', '10', 'a', 'b'])
  const ordered = orderTaskChains(built.chains)
  assert.deepEqual(ordered.map(entry => entry.rootId), ['10', '5', '1', 'b', 'a', '2', 'z'])

  const ties = [
    { rootId: 'x', root: { id: 'same', state: 'ready', createdAt: 100 }, items: [{ id: 'first' }] },
    { rootId: 'y', root: { id: 'same', state: 'ready', createdAt: 100 }, items: [{ id: 'second' }] },
  ]
  assert.deepEqual(orderTaskChains(ties).map(entry => entry.items[0].id), ['first', 'second'])
})

test('orderTaskChains mixes completed with claimed by time and does not promote a root for a blocked child', () => {
  const built = buildTaskChain(normalizeBoardTasks([
    row(30, { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    row(31, { state: 'blocked', needs: ['30'], blocked: { reason: 'Child stuck' } }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    row(32, { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    row(40, { state: 'completed' }, {}, { createdAt: '2026-12-24T00:00:09.000Z' }),
    row(41, { state: 'archived' }, {}, { createdAt: '2026-12-24T00:00:10.000Z' }),
  ]))
  const ordered = orderTaskChains(built.chains)
  assert.deepEqual(ordered.map(entry => entry.rootId), ['40', '32', '30', '41'])
  assert.deepEqual(ordered.find(entry => entry.rootId === '30').items.map(node => node.id), ['31'])
})

test('orderTaskChains handles empty and malformed chain input safely', () => {
  assert.deepEqual(orderTaskChains(null), [])
  assert.deepEqual(orderTaskChains(undefined), [])
  assert.deepEqual(orderTaskChains([]), [])
  const valid = { rootId: 'ok', root: { id: '1', state: 'ready', createdAt: 1 }, items: [] }
  const result = orderTaskChains([
    null,
    'junk',
    {},
    { rootId: 'missing-root', root: null },
    { rootId: 'array-root', root: [] },
    valid,
  ])
  assert.deepEqual(result, [valid])
  const fallback = { rootId: 'r9', root: { state: 'ready', createdAt: 1 }, items: [] }
  assert.deepEqual(orderTaskChains([fallback]), [fallback])
})

test('groupTaskChains buckets roots by status priority and keeps within-group order', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row(300, { state: 'completed' }, {}, { createdAt: '2026-12-24T00:00:20.000Z' }),
    row(301, { state: 'completed', blocked: { reason: 'Closed' } }, {}, { createdAt: '2026-12-24T00:00:21.000Z' }),
    row(302, { state: 'canceled' }, {}, { createdAt: '2026-12-24T00:00:22.000Z' }),
    row(303, { state: 'weird' }, {}, { createdAt: '2026-12-24T00:00:23.000Z' }),
    row(304, { state: 'failed' }, {}, { createdAt: '2026-12-24T00:00:24.000Z' }),
    row(305, { state: 'waiting' }, {}, { createdAt: '2026-12-24T00:00:25.000Z' }),
    row(306, { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:26.000Z' }),
    row(307, { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:27.000Z' }),
    row(308, { state: 'blocked' }, {}, { createdAt: '2026-12-24T00:00:28.000Z' }),
    row(309, { state: 'claimed', blocked: { reason: 'Decision' } }, {}, { createdAt: '2026-12-24T00:00:29.000Z' }),
    row(310, { state: 'archived' }, {}, { createdAt: '2026-12-24T00:00:30.000Z' }),
  ]))
  const groups = groupTaskChains(chain.chains)
  assert.deepEqual(groups.map(group => group.key), [
    'needs-human',
    'claimed',
    'ready',
    'waiting',
    'failed',
    'unknown',
    'canceled',
    'archived',
  ])
  // Both blocked and non-completed blockedReason roots land in needs-human, newest first.
  assert.deepEqual(groups[0].chains.map(item => item.rootId), ['309', '308'])
  // Claimed and completed roots share one bucket ordered by time/id, newest first.
  assert.deepEqual(groups[1].chains.map(item => item.rootId), ['307', '301', '300'])
  assert.deepEqual(groups[7].chains.map(item => item.rootId), ['310'])
  assert.equal(taskChainGroupOf(chain.chains.find(item => item.rootId === '301')), 'claimed')
  assert.equal(taskChainGroupOf(chain.chains.find(item => item.rootId === '310')), 'archived')
  assert.equal(taskChainGroupOf(chain.chains.find(item => item.rootId === '303')), 'unknown')
  assert.equal(taskChainGroupOf({ root: null }), null)
  assert.deepEqual(groupTaskChains(chain.chains).flatMap(group => group.chains).length, chain.chains.length)
  assert.deepEqual(groupTaskChains(null), [])

  // Empty groups are omitted and group order follows only the buckets present.
  const onlyClaimed = groupTaskChains(chain.chains.filter(item => item.rootId === '307'))
  assert.deepEqual(onlyClaimed.map(group => group.key), ['claimed'])
})

test('buildTaskChainTree nests dependencies under their deepest same-root parent and keeps every node once', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row(100, { createdAt: '2026-12-24T00:00:01.000Z' }),
    row(101, { needs: ['100'] }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    row(102, { needs: ['100'] }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    row(103, { needs: ['101', '102'] }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
    row(104, { needs: ['103'] }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    row(105, { needs: ['101'] }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
  ]))
  const tree = buildTaskChainTree(chain)
  const root = tree.trees.get('100')
  assert.ok(root)
  assert.equal(root.id, '100')
  assert.equal(root.depth, 0)
  assert.equal(root.parentId, null)
  assert.deepEqual(root.children.map(item => item.id), ['101', '102'])
  assert.equal(root.children[0].depth, 1)
  assert.equal(root.children[1].depth, 1)
  assert.equal(tree.parentOf.get('103'), '101', 'join 103 nests under its first deepest same-root parent')
  assert.deepEqual(root.children[0].children.map(item => item.id), ['103', '105'])
  assert.equal(root.children[0].children[0].depth, 2)
  assert.equal(root.children[0].children[0].children[0].id, '104')
  assert.equal(root.children[0].children[0].children[0].depth, 3)
  assert.deepEqual(chain.nodes.find(node => node.id === '103').needs, ['101', '102'], 'other parent dependency stays in needs')
  const walked = []
  const walk = (node) => { walked.push(node.id); node.children.forEach(walk) }
  walk(root)
  assert.deepEqual(walked, ['100', '101', '103', '104', '105', '102'])
  assert.equal(new Set(walked).size, chain.nodes.length)
})

test('buildTaskChainTree follows rootOf for cross-root joins and terminates broken cycles', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row(10, {}, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    row(20, {}, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    row(30, { needs: ['10', '20'] }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    row(40, { needs: ['20', '30'] }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
  ]))
  const tree = buildTaskChainTree(chain)
  assert.deepEqual([...tree.trees.keys()], ['10', '20'])
  assert.equal(tree.parentOf.get('30'), '10')
  assert.equal(tree.parentOf.get('40'), '30', '40 attaches under same-root parent 30, not cross-root 20')
  assert.deepEqual(tree.trees.get('10').children.map(item => item.id), ['30'])
  assert.equal(tree.trees.get('20').children.length, 0)
  assert.deepEqual(chain.nodes.find(node => node.id === '40').needs, ['20', '30'], 'cross-root dependency remains visible')

  const cyclic = buildTaskChain(normalizeBoardTasks([
    row(1, { needs: ['2'] }),
    row(2, { needs: ['1'] }),
    row(3, { needs: ['1'] }),
    row(4, {}),
  ]))
  const cyclicTree = buildTaskChainTree(cyclic)
  const ids = []
  const visit = (node) => { ids.push(node.id); node.children.forEach(visit) }
  for (const root of cyclicTree.trees.values()) visit(root)
  assert.deepEqual(ids.sort(), ['1', '2', '3', '4'])
  assert.equal(new Set(ids).size, 4)
  assert.ok(cyclicTree.trees.has('1'))
  assert.ok(cyclicTree.trees.has('4'))
})

test('normalizeBoardTasks trims task.parent and defaults it to an empty string', () => {
  const tasks = normalizeBoardTasks([
    row(1, { state: 'ready', parent: '  big-root  ' }),
    row(2, { state: 'ready', parent: '' }),
    row(3, { state: 'ready' }),
    row(4, { state: 'ready', parent: 123 }),
  ])
  assert.deepEqual(tasks.map(task => task.parent), ['big-root', '', '', ''])
})

test('buildTaskChain follows explicit parent hierarchy and keeps parent-only and canceled descendants', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row(100, { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    row(101, { state: 'ready', parent: '100' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    row(102, { state: 'claimed', parent: '101' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    row(103, { state: 'canceled', parent: '100' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
    row(104, { state: 'completed', parent: '100' }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    row(200, { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
  ]))
  assert.equal(chain.hasCycle, false)
  assert.deepEqual(chain.roots, ['100', '200'])
  assert.deepEqual(chain.chains.map(entry => entry.rootId), ['100', '200'])
  assert.deepEqual(chain.chains[0].items.map(node => node.id), ['101', '102', '103', '104'])
  assert.deepEqual([...chain.rootOf], [
    ['100', '100'], ['101', '100'], ['102', '100'], ['103', '100'], ['104', '100'], ['200', '200'],
  ])
  assert.deepEqual(chain.childrenOf.get('100'), ['101', '103', '104'])
  assert.deepEqual(chain.childrenOf.get('101'), ['102'])
  assert.equal(chain.nodes.find(node => node.id === '101').parent, '100')
  assert.equal(chain.nodes.find(node => node.id === '102').depth, 2)
  assert.equal(chain.nodes.find(node => node.id === '103').state, 'canceled')
  const tree = buildTaskChainTree(chain)
  assert.equal(tree.parentOf.get('101'), '100')
  assert.equal(tree.parentOf.get('102'), '101')
  assert.equal(tree.parentOf.get('103'), '100')
  assert.equal(tree.parentOf.get('104'), '100')
  const root = tree.trees.get('100')
  assert.deepEqual(root.children.map(child => child.id), ['101', '103', '104'])
  assert.deepEqual(root.children[0].children.map(child => child.id), ['102'])
  assert.equal(root.children[0].children[0].depth, 2)
  const groups = groupTaskChains(chain.chains)
  assert.equal(groups.find(group => group.key === 'canceled'), undefined)
  const claimedGroup = groups.find(group => group.key === 'claimed')
  assert.deepEqual(claimedGroup.chains.map(entry => entry.rootId), ['100'])
  assert.equal(claimedGroup.chains[0].items.some(node => node.id === '103'), true)
})

test('explicit parent ownership wins over needs roots while needs stays a dependency', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row(10, { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    row(20, { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    row(30, { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    row(40, { state: 'ready', parent: '30', needs: ['10'] }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
    row(41, { state: 'ready', parent: '30', needs: ['20', '10'] }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
    row(50, { state: 'ready', needs: ['30'] }, {}, { createdAt: '2026-12-24T00:00:06.000Z' }),
    row(60, { state: 'ready', parent: '10', needs: ['20'] }, {}, { createdAt: '2026-12-24T00:00:07.000Z' }),
  ]))
  assert.equal(chain.rootOf.get('40'), '30')
  assert.equal(chain.rootOf.get('41'), '30')
  assert.equal(chain.rootOf.get('50'), '30', 'a task needing the big task joins its chain')
  assert.equal(chain.rootOf.get('60'), '10', 'explicit parent root 10 wins over need 20')
  assert.deepEqual(chain.nodes.find(node => node.id === '40').needs, ['10'])
  assert.deepEqual(chain.nodes.find(node => node.id === '40').parents, ['10'])
  assert.equal(chain.nodes.find(node => node.id === '40').parent, '30')
  assert.deepEqual(chain.childrenOf.get('30'), ['40', '41', '50'])
  const tree = buildTaskChainTree(chain)
  const root = tree.trees.get('30')
  assert.deepEqual(root.children.map(child => child.id), ['40', '41', '50'])
  assert.equal(tree.parentOf.get('40'), '30', 'explicit parent wins over its needs parent 10')
  assert.deepEqual(tree.trees.get('10').children.map(child => child.id), ['60'])
})

test('a big task with its own need joins that root chain and carries all parent descendants', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row(70, { state: 'ready' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    row(80, { state: 'claimed', needs: ['70'] }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    row(81, { state: 'canceled', parent: '80' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    row(82, { state: 'ready', parent: '81' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
  ]))
  assert.equal(chain.rootOf.get('80'), '70')
  assert.equal(chain.rootOf.get('81'), '70')
  assert.equal(chain.rootOf.get('82'), '70')
  assert.deepEqual(chain.chains.map(entry => entry.rootId), ['70'])
  assert.deepEqual(chain.chains[0].items.map(node => node.id), ['80', '81', '82'])
  assert.equal(chain.nodes.find(node => node.id === '80').depth, 1)
  assert.equal(chain.nodes.find(node => node.id === '81').depth, 2)
  assert.equal(chain.nodes.find(node => node.id === '82').depth, 3)
  const tree = buildTaskChainTree(chain)
  const root = tree.trees.get('70')
  assert.equal(tree.parentOf.get('80'), '70', 'big task nests under its need root')
  assert.equal(tree.parentOf.get('81'), '80', 'canceled child stays nested under the big task')
  assert.equal(tree.parentOf.get('82'), '81')
  assert.equal(root.children[0].children[0].children[0].id, '82')
})

test('explicit parent cycles and missing parents stay safe and keep every node in one chain', () => {
  const cyclic = buildTaskChain(normalizeBoardTasks([
    row(1, { parent: '2' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    row(2, { parent: '1' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    row(3, { parent: '2' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
  ]))
  assert.equal(cyclic.hasCycle, true)
  assert.deepEqual(cyclic.roots, ['1'])
  assert.deepEqual([...cyclic.rootOf], [['1', '1'], ['2', '1'], ['3', '1']])
  assert.deepEqual(cyclic.brokenEdges.map(edge => edge.id), ['2->1'])
  assert.equal(cyclic.nodes.every(node => node.parent !== ''), true)
  assert.deepEqual(cyclic.nodes.map(node => node.depth), [0, 1, 2])
  const cyclicTree = buildTaskChainTree(cyclic)
  assert.equal(cyclicTree.parentOf.get('2'), '1')
  assert.equal(cyclicTree.parentOf.get('3'), '2')
  const walked = []
  const walk = node => { walked.push(node.id); node.children.forEach(walk) }
  walk(cyclicTree.trees.get('1'))
  assert.deepEqual(walked, ['1', '2', '3'])

  const missing = buildTaskChain(normalizeBoardTasks([
    row(5, { parent: '999' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    row(6, { parent: '999', needs: ['5'] }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    row(7, { parent: '7' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
  ]))
  assert.equal(missing.hasCycle, false)
  assert.deepEqual(missing.chains.map(entry => entry.rootId), ['5', '7'])
  assert.deepEqual(missing.chains[0].items.map(node => node.id), ['6'])
  assert.equal(missing.rootOf.get('5'), '5')
  assert.equal(missing.rootOf.get('6'), '5')
  assert.equal(missing.rootOf.get('7'), '7')
  assert.equal(missing.nodes.find(node => node.id === '5').parent, '999')
})

test('deep parent-only hierarchy keeps canceled and needs children under the big-task root', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row(500, { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    row(501, { state: 'ready', parent: '500' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
    row(502, { state: 'claimed', parent: '501' }, {}, { createdAt: '2026-12-24T00:00:03.000Z' }),
    row(503, { state: 'canceled', parent: '500' }, {}, { createdAt: '2026-12-24T00:00:04.000Z' }),
    row(504, { state: 'ready', parent: '501', needs: ['500'] }, {}, { createdAt: '2026-12-24T00:00:05.000Z' }),
  ]))
  assert.deepEqual(chain.roots, ['500'])
  assert.deepEqual(chain.chains.map(entry => entry.rootId), ['500'])
  assert.deepEqual(chain.chains[0].items.map(node => node.id), ['501', '502', '503', '504'])
  assert.equal(chain.nodes.find(node => node.id === '501').needs.length, 0, 'parent-only child has no needs edge')
  assert.equal(chain.nodes.find(node => node.id === '503').state, 'canceled')
  assert.deepEqual(chain.childrenOf.get('500'), ['501', '503', '504'])
  const tree = buildTaskChainTree(chain)
  assert.equal(tree.parentOf.get('501'), '500')
  assert.equal(tree.parentOf.get('502'), '501')
  assert.equal(tree.parentOf.get('503'), '500')
  assert.equal(tree.parentOf.get('504'), '501')
  const root = tree.trees.get('500')
  assert.deepEqual(root.children.map(child => child.id), ['501', '503'])
  assert.deepEqual(root.children[0].children.map(child => child.id), ['502', '504'])
  const groups = groupTaskChains(chain.chains)
  assert.deepEqual(groups.map(group => group.key), ['claimed'])
  assert.equal(groups[0].chains[0].rootId, '500')
  assert.equal(groups[0].chains[0].items.some(item => item.id === '503'), true, 'canceled child stays in the big-task chain')
  const canceled = groupTaskChains(buildTaskChain(normalizeBoardTasks([
    row(500, { state: 'claimed' }, {}, { createdAt: '2026-12-24T00:00:01.000Z' }),
    row(503, { state: 'canceled', parent: '500' }, {}, { createdAt: '2026-12-24T00:00:02.000Z' }),
  ]))).find(group => group.key === 'canceled')
  assert.equal(canceled, undefined, 'a canceled child does not create its own root chain')
})
