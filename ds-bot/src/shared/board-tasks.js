// DSH Board tasks as a dependency chain: pure normalization, DAG construction
// (needs edges, multi-parent support, cycle tolerance) and rail geometry for the
// read-only Task chain side app. No DOM or network access here.

export const TASK_CHAIN_MAX_LANES = 3
export const TASK_CHAIN_LANE_GAP = 12
export const TASK_CHAIN_POINT_INSET = 14
export const TASK_CHAIN_LANE_PAD = 6
export const TASK_CHAIN_ROW_HEIGHT = 56

const textOf = value => (typeof value === 'string' ? value : '')

function clipTitle(text, max = 120) {
  const line = text.split(/\r?\n/).map(part => part.trim()).find(part => part !== '') ?? ''
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function timeOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const ms = Date.parse(value)
    if (Number.isFinite(ms)) return ms
  }
  return 0
}

function countOf(value) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0
}

function assigneeOf(value) {
  const raw = textOf(value).trim()
  if (raw === '') return ''
  const plus = raw.lastIndexOf('+')
  return (plus >= 0 ? raw.slice(plus + 1) : raw).trim()
}

function authorOf(message) {
  const author = message?.author
  if (typeof author === 'string') return author.trim()
  const fromAuthor = textOf(author?.name) || textOf(author?.handle)
  if (fromAuthor.trim() !== '') return fromAuthor.trim()
  const by = message?.by
  if (typeof by === 'string') return by.trim()
  return (textOf(by?.name) || textOf(by?.handle) || textOf(by?.actor)).trim()
}

function labelsOf(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const labels = {}
  for (const [key, raw] of Object.entries(value)) {
    if (key === 'board.task' || raw === undefined || raw === null) continue
    labels[key] = typeof raw === 'string' ? raw : JSON.stringify(raw)
  }
  return labels
}

function needsOf(value) {
  if (!Array.isArray(value)) return []
  const out = []
  const seen = new Set()
  for (const raw of value) {
    if (raw === null || raw === undefined) continue
    const id = String(raw).trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

function blockedReasonOf(task) {
  if (typeof task.blockedReason === 'string' && task.blockedReason.trim() !== '') return task.blockedReason.trim()
  if (typeof task.blocked === 'string' && task.blocked.trim() !== '') return task.blocked.trim()
  if (task.blocked && typeof task.blocked === 'object') {
    return (textOf(task.blocked.reason) || textOf(task.blocked.message)).trim()
  }
  return ''
}

/** Normalize the Board read rows; rows without a task or id, and duplicates, are skipped. */
export function normalizeBoardTasks(rows) {
  const list = Array.isArray(rows) ? rows : []
  const seen = new Set()
  const out = []
  for (const row of list) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) continue
    const message = row.message
    if (message === null || typeof message !== 'object' || Array.isArray(message)) continue
    const task = message.task
    if (task === null || typeof task !== 'object' || Array.isArray(task)) continue
    const id = message.id === null || message.id === undefined ? '' : String(message.id).trim()
    if (id === '' || seen.has(id)) continue
    seen.add(id)
    const text = textOf(message.text)
    const state = textOf(task.state).trim() || 'ready'
    const labels = labelsOf(message.labels)
    out.push({
      id,
      title: clipTitle(text),
      text,
      state,
      needs: needsOf(task.needs),
      assignee: assigneeOf(task.for),
      author: authorOf(message),
      result: textOf(task.result).trim(),
      blockedReason: blockedReasonOf(task),
      reason: textOf(task.reason).trim(),
      createdAt: timeOf(message.createdAt),
      channel: textOf(message.channel).trim(),
      labels,
      replies: countOf(row.replies),
      last: row.last ?? null,
    })
  }
  return out
}

function idNumber(id) {
  const text = String(id).trim()
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) ? value : null
}

function compareIds(left, right) {
  const a = idNumber(left)
  const b = idNumber(right)
  if (a !== null && b !== null) return a - b
  if (a !== null) return -1
  if (b !== null) return 1
  return String(left).localeCompare(String(right))
}

