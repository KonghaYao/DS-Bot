// DSH Board tasks as root dependency trees: pure normalization, DAG construction
// (needs edges, multi-parent support, cycle tolerance), chain ownership and nested
// tree building for the Task chain surfaces. No DOM or network access here.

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

function titleOf(message) {
  const taskTitle = textOf(message?.task?.title).trim()
  if (taskTitle !== '') return taskTitle
  return textOf(message?.title).trim()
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

function parentOf(task) {
  return textOf(task?.parent).trim()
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
    const title = titleOf(message)
    const state = textOf(task.state).trim() || 'ready'
    const labels = labelsOf(message.labels)
    out.push({
      id,
      title: title || clipTitle(text),
      text,
      state,
      parent: parentOf(task),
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

const LINKED_TODO_TASK_ID_RE = /^[A-Za-z0-9._:-]{1,80}$/

function linkedTaskIdOf(value) {
  const id = textOf(value).trim()
  return LINKED_TODO_TASK_ID_RE.test(id) ? id : ''
}

/** Normalize the read rows of Thread Map to-dos linked to Board tasks; invalid or duplicate rows are skipped. */
export function normalizeLinkedTodos(rows) {
  const list = Array.isArray(rows) ? rows : []
  const seen = new Set()
  const out = []
  for (const row of list) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) continue
    const id = typeof row.id === 'number' && Number.isFinite(row.id) ? String(row.id) : textOf(row.id).trim()
    const boardTaskId = linkedTaskIdOf(row.boardTaskId)
    const scopeId = textOf(row.scopeId).trim()
    const text = textOf(row.text).trim()
    if (id === '' || boardTaskId === '' || scopeId === '' || text === '') continue
    const key = `${scopeId}\0${id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      id,
      boardTaskId,
      scopeId,
      scopeKind: textOf(row.scopeKind).trim() === 'room' ? 'room' : 'bot',
      scopeName: textOf(row.scopeName).trim(),
      text,
      done: row.done === true,
      source: textOf(row.source).trim() || 'heuristic',
      syncedRoomTodoId: textOf(row.syncedRoomTodoId).trim() || null,
      nodeId: textOf(row.nodeId).trim() || null,
      turn: Number.isInteger(row.turn) ? row.turn : null,
      anchorSessionId: textOf(row.anchorSessionId).trim() || null,
      messageId: textOf(row.messageId).trim() || null,
      snippet: textOf(row.snippet),
      createdAt: timeOf(row.createdAt),
      updatedAt: timeOf(row.updatedAt),
    })
  }
  return out
}

/** Group linked Thread Map to-dos by Board task id; open items come first, then oldest first. */
export function groupTodosByTask(todos) {
  const grouped = new Map()
  for (const todo of Array.isArray(todos) ? todos : []) {
    if (todo === null || typeof todo !== 'object' || Array.isArray(todo)) continue
    const taskId = linkedTaskIdOf(todo.boardTaskId)
    if (taskId === '') continue
    const bucket = grouped.get(taskId) ?? []
    bucket.push(todo)
    grouped.set(taskId, bucket)
  }
  for (const bucket of grouped.values()) {
    bucket.sort((left, right) => (
      Number(left.done === true) - Number(right.done === true)
      || (Number.isFinite(left.createdAt) ? left.createdAt : 0) - (Number.isFinite(right.createdAt) ? right.createdAt : 0)
      || String(left.id).localeCompare(String(right.id))
    ))
  }
  return grouped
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
 * child (no fake nodes), self references are ignored, cycles are broken by ordering
 * the remaining nodes stably and dropping the back edges into brokenEdges, and every
 * node belongs to exactly one root chain (multi-root joins pick the earliest root).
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
  for (const edge of kept) parentsOf.get(edge.to).push(edge.from)

  const rawParentById = new Map(base.map(node => [node.id, textOf(node.parent).trim()]))
  const parentOf = new Map()
  for (const id of order) {
    const rawParent = rawParentById.get(id) ?? ''
    if (rawParent === '' || rawParent === id || !baseById.has(rawParent)) continue
    parentOf.set(id, rawParent)
  }
  // Explicit parent chains are a forest: break a cycle by dropping the edge of the
  // ancestor that closes it, keeping the earliest-visited node as the hierarchy root.
  const brokenParentEdges = []
  for (const start of Array.from(parentOf.keys()).sort(compare)) {
    if (!parentOf.has(start)) continue
    const seen = new Set()
    let current = start
    while (current !== undefined && current !== null) {
      if (seen.has(current)) {
        const brokenChild = current
        const brokenParent = parentOf.get(brokenChild)
        parentOf.delete(brokenChild)
        brokenParentEdges.push({ id: `${brokenParent}->${brokenChild}`, from: brokenParent, to: brokenChild })
        break
      }
      seen.add(current)
      current = parentOf.get(current)
    }
  }

  const depthMemo = new Map()
  const depthOfNode = (id, stack) => {
    if (depthMemo.has(id)) return depthMemo.get(id)
    if (stack.has(id)) return 0
    stack.add(id)
    let depth = 0
    const hierarchyParent = parentOf.get(id)
    if (hierarchyParent !== undefined) {
      depth = depthOfNode(hierarchyParent, stack) + 1
    } else {
      for (const parent of parentsOf.get(id) ?? []) {
        depth = Math.max(depth, depthOfNode(parent, stack) + 1)
      }
    }
    stack.delete(id)
    depthMemo.set(id, depth)
    return depth
  }

  const nodes = order.map((id) => {
    const node = baseById.get(id)
    return {
      ...node,
      parent: rawParentById.get(id) ?? '',
      needs: cleanNeeds.get(id) ?? [],
      missingNeeds: missingByNode.get(id) ?? [],
      parents: parentsOf.get(id),
      depth: depthOfNode(id, new Set()),
      cycle: remainingSet.has(id),
    }
  })

  // Explicit parent ownership wins over needs: a child follows its parent's top
  // ancestor chain root. Nodes without a parent use the existing needs reachability
  // rule (multi-root joins pick the earliest root). The recursion guard keeps mixed
  // parent/needs cycles finite.
  const rootMemo = new Map()
  const rootOfNode = (id, stack) => {
    if (rootMemo.has(id)) return rootMemo.get(id)
    if (stack.has(id)) return id
    stack.add(id)
    let root
    const hierarchyParent = parentOf.get(id)
    if (hierarchyParent !== undefined) {
      const parentRoot = rootOfNode(hierarchyParent, stack)
      root = parentRoot ?? hierarchyParent
    } else {
      const parents = parentsOf.get(id) ?? []
      if (parents.length === 0) {
        root = id
      } else {
        const reachable = new Set()
        for (const parent of parents) {
          const parentRoot = rootOfNode(parent, stack)
          if (parentRoot !== null && parentRoot !== undefined) reachable.add(parentRoot)
        }
        if (reachable.size === 0) {
          root = id
        } else {
          let primary = null
          for (const candidate of reachable) {
            if (primary === null || compare(candidate, primary) < 0) primary = candidate
          }
          root = primary ?? id
        }
      }
    }
    stack.delete(id)
    rootMemo.set(id, root)
    return root
  }
  const rootOf = new Map()
  for (const id of order) rootOf.set(id, String(rootOfNode(id, new Set())))
  const roots = order.filter(id => rootOf.get(id) === id).sort(compare)

  const childrenOf = new Map(order.map(id => [id, []]))
  for (const edge of kept) childrenOf.get(edge.from).push(edge.to)
  for (const [childId, parentId] of parentOf) {
    const children = childrenOf.get(parentId)
    if (children && !children.includes(childId)) children.push(childId)
  }
  for (const children of childrenOf.values()) {
    children.sort((left, right) => (
      (position.get(left) ?? 0) - (position.get(right) ?? 0)
      || compare(left, right)
    ))
  }

  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const chains = roots.map((rootId) => {
    const root = nodeById.get(rootId)
    const items = nodes.filter(node => node.id !== rootId && rootOf.get(node.id) === rootId)
    return { rootId, root, items, descendants: items.length }
  })
  const brokenEdges = [...broken, ...brokenParentEdges]

  return {
    nodes,
    edges: kept,
    roots,
    rootOf,
    chains,
    childrenOf,
    missingNeeds: [...missingAll].sort(compareIds),
    hasCycle: remaining.length > 0 || brokenEdges.length > 0,
    brokenEdges,
  }
}

/**
 * Build one nested dependency tree per root chain. Every node appears once, in the
 * tree of its primary root (rootOf). A node with several same-root parents nests
 * under its deepest same-root parent (ties keep the first parent in parents order);
 * its other prerequisites stay visible in node.needs. Cross-root parents never pull
 * a node into another root's tree, missing parents are skipped, and requiring a
 * strictly smaller parent depth keeps cycle-broken graphs finite.
 *
 * Returns { trees, parentOf, childrenOf, nodeById }; every tree node is
 * { id, node, parentId, rootId, depth, children } where depth is its nesting depth.
 */
export function buildTaskChainTree(chain) {
  const listed = Array.isArray(chain?.nodes) ? chain.nodes : []
  const nodeById = new Map()
  for (const raw of listed) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
    const id = raw.id === null || raw.id === undefined ? '' : String(raw.id).trim()
    if (id === '' || nodeById.has(id)) continue
    nodeById.set(id, id === raw.id ? raw : { ...raw, id })
  }
  const rootMap = chain?.rootOf instanceof Map ? chain.rootOf : new Map()
  const rootOf = (id) => {
    const root = rootMap.get(id)
    const mapped = root === null || root === undefined ? '' : String(root).trim()
    return mapped !== '' && nodeById.has(mapped) ? mapped : id
  }
  const depthOf = (node) => (Number.isFinite(node?.depth) ? node.depth : 0)

  const parentOf = new Map()
  const childrenByParent = new Map([...nodeById.keys()].map(id => [id, []]))
  const explicitParent = new Map()
  for (const [id, node] of nodeById) {
    if (rootOf(id) === id) continue
    const wanted = textOf(node.parent).trim()
    if (wanted === '' || wanted === id || !nodeById.has(wanted)) continue
    if (rootOf(wanted) !== rootOf(id)) continue
    explicitParent.set(id, wanted)
  }
  for (const start of Array.from(explicitParent.keys())) {
    if (!explicitParent.has(start)) continue
    const seen = new Set()
    let current = start
    while (current !== undefined && current !== null) {
      if (seen.has(current)) {
        explicitParent.delete(current)
        break
      }
      seen.add(current)
      current = explicitParent.get(current)
    }
  }
  for (const id of nodeById.keys()) {
    if (rootOf(id) === id) parentOf.set(id, null)
    else if (explicitParent.has(id)) parentOf.set(id, explicitParent.get(id))
  }
  for (const [id, node] of nodeById) {
    if (parentOf.has(id)) continue
    const rootId = rootOf(id)
    let primary = null
    let bestDepth = -Infinity
    for (const rawParent of Array.isArray(node.parents) ? node.parents : []) {
      const parentId = rawParent === null || rawParent === undefined ? '' : String(rawParent).trim()
      const parent = nodeById.get(parentId)
      if (parent === undefined || parentId === id || rootOf(parentId) !== rootId) continue
      const parentDepth = depthOf(parent)
      if (!(parentDepth < depthOf(node))) continue
      if (primary === null || parentDepth > bestDepth) {
        primary = parentId
        bestDepth = parentDepth
      }
    }
    if (primary === null) primary = rootId
    parentOf.set(id, primary)
  }
  for (const id of nodeById.keys()) {
    const parentId = parentOf.get(id)
    if (parentId !== null && parentId !== undefined) childrenByParent.get(parentId)?.push(id)
  }

  const childrenOf = new Map([...childrenByParent].map(([id, kids]) => [id, [...kids]]))

  const placed = new Set()
  const buildTreeNode = (id, rootId, depth) => {
    placed.add(id)
    const node = nodeById.get(id)
    const children = []
    for (const kid of childrenByParent.get(id) ?? []) {
      if (!placed.has(kid)) children.push(buildTreeNode(kid, rootId, depth + 1))
    }
    return { id, node, parentId: parentOf.get(id) ?? null, rootId, depth, children }
  }
  const rootOrder = []
  if (Array.isArray(chain?.roots)) {
    for (const rawRoot of chain.roots) {
      const rootId = rawRoot === null || rawRoot === undefined ? '' : String(rawRoot).trim()
      if (nodeById.has(rootId) && !rootOrder.includes(rootId)) rootOrder.push(rootId)
    }
  }
  for (const id of nodeById.keys()) {
    if (rootOf(id) === id && !rootOrder.includes(id)) rootOrder.push(id)
  }
  const trees = new Map()
  for (const rootId of rootOrder) {
    if (!placed.has(rootId)) trees.set(rootId, buildTreeNode(rootId, rootId, 0))
  }
  for (const id of nodeById.keys()) {
    if (!placed.has(id)) trees.set(id, buildTreeNode(id, id, 0))
  }
  return { trees, parentOf, childrenOf, nodeById }
}

// Root chain display order: needs-human first, then claimed together with completed,
// active states, failed, an unknown state, canceled, and archived last. Numeric ids
// sort before non-numeric ids.
export const TASK_CHAIN_GROUP_ORDER = ['needs-human', 'claimed', 'ready', 'waiting', 'failed', 'unknown', 'canceled', 'archived']
const GROUP_PRIORITY = new Map(TASK_CHAIN_GROUP_ORDER.map((key, index) => [key, index]))

/** The status bucket a root chain belongs to; null for malformed entries without a root. */
export function taskChainGroupOf(chain) {
  const root = chain?.root
  if (root === null || typeof root !== 'object' || Array.isArray(root)) return null
  const state = textOf(root.state).trim().toLowerCase()
  if (state === 'archived') return 'archived'
  if (state === 'completed') return 'claimed'
  if (state === 'blocked' || textOf(root.blockedReason).trim() !== '') return 'needs-human'
  if (state === 'canceled') return 'canceled'
  if (state === 'claimed' || state === 'ready' || state === 'waiting' || state === 'failed') return state
  return 'unknown'
}

function chainPriorityOf(chain) {
  const group = taskChainGroupOf(chain)
  return group === null ? null : GROUP_PRIORITY.get(group)
}

function compareChainIdsDesc(left, right) {
  const a = idNumber(left)
  const b = idNumber(right)
  if (a !== null && b !== null) return b - a
  if (a !== null) return -1
  if (b !== null) return 1
  return String(right).localeCompare(String(left))
}

/**
 * Order root chains for display without touching their items: needs-human roots first
 * (state blocked or a non-empty blockedReason, except completed roots), then the mixed
 * claimed/completed bucket, ready, waiting, failed, unknown states, canceled, and
 * archived last. Within a bucket newer roots come first, then larger numeric / later
 * string ids; input order is the final stable tiebreak. Malformed entries without a
 * root are skipped.
 */
export function orderTaskChains(chains) {
  if (!Array.isArray(chains)) return []
  const entries = []
  for (let index = 0; index < chains.length; index += 1) {
    const chain = chains[index]
    const priority = chainPriorityOf(chain)
    if (priority === null) continue
    entries.push({ chain, priority, index })
  }
  entries.sort((left, right) => {
    const byPriority = left.priority - right.priority
    if (byPriority !== 0) return byPriority
    const byCreated = timeOf(right.chain.root.createdAt) - timeOf(left.chain.root.createdAt)
    if (byCreated !== 0) return byCreated
    const leftId = textOf(left.chain.root.id) || textOf(left.chain.rootId)
    const rightId = textOf(right.chain.root.id) || textOf(right.chain.rootId)
    const byId = compareChainIdsDesc(leftId, rightId)
    if (byId !== 0) return byId
    return left.index - right.index
  })
  return entries.map(entry => entry.chain)
}

/** Group ordered root chains by status bucket, preserving priority and within-group order. */
export function groupTaskChains(chains) {
  if (!Array.isArray(chains)) return []
  const groups = []
  const byKey = new Map()
  for (const chain of orderTaskChains(chains)) {
    const key = taskChainGroupOf(chain)
    if (key === null) continue
    let bucket = byKey.get(key)
    if (!bucket) {
      bucket = { key, chains: [] }
      byKey.set(key, bucket)
      groups.push(bucket)
    }
    bucket.chains.push(chain)
  }
  return groups
}
