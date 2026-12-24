import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildTaskChain,
  computeTaskChainGraph,
  normalizeBoardTasks,
  taskLineageOf,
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

test('computeTaskChainGraph lays nodes on one spine with adjacent, cubic, and shoulder edges in up to three lanes', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row(1, {}),
    row(2, { needs: ['1'] }),
    row(3, { needs: ['1'] }),
    row(4, { needs: ['2', '3'] }),
  ]))
  const graph = computeTaskChainGraph(chain.nodes)
  assert.equal(graph.points.length, 4)
  assert.ok(graph.points.every(point => point.x === graph.points[0].x), 'all points share one spine x')
  assert.equal(graph.edges.find(edge => edge.id === '1->2').kind, 'adjacent')
  assert.match(graph.edges.find(edge => edge.id === '1->2').d, /^M \d+ [\d.]+ L \d+ [\d.]+$/)
  assert.equal(graph.edges.find(edge => edge.id === '1->3').kind, 'shoulder')
  assert.match(graph.edges.find(edge => edge.id === '1->3').d, / C /)
  assert.equal(graph.edges.find(edge => edge.id === '2->4').kind, 'shoulder')
  assert.equal(graph.edges.find(edge => edge.id === '2->4').lane, 1)
  assert.equal(graph.edges.find(edge => edge.id === '3->4').kind, 'adjacent')
  assert.ok(graph.railWidth >= 32)
  assert.ok(graph.height > 0)

  const close = computeTaskChainGraph(chain.nodes, { 1: 28, 2: 42, 3: 54, 4: 70 })
  assert.equal(close.edges.find(edge => edge.id === '1->3').kind, 'curve')
  assert.equal(close.edges.find(edge => edge.id === '2->4').kind, 'curve')

  const overflowNodes = [
    { id: '0', state: 'ready', needs: [] },
    { id: '1', state: 'ready', needs: [] },
    { id: '2', state: 'ready', needs: [] },
    { id: '3', state: 'ready', needs: [] },
    { id: '4', state: 'ready', needs: [] },
    { id: '9', state: 'ready', parents: ['0', '1', '2', '3'] },
  ]
  const overflow = computeTaskChainGraph(overflowNodes)
  const lanes = overflow.edges.map(edge => edge.lane)
  assert.ok(lanes.every(lane => lane >= 0 && lane <= 2), 'lanes stay within three tracks')
  assert.equal(overflow.railWidth, 14 + 3 * 12 + 6)
  assert.equal(overflow.edges.filter(edge => edge.faded).length, 1)
})

test('taskLineageOf highlights ancestors and descendants while dropping edges outside the lineage', () => {
  const chain = buildTaskChain(normalizeBoardTasks([
    row(157, {}),
    row(159, { needs: ['157'] }),
    row(160, { needs: ['157'] }),
    row(161, { needs: ['159', '160'] }),
    row(162, { needs: ['161'] }),
    row(170, {}),
  ]))
  const lineage = taskLineageOf(chain.nodes, chain.edges, '159')
  assert.ok(lineage)
  assert.deepEqual([...lineage.nodeIds].sort(), ['157', '159', '161', '162'])
  assert.deepEqual([...lineage.edgeIds].sort(), ['157->159', '159->161', '161->162'])
  assert.equal(taskLineageOf(chain.nodes, chain.edges, null), null)
  assert.equal(taskLineageOf(chain.nodes, chain.edges, 'missing'), null)
})