function insertSorted(list, item, compare) {
  let low = 0
  let high = list.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (compare(list[mid], item) <= 0) low = mid + 1
    else high = mid
  }
  list.splice(low, 0, item)
}

/**
 * Build the task DAG from normalized tasks. Missing parents stay as markers on the
 * child (no fake nodes), self references are ignored, and cycles are broken by
 * ordering the remaining nodes stably and dropping the back edges into brokenEdges.
 */
export function buildTaskChain(tasks) {
  const list = Array.isArray(tasks) ? tasks : []
  const base = []
  const baseById = new Map()
  const inputIndex = new Map()
  for (const raw of list) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
    const id = raw.id === null || raw.id === undefined ? '' : String(raw.id).trim()
    if (id === '' || baseById.has(id)) continue
    const node = { ...raw, id }
    base.push(node)
    baseById.set(id, node)
    inputIndex.set(id, base.length - 1)
  }

  const compare = (left, right) => {
    const a = baseById.get(left)
    const b = baseById.get(right)
    const created = (Number.isFinite(a?.createdAt) ? a.createdAt : 0) - (Number.isFinite(b?.createdAt) ? b.createdAt : 0)
    if (created !== 0) return created
    const byId = compareIds(left, right)
    if (byId !== 0) return byId
    return (inputIndex.get(left) ?? 0) - (inputIndex.get(right) ?? 0)
  }

  const cleanNeeds = new Map()
  const missingByNode = new Map()
  const missingAll = new Set()
  const edges = []
  for (const node of base) {
    const id = node.id
    const rawNeeds = needsOf(node.needs).filter(need => need !== id)
    cleanNeeds.set(id, rawNeeds)
    const missing = []
    for (const need of rawNeeds) {
      if (!baseById.has(need)) {
        missing.push(need)
        missingAll.add(need)
        continue
      }
      edges.push({ id: `${need}->${id}`, from: need, to: id })
    }
    missingByNode.set(id, missing)
  }

  const incoming = new Map(base.map(node => [node.id, 0]))
  const outgoing = new Map(base.map(node => [node.id, []]))
  for (const edge of edges) {
    incoming.set(edge.to, incoming.get(edge.to) + 1)
    outgoing.get(edge.from).push(edge.to)
  }

  const ready = base.map(node => node.id).filter(id => incoming.get(id) === 0).sort(compare)
  const order = []
  const emitted = new Set()
  while (ready.length > 0) {
    const id = ready.shift()
    order.push(id)
    emitted.add(id)
    for (const child of outgoing.get(id)) {
      const left = incoming.get(child) - 1
      incoming.set(child, left)
      if (left === 0) insertSorted(ready, child, compare)
    }
  }

  const remaining = base.map(node => node.id).filter(id => !emitted.has(id))
  const remainingSet = new Set(remaining)
  if (remaining.length > 0) {
    remaining.sort(compare)
    for (const id of remaining) order.push(id)
  }

  const position = new Map(order.map((id, index) => [id, index]))
  const kept = []
  const broken = []
  for (const edge of edges) {
    if (position.get(edge.from) < position.get(edge.to)) kept.push(edge)
    else broken.push(edge)
  }
  const byPosition = (left, right) => (
    position.get(left.from) - position.get(right.from)
    || position.get(left.to) - position.get(right.to)
    || compareIds(left.id, right.id)
  )
  kept.sort(byPosition)
  broken.sort(byPosition)

  const parentsOf = new Map(order.map(id => [id, []]))
  const childrenOf = new Map(order.map(id => [id, []]))
  for (const edge of kept) {
    parentsOf.get(edge.to).push(edge.from)
    childrenOf.get(edge.from).push(edge.to)
  }

  const depths = new Map()
  for (const id of order) {
    let depth = 0
    for (const parent of parentsOf.get(id)) depth = Math.max(depth, (depths.get(parent) ?? 0) + 1)
    depths.set(id, depth)
  }

  const nodes = order.map((id) => {
    const node = baseById.get(id)
    return {
      ...node,
      needs: cleanNeeds.get(id) ?? [],
      missingNeeds: missingByNode.get(id) ?? [],
      parents: parentsOf.get(id),
      depth: depths.get(id) ?? 0,
      cycle: remainingSet.has(id),
    }
  })

  return {
    nodes,
    edges: kept,
    roots: order.filter(id => parentsOf.get(id).length === 0),
    childrenOf,
    missingNeeds: [...missingAll].sort(compareIds),
    hasCycle: remaining.length > 0 || broken.length > 0,
    brokenEdges: broken,
  }
}

/**
 * Route the task rail beside measured rows: nodes sit on one fixed spine x; a
 * parent-to-child edge between adjacent rows is straight, a short jump is a cubic
 * Bézier, a long jump sweeps out along a lane shoulder. Up to three lanes carry
 * overlapping jumps; overflow reuses the lane that frees up first and is marked faded.
 */
export function computeTaskChainGraph(nodes, rowCenters = null, options = {}) {
  const list = Array.isArray(nodes) ? nodes : []
  const laneGap = Number.isFinite(options.laneGap) ? options.laneGap : TASK_CHAIN_LANE_GAP
  const pointInset = Number.isFinite(options.pointInset) ? options.pointInset : TASK_CHAIN_POINT_INSET
  const lanePad = Number.isFinite(options.lanePad) ? options.lanePad : TASK_CHAIN_LANE_PAD
  const maxLanes = Math.max(1, Number.isFinite(options.maxLanes) ? options.maxLanes : TASK_CHAIN_MAX_LANES)
  const fallback = Number.isFinite(options.rowHeight) ? options.rowHeight : TASK_CHAIN_ROW_HEIGHT

  const index = new Map()
  for (let row = 0; row < list.length; row += 1) {
    const node = list[row]
    if (!node || node.id === undefined || node.id === null) continue
    const id = String(node.id)
    if (!index.has(id)) index.set(id, row)
  }
  const centerOf = (node, row) => {
    const id = node?.id === undefined || node?.id === null ? '' : String(node.id)
    const measured = rowCenters !== null && typeof rowCenters === 'object' && Object.hasOwn(rowCenters, id) ? rowCenters[id] : undefined
    return Number.isFinite(measured) ? measured : row * fallback + fallback / 2
  }
  const rows = list.map((node, row) => ({ node, row, y: centerOf(node, row), id: String(node?.id ?? '') }))

  const candidates = []
  const seenEdges = new Set()
  for (const row of rows) {
    const parents = Array.isArray(row.node?.parents) ? row.node.parents : (Array.isArray(row.node?.needs) ? row.node.needs : [])
    for (const rawParent of parents) {
      if (rawParent === null || rawParent === undefined) continue
      const parentId = String(rawParent)
      if (parentId === row.id) continue
      const from = index.get(parentId)
      if (from === undefined || from >= row.row) continue
      const id = `${parentId}->${row.id}`
      if (seenEdges.has(id)) continue
      seenEdges.add(id)
      candidates.push({ from, to: row.row, fromId: parentId, toId: row.id, id })
    }
  }
  candidates.sort((left, right) => left.from - right.from || left.to - right.to || compareIds(left.id, right.id))

  const laneEnd = []
  const assignments = []
  let topLane = -1
  for (const edge of candidates) {
    const adjacent = edge.to === edge.from + 1
    let lane = 0
    let faded = false
    if (!adjacent) {
      lane = -1
      for (let candidateLane = 0; candidateLane < maxLanes; candidateLane += 1) {
        if ((laneEnd[candidateLane] ?? -1) < edge.from) {
          lane = candidateLane
          break
        }
      }
      if (lane < 0) {
        faded = true
        lane = 0
        for (let candidateLane = 1; candidateLane < maxLanes; candidateLane += 1) {
          if ((laneEnd[candidateLane] ?? -1) < (laneEnd[lane] ?? -1)) lane = candidateLane
        }
      }
      laneEnd[lane] = Math.max(laneEnd[lane] ?? -1, edge.to)
      if (lane > topLane) topLane = lane
    }
    assignments.push({ ...edge, adjacent, lane, faded })
  }

  const laneCount = Math.max(1, topLane + 1)
  const railWidth = pointInset + laneCount * laneGap + lanePad
  const pointX = railWidth - pointInset
  const laneX = lane => pointX - (lane + 1) * laneGap

  const edges = assignments.map((edge) => {
    const y1 = rows[edge.from].y
    const y2 = rows[edge.to].y
    if (edge.adjacent) {
      return {
        id: edge.id,
        from: edge.fromId,
        to: edge.toId,
        lane: 0,
        kind: 'adjacent',
        faded: false,
        d: `M ${pointX} ${y1} L ${pointX} ${y2}`,
      }
    }
    const x = laneX(edge.lane)
    const gap = y2 - y1
    if (gap > 64) {
      const shoulder = Math.min(28, Math.max(6, gap / 2 - 2))
      return {
        id: edge.id,
        from: edge.fromId,
        to: edge.toId,
        lane: edge.lane,
        kind: 'shoulder',
        faded: edge.faded,
        d: `M ${pointX} ${y1} C ${pointX - 6} ${y1}, ${x} ${y1}, ${x} ${y1 + shoulder} L ${x} ${y2 - shoulder} C ${x} ${y2}, ${pointX - 6} ${y2}, ${pointX} ${y2}`,
      }
    }
    const bend = Math.min(Math.max(Math.abs(gap) * 0.52, 8), 24)
    return {
      id: edge.id,
      from: edge.fromId,
      to: edge.toId,
      lane: edge.lane,
      kind: 'curve',
      faded: edge.faded,
      d: `M ${pointX} ${y1} C ${x} ${y1 + bend}, ${x} ${y2 - bend}, ${pointX} ${y2}`,
    }
  })

  const points = rows.map(row => ({
    id: row.id,
    x: pointX,
    y: row.y,
    depth: Number.isInteger(row.node?.depth) ? row.node.depth : 0,
    state: row.node?.state ?? '',
  }))
  const maxY = rows.reduce((best, row) => Math.max(best, row.y), 0)
  return {
    railWidth,
    height: Math.max(0, Math.round(maxY + fallback / 2)),
    points,
    edges,
  }
}

/** Ancestors and descendants of focusId, plus the edges that connect them. */
export function taskLineageOf(nodes, edges, focusId) {
  if (focusId === null || focusId === undefined) return null
  const focus = String(focusId)
  const list = Array.isArray(nodes) ? nodes : []
  const known = new Set()
  for (const node of list) {
    if (node && node.id !== undefined && node.id !== null) known.add(String(node.id))
  }
  if (!known.has(focus)) return null
  const parents = new Map()
  const children = new Map()
  const edgeList = Array.isArray(edges) ? edges : []
  for (const edge of edgeList) {
    if (!edge) continue
    const from = String(edge.from)
    const to = String(edge.to)
    if (!known.has(from) || !known.has(to)) continue
    if (!parents.has(to)) parents.set(to, [])
    parents.get(to).push(from)
    if (!children.has(from)) children.set(from, [])
    children.get(from).push(to)
  }
  const nodeIds = new Set([focus])
  const walk = (start, map) => {
    const queue = [start]
    while (queue.length > 0) {
      const current = queue.shift()
      for (const next of map.get(current) ?? []) {
        if (nodeIds.has(next)) continue
        nodeIds.add(next)
        queue.push(next)
      }
    }
  }
  walk(focus, parents)
  walk(focus, children)
  const edgeIds = new Set()
  for (const edge of edgeList) {
    if (!edge) continue
    const from = String(edge.from)
    const to = String(edge.to)
    if (!nodeIds.has(from) || !nodeIds.has(to)) continue
    edgeIds.add(edge.id ?? `${from}->${to}`)
  }
  return { nodeIds, edgeIds }
}
