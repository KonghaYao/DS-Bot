// The Lightflow tab of the Thread map: the local daemon's workflow list above, the
// selected workflow's DAG below, beside the conversation. Everything it shows comes from
// the plugin's same-origin read-only routes (`/lightflow/summary`, `/lightflow/graph`);
// the panel never contacts the daemon's own port.
import { createElement as h, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CheckIcon, PencilIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, RefreshIcon, ThreadMapIcon } from './icons.js'
import { Collapse, PopoverMenu, useAnchoredMenu } from './ui/popover.js'
import { ESCAPE_PRIORITY, useEscape } from './overlay-hooks.js'
import { t } from './i18n.js'
import { call } from './api.js'
import { LIGHTFLOW_RELEASE, lightflowAsset } from '../shared/lightflow-release.js'

// Both routes cache their CLI probe for 2 s on the host, so a 5 s panel poll is free.
export const LIGHTFLOW_POLL_MS = 5000
const SUMMARY_ROUTE = '/lightflow/summary'
const GRAPH_ROUTE = '/lightflow/graph'

// The DAG is a vertical flow like the conversation's thread map: rank groups stacked
// as rows, and one rail on the left where dependencies run in lanes. Row heights come
// from measurement, so only a long chain scrolls and nothing is clipped.
export const FLOW_ROW_FALLBACK = 56
export const FLOW_LANE_GAP = 14
export const FLOW_POINT_INSET = 14
export const FLOW_LANE_PAD = 6
export const FLOW_MAX_LANES = 4
const RECENT_RUNS = 6

const RUN_STATUS_KEY = {
  running: 'Running',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
  waiting: 'Waiting',
  pending: 'Pending',
  skipped: 'Skipped',
}

const STATUS_TONE = {
  running: 'live',
  waiting: 'warn',
  pending: 'idle',
  succeeded: 'ok',
  failed: 'bad',
  skipped: 'muted',
  cancelled: 'muted',
}

const textOf = value => (typeof value === 'string' ? value : '')
const oneLine = value => textOf(value).replace(/\s+/g, ' ').trim()
const listOf = value => (Array.isArray(value) ? value : [])
const countOf = value => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0
}

const PROGRESS_KEYS = ['pending', 'waiting', 'succeeded', 'failed', 'skipped', 'cancelled']

/** A run's node counts as the daemon reports them; null when there is no progress to show. */
export function progressOf(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const counts = {}
  let sum = 0
  for (const key of PROGRESS_KEYS) {
    counts[key] = countOf(value[key])
    sum += counts[key]
  }
  const total = countOf(value.total) || sum
  if (total === 0) return null
  return { total, ...counts }
}

/** The status word in the interface language; unknown statuses stay as the daemon said them. */
export function statusLabel(status) {
  if (typeof status !== 'string' || status === '') return ''
  return Object.hasOwn(RUN_STATUS_KEY, status) ? t(RUN_STATUS_KEY[status]) : status
}

/** The status tone a dot or a node border reads from. */
export const toneOfStatus = status => (typeof status === 'string' && Object.hasOwn(STATUS_TONE, status) ? STATUS_TONE[status] : 'idle')

/** All runs a workflow ever had, from its run counters. */
export const runTotalOf = counts => countOf(counts?.running) + countOf(counts?.succeeded) + countOf(counts?.failed) + countOf(counts?.cancelled)

/** The workflow rows the panel lists, in the daemon's own order. */
export function workflowListOf(summary) {
  return listOf(summary?.workflows)
    .map(workflow => ({
      name: textOf(workflow?.name),
      description: oneLine(workflow?.description),
      latest_version: Number.isFinite(Number(workflow?.latest_version)) ? Number(workflow.latest_version) : null,
      node_count: countOf(workflow?.node_count),
      run_counts: workflow?.run_counts ?? null,
    }))
    .filter(workflow => workflow.name !== '')
}

/**
 * The workflow the panel follows before the user picks one: the first with a run in
 * flight, so a run started from the chat shows up without touching the pickers.
 */
export function activeWorkflowNameOf(workflows) {
  const active = (Array.isArray(workflows) ? workflows : []).find(workflow => countOf(workflow?.run_counts?.running) > 0)
  return active !== undefined && textOf(active?.name) !== '' ? textOf(active.name) : null
}

/**
 * The prompt shared by Run and Add to draft: the picked workflow by name, the
 * version and node count the daemon reported, then how to drive the run.
 */
export function runPromptOf(workflow) {
  const name = textOf(workflow?.name)
  if (name === '') return ''
  const version = Number(workflow?.latest_version)
  const hasVersion = Number.isInteger(version) && version > 0
  const nodes = countOf(workflow?.node_count)
  let details = ''
  if (hasVersion && nodes > 0) details = t('v{version}, {count} nodes', { version, count: nodes })
  else if (hasVersion) details = `v${version}`
  else if (nodes > 0) details = t('{count} nodes', { count: nodes })
  const meta = details === '' ? '' : t(' ({meta})', { meta: details })
  return t('Run the Lightflow workflow "{name}"{meta}. Start it with lightflow_run_start, passing a short readable description of this run as the description argument; poll lightflow_task_list, complete every waiting task, and report the run result.', { name, meta })
}

const createdOf = value => {
  const ms = Date.parse(textOf(value))
  return Number.isNaN(ms) ? null : ms
}

/** Newest first; undated rows keep their place after the dated ones. */
function newestFirst(rows) {
  return [...rows].sort((left, right) => {
    if (left.created === null && right.created === null) return 0
    if (left.created === null) return 1
    if (right.created === null) return -1
    return right.created - left.created
  })
}

/** The runs of one workflow, newest first, as the DAG head and the run rows list them. */
export function runListOf(summary, workflowName, limit = RECENT_RUNS) {
  if (typeof workflowName !== 'string' || workflowName === '') return []
  const runs = listOf(summary?.runs)
    .filter(run => textOf(run?.workflow) === workflowName)
    .map(run => ({
      id: textOf(run?.id),
      workflow_version: Number.isFinite(Number(run?.workflow_version)) && Number(run.workflow_version) > 0 ? Number(run.workflow_version) : null,
      description: oneLine(run?.description),
      status: textOf(run?.status),
      created_at: textOf(run?.created_at),
      ended_at: textOf(run?.ended_at),
      created: createdOf(run?.created_at),
      progress: progressOf(run?.progress),
    }))
    .filter(run => run.id !== '')
  return newestFirst(runs).slice(0, limit)
}

/** Node statuses counted from a merged DAG, for a run whose daemon reported no progress. */
export function progressOfNodes(nodes) {
  const counts = { pending: 0, waiting: 0, succeeded: 0, failed: 0, skipped: 0, cancelled: 0 }
  for (const node of listOf(nodes)) {
    const status = textOf(node?.status)
    if (Object.hasOwn(counts, status)) counts[status] += 1
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0)
  return total === 0 ? null : { total, ...counts }
}

/** Nearby runs can share the timestamp prefix. Expand just the colliding ids. */
export function shortIdOf(id, runs = []) {
  const value = textOf(id)
  let length = 8
  while (length < value.length && runs.some(row => row.id !== value && textOf(row.id).startsWith(value.slice(0, length)))) {
    length += value[length] === '-' ? 5 : 4
  }
  return value.slice(0, length)
}

/** The readable name of a run: its own description, else its workflow's for runs older than the field, else the short id. */
export function runLabelOf(run, fallback = '', runs) {
  const description = oneLine(run?.description)
  if (description !== '') return description
  const inherited = oneLine(fallback)
  return inherited !== '' ? inherited : shortIdOf(run?.id, runs)
}

/** The local clock time of a timestamp; the date is added for another day. */
export function clockOf(value) {
  const ms = createdOf(value)
  if (ms === null) return ''
  const date = new Date(ms)
  const now = new Date()
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const clock = `${hh}:${mm}`
  if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()) return clock
  return `${date.getMonth() + 1}/${date.getDate()} ${clock}`
}

const nodeNeeds = value => listOf(value).filter(need => typeof need === 'string' && need !== '')

const definitionNodeOf = node => ({
  id: textOf(node?.id),
  type: textOf(node?.type),
  title: textOf(node?.title),
  needs: nodeNeeds(node?.needs),
  iterations: Number.isInteger(node?.iterations) && node.iterations > 0 ? node.iterations : null,
  mode: textOf(node?.mode),
  join: textOf(node?.join),
  on_failure: textOf(node?.on_failure),
  instructions: textOf(node?.instructions),
})

// Every field `run show` carries, kept under the CLI's own names for the node detail.
const runNodeOf = node => ({
  id: textOf(node?.node_id),
  type: textOf(node?.type),
  title: textOf(node?.title),
  needs: nodeNeeds(node?.needs),
  status: textOf(node?.status),
  task_id: textOf(node?.task_id),
  join: textOf(node?.join),
  on_failure: textOf(node?.on_failure),
  instructions: textOf(node?.instructions),
  output_fields: node?.output_fields ?? null,
  decision: node?.decision ?? null,
  summary: node?.summary ?? null,
  content: typeof node?.content === 'string' ? node.content : null,
  output: node?.output ?? null,
  actor: textOf(node?.actor),
  error: textOf(node?.error),
  waiting_since: textOf(node?.waiting_since),
  not_before: textOf(node?.not_before),
  completed_at: textOf(node?.completed_at),
})

const EMPTY_RUN_NODE = {
  status: '', task_id: '', actor: '', error: '', waiting_since: '', not_before: '', completed_at: '',
  decision: null, summary: null, content: null, output: null, output_fields: null,
}

/**
 * The definition's topology with the selected run's node statuses merged in.
 * A run may name nodes the stored definition does not have any more; those win.
 * Definitions without a run still carry their own instructions and flags.
 */
export function dagModelOf(graph) {
  const definition = listOf(graph?.definition?.nodes).map(definitionNodeOf)
  const runNodes = listOf(graph?.run?.nodes).map(runNodeOf)
  const runtime = new Map()
  for (const node of runNodes) if (node.id !== '') runtime.set(node.id, node)
  const base = definition.length > 0 ? definition : runNodes
  const nodes = base
    .filter(node => node.id !== '')
    .map((node) => {
      const nodeRun = runtime.get(node.id) ?? null
      return {
        ...node,
        ...(nodeRun === null ? EMPTY_RUN_NODE : nodeRun),
        id: node.id,
        type: node.type !== '' ? node.type : textOf(nodeRun?.type),
        title: node.title !== '' ? node.title : textOf(nodeRun?.title) || node.id,
        needs: node.needs.length > 0 ? node.needs : (nodeRun?.needs ?? []),
        join: node.join !== '' ? node.join : textOf(nodeRun?.join),
        on_failure: node.on_failure !== '' ? node.on_failure : textOf(nodeRun?.on_failure),
        instructions: node.instructions !== '' ? node.instructions : textOf(nodeRun?.instructions),
      }
    })
  return {
    workflow: graph?.workflow ?? null,
    run: graph?.run ?? null,
    policy: graph?.definition?.policy ?? null,
    nodes,
    layout: layoutDag(nodes),
  }
}

/** A span of two timestamps as a short, unit-suffixed duration; empty when unusable. */
export function durationBetween(from, to) {
  const start = Date.parse(textOf(from))
  const end = Date.parse(textOf(to))
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return ''
  const elapsed = end - start
  if (elapsed < 1000) return `${Math.round(elapsed)}ms`
  const seconds = Math.round(elapsed / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const restSeconds = seconds % 60
  if (minutes < 60) return restSeconds === 0 ? `${minutes}m` : `${minutes}m ${restSeconds}s`
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  return restMinutes === 0 ? `${hours}h` : `${hours}h ${restMinutes}m`
}

/** Everything the node detail shows, with dependencies resolved to their titles. */
export function nodeDetailOf(node, nodes) {
  const byId = new Map(listOf(nodes).map(item => [item.id, item]))
  const status = textOf(node?.status)
  return {
    id: textOf(node?.id),
    title: textOf(node?.title) || textOf(node?.id),
    type: textOf(node?.type),
    mode: textOf(node?.mode),
    iterations: Number.isInteger(node?.iterations) && node.iterations > 0 ? node.iterations : null,
    status,
    statusLabel: statusLabel(status),
    tone: toneOfStatus(status),
    needs: nodeNeeds(node?.needs).map(id => ({ id, title: textOf(byId.get(id)?.title) || id })),
    join: textOf(node?.join),
    onFailure: textOf(node?.on_failure),
    actor: textOf(node?.actor),
    taskId: textOf(node?.task_id),
    waitingSince: textOf(node?.waiting_since),
    notBefore: textOf(node?.not_before),
    completedAt: textOf(node?.completed_at),
    duration: durationBetween(node?.waiting_since, node?.completed_at),
    decision: node?.decision ?? null,
    summary: textOf(node?.summary),
    content: textOf(node?.content),
    output: node?.output ?? null,
    outputFields: node?.output_fields ?? null,
    error: textOf(node?.error),
    instructions: textOf(node?.instructions),
  }
}

/**
 * Longest-path ranks: a node sits one level below its deepest dependency, and
 * siblings share a level. Cycle-safe (a need that loops back is treated as rank 0).
 * Returns the rows in rank order plus the levels, so the flow can group them.
 *
 * @returns {{nodes: object[], ranks: {rank: number, nodes: object[]}[]}}
 */
export function layoutDag(nodes) {
  const list = Array.isArray(nodes) ? nodes.filter(node => node && typeof node.id === 'string' && node.id !== '') : []
  const byId = new Map()
  for (const node of list) if (!byId.has(node.id)) byId.set(node.id, node)
  const rankMemo = new Map()
  const visiting = new Set()
  const rankOf = (id) => {
    const known = rankMemo.get(id)
    if (known !== undefined) return known
    if (visiting.has(id)) return 0
    visiting.add(id)
    let rank = 0
    for (const need of listOf(byId.get(id)?.needs)) {
      if (!byId.has(need)) continue
      rank = Math.max(rank, rankOf(need) + 1)
    }
    visiting.delete(id)
    rankMemo.set(id, rank)
    return rank
  }
  const byRank = new Map()
  for (const node of byId.values()) {
    const rank = rankOf(node.id)
    if (!byRank.has(rank)) byRank.set(rank, [])
    byRank.get(rank).push({ ...node, rank })
  }
  const ranks = [...byRank.keys()]
    .sort((left, right) => left - right)
    .map(rank => ({ rank, nodes: byRank.get(rank) }))
  return { nodes: ranks.flatMap(group => group.nodes), ranks }
}

const edgeToneOf = status => (status === 'running' ? 'live' : status === 'failed' ? 'bad' : '')
const pointToneOf = status => (status === 'running' ? 'live' : status === 'failed' ? 'bad' : '')

/**
 * Route the rail beside the measured rows: a dependency leaves the parent row's dot,
 * runs down a lane and comes back into the child row's dot with rounded corners. An
 * edge between adjacent rows is a straight segment on the spine.
 *
 * @param {object[]} nodes rows in rank order
 * @param {Record<string, number>|null} centers measured row centers, by node id
 * @returns {{railWidth: number, height: number, edges: object[], points: object[]}}
 */
export function buildFlowGraph(nodes, centers = null, options = {}) {
  const list = Array.isArray(nodes) ? nodes : []
  const laneGap = options.laneGap ?? FLOW_LANE_GAP
  const pointInset = options.pointInset ?? FLOW_POINT_INSET
  const lanePad = options.lanePad ?? FLOW_LANE_PAD
  const maxLanes = Math.max(1, options.maxLanes ?? FLOW_MAX_LANES)
  const fallback = options.rowHeight ?? FLOW_ROW_FALLBACK
  const index = new Map()
  for (let row = 0; row < list.length; row += 1) if (!index.has(list[row].id)) index.set(list[row].id, row)
  const centerOf = (node, row) => {
    const measured = centers !== null && typeof centers === 'object' && Object.hasOwn(centers, node.id) ? centers[node.id] : undefined
    return Number.isFinite(measured) ? measured : row * fallback + fallback / 2
  }
  const rows = list.map((node, row) => ({ node, row, y: centerOf(node, row) }))

  const candidates = []
  for (const row of rows) {
    for (const need of listOf(row.node.needs)) {
      const from = index.get(need)
      if (from === undefined || from >= row.row) continue
      candidates.push({
        from,
        to: row.row,
        fromId: list[from].id,
        toId: row.node.id,
        id: `${list[from].id}\u0000${row.node.id}`,
        tone: edgeToneOf(row.node.status),
      })
    }
  }
  candidates.sort((left, right) => left.from - right.from || left.to - right.to)

  // Interval packing: one lane per dependency spanning the same rows. Past the cap the
  // lane that frees up first is reused instead of growing the rail without end.
  const laneEnd = []
  const assignments = []
  let topLane = -1
  for (const edge of candidates) {
    const adjacent = edge.to === edge.from + 1
    let lane = 0
    if (!adjacent) {
      lane = -1
      for (let candidateLane = 0; candidateLane < maxLanes; candidateLane += 1) {
        if ((laneEnd[candidateLane] ?? -1) < edge.from) { lane = candidateLane; break }
      }
      if (lane < 0) {
        lane = 0
        for (let candidateLane = 1; candidateLane < maxLanes; candidateLane += 1) {
          if ((laneEnd[candidateLane] ?? -1) < (laneEnd[lane] ?? -1)) lane = candidateLane
        }
      }
      laneEnd[lane] = Math.max(laneEnd[lane] ?? -1, edge.to)
      if (lane > topLane) topLane = lane
    }
    assignments.push({ ...edge, adjacent, lane })
  }

  const laneCount = Math.max(1, topLane + 1)
  const railWidth = pointInset + laneCount * laneGap + lanePad
  const pointX = railWidth - pointInset
  const laneX = lane => pointX - (lane + 1) * laneGap
  const edges = assignments.map((edge) => {
    const y1 = rows[edge.from].y
    const y2 = rows[edge.to].y
    if (edge.adjacent) return { id: edge.id, from: edge.fromId, to: edge.toId, lane: 0, tone: edge.tone, d: `M ${pointX} ${y1} L ${pointX} ${y2}` }
    const x = laneX(edge.lane)
    const radius = Math.max(0, Math.min(6, (y2 - y1) / 2 - 0.5, laneGap - 2))
    const d = radius > 0
      ? `M ${pointX} ${y1} L ${x + radius} ${y1} Q ${x} ${y1} ${x} ${y1 + radius} L ${x} ${y2 - radius} Q ${x} ${y2} ${x + radius} ${y2} L ${pointX} ${y2}`
      : `M ${pointX} ${y1} L ${x} ${y1} L ${x} ${y2} L ${pointX} ${y2}`
    return { id: edge.id, from: edge.fromId, to: edge.toId, lane: edge.lane, tone: edge.tone, d }
  })
  const points = rows.map(row => ({ id: row.node.id, x: pointX, y: row.y, tone: pointToneOf(row.node.status) }))
  const lastY = rows.length > 0 ? rows[rows.length - 1].y : 0
  return { railWidth, height: Math.round(lastY + fallback / 2), edges, points }
}

async function readJson(url, signal) {
  if (typeof fetch !== 'function') throw new Error('fetch is unavailable')
  const response = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' }, signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

// The summary and graph have separate caches. Recheck a stale graph on the next
// snapshot even when the summary itself has not changed since the previous poll.
function needsGraphRefresh(summary, selection, graph) {
  if (!graph || graph.run?.status === 'running') return true
  if (selection.run !== null) return false
  const workflow = listOf(summary?.workflows).find(row => row?.name === selection.workflow)
  if (!workflow) return false
  if (workflow.latest_version != null && workflow.latest_version !== graph.workflow.latest_version) return true
  if (countOf(workflow.run_counts?.running) > 0) return true
  const runs = runListOf(summary, selection.workflow)
  const latest = runs.find(run => run.status === 'running') ?? runs[0] ?? workflow.last_run
  if (!latest?.id) return !graph.run && runTotalOf(workflow.run_counts) > 0
  return latest.id !== graph.run?.id || (latest.status && latest.status !== graph.run?.status)
}

const graphUrlOf = selection => {
  const params = new URLSearchParams({ workflow: selection.workflow })
  if (typeof selection.run === 'string' && selection.run !== '') params.set('run', selection.run)
  return `${GRAPH_ROUTE}?${params.toString()}`
}

const messageOf = error => (typeof error?.message === 'string' && error.message !== '' ? error.message : String(error ?? ''))

export function WorkflowOption({ workflow, selected, onPick }) {
  const total = runTotalOf(workflow.run_counts)
  const description = oneLine(workflow.description)
  return h('button', {
    type: 'button',
    role: 'menuitemradio',
    'aria-checked': selected,
    className: 'bt-lf-opt',
    'data-selected': selected || undefined,
    title: workflow.name,
    onClick: () => onPick(workflow.name),
  },
    h('span', { className: 'bt-lf-opt-line' },
      h('span', { className: 'bt-lf-opt-name' }, workflow.name),
      workflow.latest_version === null ? null : h('span', { className: 'bt-lf-pick-ver' }, `v${workflow.latest_version}`),
      selected ? h('span', { className: 'bt-lf-opt-check', 'aria-hidden': true }, h(CheckIcon)) : null),
    description === ''
      ? null
      : h('span', { className: 'bt-lf-opt-meta bt-lf-opt-desc', title: description }, description),
    h('span', { className: 'bt-lf-opt-meta' },
      t('{count} nodes', { count: workflow.node_count }),
      h('span', { 'aria-hidden': true }, ' · '),
      t('{count} runs', { count: total })))
}

// The workflow row: one line showing the picked workflow, its version and counts; the
// whole list opens in the shared anchored menu rather than staying in the panel.
export function WorkflowPicker({ workflows, current, onPick }) {
  const menu = useAnchoredMenu(280, 'left')
  const pick = (name) => {
    menu.close()
    menu.button.current?.focus?.({ preventScroll: true })
    if (current === null || name !== current.name) onPick(name)
  }
  const version = current === null ? null : current.latest_version
  return h('div', { className: 'bt-lf-pickrow' },
    h('button', {
      ref: menu.button,
      type: 'button',
      className: 'bt-lf-pick',
      'aria-haspopup': 'menu',
      'aria-expanded': menu.isOpen,
      'aria-label': `${t('Workflow')}: ${current === null ? '' : current.name}`,
      title: current === null ? undefined : current.name,
      disabled: workflows.length === 0,
      onClick: () => { if (menu.isOpen) menu.close(); else menu.open() },
    },
      h('span', { className: 'bt-lf-pick-name' }, current === null ? '—' : current.name),
      version === null ? null : h('span', { className: 'bt-lf-pick-ver' }, `v${version}`),
      current === null
        ? null
        : h('span', { className: 'bt-lf-pick-meta' },
            t('{count} nodes', { count: current.node_count }),
            h('span', { 'aria-hidden': true }, ' · '),
            t('{count} runs', { count: runTotalOf(current.run_counts) })),
      h('span', { className: 'bt-lf-pick-caret', 'aria-hidden': true }, h(ChevronDownIcon))),
    menu.shownPlace === null
      ? null
      : h(PopoverMenu, { menuRef: menu.menu, place: menu.shownPlace, leaving: menu.leaving, label: t('Workflow') },
          workflows.map(workflow => h(WorkflowOption, {
            key: workflow.name,
            workflow,
            selected: current !== null && workflow.name === current.name,
            onPick: pick,
          }))))
}

export function RunOption({ run, runs, workflow, selected, onPick }) {
  const description = oneLine(run?.description)
  const inherited = oneLine(workflow?.description)
  const label = runLabelOf(run, inherited, runs)
  const named = description !== '' || inherited !== ''
  return h('button', {
    type: 'button',
    role: 'menuitemradio',
    'aria-checked': selected,
    className: 'bt-lf-opt bt-lf-opt-run',
    title: named ? `${label} (${run.id})` : run.id,
    onClick: () => onPick(run.id),
  },
    h('span', { className: 'bt-lf-opt-line' },
      h('span', { className: 'bt-lf-dot', 'data-tone': toneOfStatus(run.status) }),
      h('span', { className: named ? 'bt-lf-opt-name' : 'bt-lf-opt-name bt-lf-mono' }, label),
      h('span', { className: 'bt-lf-run-status' }, statusLabel(run.status)),
      h('span', { className: 'bt-lf-run-time' }, clockOf(run.created_at)),
      selected ? h('span', { className: 'bt-lf-opt-check', 'aria-hidden': true }, h(CheckIcon)) : null),
    named
      ? h('span', { className: 'bt-lf-opt-meta bt-lf-mono' }, shortIdOf(run.id, runs))
      : null)
}

// The run row: the run the graph is showing, newest six of the current workflow in the
// menu. It cannot be opened while the workflow has no run yet.
export function RunPicker({ runs, run, workflow, onPick }) {
  const menu = useAnchoredMenu(280, 'left')
  const status = run === null ? '' : textOf(run.status)
  const description = run === null ? '' : oneLine(run.description)
  const inherited = oneLine(workflow?.description)
  const named = run !== null && (description !== '' || inherited !== '')
  const label = run === null ? '' : runLabelOf(run, inherited, runs)
  const hash = run === null ? '' : shortIdOf(run.id, runs)
  const pick = (id) => {
    menu.close()
    menu.button.current?.focus?.({ preventScroll: true })
    if (run === null || id !== run.id) onPick(id)
  }
  return h('div', { className: 'bt-lf-pickrow' },
    h('button', {
      ref: menu.button,
      type: 'button',
      className: 'bt-lf-pick',
      'aria-haspopup': 'menu',
      'aria-expanded': menu.isOpen,
      'aria-label': `${t('Run')}: ${run === null ? '' : named ? `${label} (${hash})` : hash}`,
      title: run === null ? undefined : named ? `${label} (${run.id})` : run.id,
      disabled: run === null || runs.length === 0,
      onClick: () => { if (menu.isOpen) menu.close(); else menu.open() },
    },
      run === null
        ? h('span', { className: 'bt-lf-pick-name' }, '—')
        : [
            h('span', { key: 'dot', className: 'bt-lf-dot', 'data-tone': toneOfStatus(status) }),
            h('span', { key: 'label', className: named ? 'bt-lf-pick-name' : 'bt-lf-pick-name bt-lf-mono' }, label),
            h('span', { key: 'status', className: 'bt-lf-run-status' }, statusLabel(status)),
            h('span', { key: 'time', className: 'bt-lf-run-time' }, clockOf(run.created_at)),
          ],
      h('span', { className: 'bt-lf-pick-caret', 'aria-hidden': true }, h(ChevronDownIcon))),
    menu.shownPlace === null
      ? null
      : h(PopoverMenu, { menuRef: menu.menu, place: menu.shownPlace, leaving: menu.leaving, label: t('Run') },
          runs.map(item => h(RunOption, {
            key: item.id,
            run: item,
            runs,
            workflow,
            selected: run !== null && item.id === run.id,
            onPick: pick,
          }))))
}

const BRIEF_PROGRESS_KEYS = ['succeeded', 'failed', 'waiting', 'pending', 'skipped', 'cancelled']

/**
 * The picked run's times and node progress above the DAG. The readable name (its
 * description, or its workflow's for runs older than that field) sits on the run row; this
 * strip keeps only what that row cannot say: when the run happened and how far it got.
 */
export function LightflowBrief({ run = null, progress = null }) {
  const runId = textOf(run?.id)
  if (runId === '') return null
  const created = clockOf(run.created_at)
  const ended = clockOf(run.ended_at)
  const duration = durationBetween(run.created_at, run.ended_at)
  const counts = progressOf(progress) ?? progressOf(run.progress)
  const times = []
  if (created !== '') times.push(h('span', { key: 'created', className: 'bt-lf-brief-time' }, `${t('Created')} ${created}`))
  if (ended !== '') times.push(h('span', { key: 'ended', className: 'bt-lf-brief-time' }, `${t('Ended')} ${ended}`))
  if (duration !== '') times.push(h('span', { key: 'duration', className: 'bt-lf-brief-time' }, t('Ran for {duration}', { duration })))
  let progressEl = null
  if (counts !== null) {
    const done = counts.succeeded + counts.failed + counts.skipped + counts.cancelled
    const shown = BRIEF_PROGRESS_KEYS.filter(key => counts[key] > 0)
    progressEl = h('div', { className: 'bt-lf-progress' },
      h('div', { className: 'bt-lf-progress-track', 'aria-hidden': true },
        shown.map(key => h('span', {
          key,
          className: 'bt-lf-seg',
          'data-status': key,
          style: { flexGrow: counts[key] },
        }))),
      h('div', { className: 'bt-lf-progress-counts' },
        h('span', { className: 'bt-lf-progress-total', title: t('Progress') }, `${done}/${counts.total}`),
        shown.map(key => h('span', { key, className: 'bt-lf-progress-chip' },
          h('span', { className: 'bt-lf-dot', 'data-tone': toneOfStatus(key) }),
          `${counts[key]} ${statusLabel(key)}`))))
  }
  if (times.length === 0 && progressEl === null) return null
  return h('div', { className: 'bt-lf-brief' },
    times.length === 0 ? null : h('div', { className: 'bt-lf-brief-times' }, times),
    progressEl)
}

const jsonTextOf = (value) => {
  try {
    const text = JSON.stringify(value, null, 2)
    return typeof text === 'string' ? text : String(value ?? '')
  } catch {
    return String(value ?? '')
  }
}

function DetailField({ label, children, mono = false, title }) {
  return h('div', { className: 'bt-lf-field' },
    h('span', { className: 'bt-lf-field-key' }, label),
    h('span', { className: mono ? 'bt-lf-field-value bt-lf-mono' : 'bt-lf-field-value', title }, children))
}

function DetailBlock({ label, text, muted = false, danger = false }) {
  return h('div', { className: 'bt-lf-block', 'data-tone': danger ? 'danger' : undefined },
    h('span', { className: 'bt-lf-block-key' }, label),
    h('pre', { className: ['bt-lf-pre', muted ? 'bt-lf-pre-muted' : ''].filter(Boolean).join(' ') }, text))
}

/**
 * One node in the panel's lower half: a small read-only inspector over the run node's
 * own fields. Escape or the back button returns to the flow.
 */
export function NodeDetail({ node, nodes, onBack, defaultInstructionsOpen = false }) {
  const [instructionsOpen, setInstructionsOpen] = useState(defaultInstructionsOpen)
  const back = useRef(null)
  useEscape(onBack, true, { priority: ESCAPE_PRIORITY.PANEL })
  useEffect(() => { back.current?.focus?.({ preventScroll: true }) }, [])
  const detail = useMemo(() => nodeDetailOf(node, nodes), [node, nodes])
  const needsText = detail.needs.length === 0 ? '—' : detail.needs.map(item => item.title).join(', ')
  const needsIds = detail.needs.length === 0 ? undefined : detail.needs.map(item => item.id).join(', ')
  const completedText = detail.completedAt === ''
    ? ''
    : `${clockOf(detail.completedAt)}${detail.duration === '' ? '' : ` · ${detail.duration}`}`
  const blocks = []
  if (detail.decision !== null && detail.decision !== '') {
    blocks.push(h(DetailBlock, {
      key: 'decision',
      label: 'decision',
      text: typeof detail.decision === 'string' ? detail.decision : jsonTextOf(detail.decision),
    }))
  }
  if (detail.summary !== '') blocks.push(h(DetailBlock, { key: 'summary', label: 'summary', text: detail.summary }))
  if (detail.content !== '') blocks.push(h(DetailBlock, { key: 'content', label: 'content', text: detail.content }))
  if (detail.output !== null) blocks.push(h(DetailBlock, { key: 'output', label: 'output', text: jsonTextOf(detail.output) }))
  if (detail.outputFields !== null) blocks.push(h(DetailBlock, { key: 'output_fields', label: 'output_fields', text: jsonTextOf(detail.outputFields) }))
  if (detail.error !== '') blocks.push(h(DetailBlock, { key: 'error', label: 'error', text: detail.error, danger: true }))
  if (detail.instructions !== '') {
    blocks.push(h('div', { key: 'instructions', className: 'bt-lf-block' },
      h('button', {
        type: 'button',
        className: 'bt-lf-block-head',
        'aria-expanded': instructionsOpen,
        onClick: () => setInstructionsOpen(value => !value),
      },
        h('span', { className: 'bt-lf-block-key' }, 'instructions'),
        h('span', { className: 'bt-lf-block-caret', 'aria-hidden': true }, h(instructionsOpen ? ChevronDownIcon : ChevronRightIcon))),
      h(Collapse, { open: instructionsOpen },
        h('pre', { className: 'bt-lf-pre bt-lf-pre-muted' }, detail.instructions))))
  }
  return h('div', { className: 'bt-lf-detail' },
    h('div', { className: 'bt-lf-detail-head' },
      h('button', {
        ref: back,
        type: 'button',
        className: 'bt-icon-btn bt-lf-back',
        'aria-label': t('Back'),
        title: t('Back'),
        onClick: onBack,
      }, h(ChevronLeftIcon)),
      h('span', { className: 'bt-lf-detail-title', title: detail.id }, detail.title),
      detail.status === ''
        ? null
        : h('span', { className: 'bt-lf-detail-state' },
            h('span', { className: 'bt-lf-dot', 'data-tone': detail.tone }),
            detail.statusLabel)),
    h('div', { className: 'bt-lf-detail-scroll' },
      h('div', { className: 'bt-lf-detail-top' },
        h('span', { className: 'bt-lf-type' }, detail.type === '' ? '—' : detail.type),
        detail.mode === '' ? null : h('span', { className: 'bt-lf-type' }, detail.mode),
        detail.iterations === null ? null : h('span', { className: 'bt-lf-tag' }, `×${detail.iterations}`)),
      h('div', { className: 'bt-lf-fields' },
        h(DetailField, { key: 'id', label: 'id', mono: true }, detail.id),
        h(DetailField, { key: 'needs', label: 'needs', title: needsIds }, needsText),
        detail.join === '' ? null : h(DetailField, { key: 'join', label: 'join' }, detail.join),
        detail.onFailure === '' ? null : h(DetailField, { key: 'on_failure', label: 'on_failure' }, detail.onFailure),
        detail.actor === '' ? null : h(DetailField, { key: 'actor', label: 'actor' }, detail.actor),
        detail.taskId === '' ? null : h(DetailField, { key: 'task_id', label: 'task_id', mono: true, title: detail.taskId }, shortIdOf(detail.taskId)),
        detail.waitingSince === '' ? null : h(DetailField, { key: 'waiting_since', label: 'waiting_since' }, clockOf(detail.waitingSince)),
        detail.notBefore === '' ? null : h(DetailField, { key: 'not_before', label: 'not_before' }, clockOf(detail.notBefore)),
        completedText === '' ? null : h(DetailField, { key: 'completed_at', label: 'completed_at' }, completedText)),
      blocks.length === 0 ? null : h('div', { className: 'bt-lf-detail-body' }, blocks)))
}

const sameCenters = (left, right) => {
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return rightKeys.every(key => left[key] === right[key])
}

function NodeRow({ node, register, onOpen }) {
  const tone = toneOfStatus(node.status)
  const tags = node.type !== '' || node.iterations !== null
  return h('button', {
    ref: el => register(node.id, el),
    type: 'button',
    className: 'bt-lf-row',
    'data-tone': tone === 'live' || tone === 'bad' ? tone : undefined,
    'data-current': node.status === 'running' || node.status === 'waiting' ? '' : undefined,
    title: node.needs.length > 0 ? `${node.title} ← ${node.needs.join(', ')}` : node.title,
    onClick: () => onOpen(node.id),
  },
    h('span', { className: 'bt-lf-row-head' },
      h('span', { className: 'bt-lf-row-title' }, node.title),
      node.status === ''
        ? null
        : h('span', { className: 'bt-lf-row-state', 'data-tone': tone },
            h('span', { className: 'bt-lf-dot', 'data-tone': tone }),
            statusLabel(node.status))),
    tags
      ? h('span', { className: 'bt-lf-row-tags' },
          node.type === '' ? null : h('span', { className: 'bt-lf-type' }, node.type),
          node.iterations === null ? null : h('span', { className: 'bt-lf-tag' }, `×${node.iterations}`))
      : null)
}

// The DAG as a vertical flow: rank groups of cards with one measured rail beside them,
// like the conversation's thread map, instead of a separately positioned canvas.
function Dag({ model, onOpen }) {
  const ordered = model.layout.nodes
  const rowsKey = ordered.map(node => node.id).join('\u0000')
  const flow = useRef(null)
  const anchors = useRef(new Map())
  const [centers, setCenters] = useState({})
  const [height, setHeight] = useState(0)
  const register = useCallback((id, el) => {
    if (el) anchors.current.set(id, el)
    else anchors.current.delete(id)
  }, [])
  const measure = useCallback(() => {
    const box = flow.current
    if (!box || typeof box.getBoundingClientRect !== 'function') return
    const boxRect = box.getBoundingClientRect()
    const next = {}
    for (const [id, el] of anchors.current) {
      if (typeof el.getBoundingClientRect !== 'function') continue
      const rect = el.getBoundingClientRect()
      next[id] = Math.round((rect.top + rect.height / 2 - boxRect.top) * 2) / 2
    }
    setCenters(previous => (sameCenters(previous, next) ? previous : next))
    setHeight(Math.round(boxRect.height))
  }, [])
  useLayoutEffect(() => {
    measure()
    const box = flow.current
    if (!box || typeof ResizeObserver !== 'function') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    for (const el of anchors.current.values()) observer.observe(el)
    return () => observer.disconnect()
  }, [measure, rowsKey])
  const rail = useMemo(() => buildFlowGraph(ordered, centers), [ordered, centers])
  const railHeight = Math.max(rail.height, height)
  return h('div', { className: 'bt-lf-scroll' },
    h('div', { ref: flow, className: 'bt-lf-flow', style: { '--bt-lf-rail-w': `${rail.railWidth}px` } },
      h('svg', {
        className: 'bt-lf-rail',
        width: rail.railWidth,
        height: railHeight,
        viewBox: `0 0 ${rail.railWidth} ${railHeight}`,
        'aria-hidden': true,
      },
      rail.edges.map(edge => h('path', { key: `e:${edge.id}`, d: edge.d, className: 'bt-lf-edge', 'data-tone': edge.tone || undefined })),
      rail.points.map(point => (point.tone === 'live'
        ? h('g', { key: `p:${point.id}` },
            h('circle', { cx: point.x, cy: point.y, r: 7, className: 'bt-lf-pt-halo' }),
            h('circle', { cx: point.x, cy: point.y, r: 3, className: 'bt-lf-pt', 'data-tone': point.tone }))
        : h('circle', { key: `p:${point.id}`, cx: point.x, cy: point.y, r: 2.6, className: 'bt-lf-pt', 'data-tone': point.tone || undefined })))),
      h('div', { className: 'bt-lf-rows' },
        model.layout.ranks.map(group => h('div', { key: group.rank, className: 'bt-lf-rank' },
          group.nodes.map(node => h(NodeRow, { key: node.id, node, register, onOpen })))))))
}

// Older hosts reported a missing executable together with the DSH host platform.
function windowsHost(summary) {
  return summary?.reason === 'unsupported-windows' || textOf(summary?.host).startsWith('win32-')
}

// Only include pinned release data in the chat request. Host errors stay in the panel.
function setupPrompt(summary) {
  if (summary.reason === 'stopped') return t('Call lightflow_workflow_list to start Lightflow and check its status. Do not run tasks.')
  const asset = lightflowAsset(summary.host)
  const prompt = t('Check for Lightflow on the DSH host. If missing, install Lightflow 0.5.0 for the current user in ~/.local/bin/lightflow. Verify the archive before installing. Do not overwrite existing files. Check with lightflow_workflow_list and report the result without running workflows.')
  return [prompt, asset?.url ?? LIGHTFLOW_RELEASE, asset ? 'SHA-256: ' + asset.sha : 'SHA256SUMS'].join('\n')
}

function setupView(summary, error, onDraft, refresh, install, requestError, ask, delivery) {
  const missing = summary?.running === false && summary.reason === 'missing'
  const stopped = summary?.running === false && summary.reason === 'stopped'
  const ready = summary?.running === true && !error
  const sending = delivery?.pending === true
  const sent = delivery?.sent === true
  const direct = onDraft && (summary?.canInstall || stopped)
  const job = summary?.setup
  const failure = requestError || job?.error
  const busy = job?.busy && !failure
  const steps = {
    download: t('Download Lightflow'),
    verify: t('Verify SHA-256'),
    install: t('Install Lightflow'),
    start: t('Start Lightflow'),
  }
  const title = failure ? t('Lightflow setup failed') : busy ? stopped ? t('Start Lightflow') : t('Installing…') : missing ? t('Set up Lightflow') : stopped ? t('Start Lightflow')
    : ready ? t('Create your first workflow') : t('Could not load Lightflow')
  const note = failure ? t('Check the log below before retrying.')
    : missing && (busy || direct) ? t('Lightflow 0.5.0 will be installed in ~/.local/bin on the DSH host and started for the current user.')
    : missing ? t('DSH could not find the Lightflow engine. In a cloud workspace, install it inside the workspace.')
    : stopped ? t('The engine is installed. Listing workflows starts it without running any tasks.')
      : ready ? t('Lightflow is ready. Try a two-step workflow that drafts a title and then reviews it.')
        : t('Check the DSH connection and the Lightflow service, then refresh.')
  const draft = ready ? t('Use lightflow_workflow_define to create a two-step example that drafts a title about spring and then reviews it. Do not start the run yet.') : ''
  return h('div', { className: 'bt-sapp bt-lf' },
    h('div', { className: 'bt-lf-setup' },
      h('span', { className: 'bt-lf-symbol', 'aria-hidden': true }, h(ThreadMapIcon)),
      h('strong', { role: 'status' }, title),
      missing && !busy && !failure ? h('div', { className: 'bt-lf-intro' }, t('Plan tasks in steps and track each step as it runs.')) : null,
      h('div', null, note),
      busy ? h('div', { className: 'bt-lf-progress-info', role: 'status' },
        h('span', null, steps[job.step] ?? t('Installing…'), job.percent != null ? ` · ${job.percent}%` : ''),
        h('progress', { max: 100, value: job.percent ?? undefined, 'aria-label': steps[job.step] ?? t('Installing…') })) : null,
      failure ? h('div', { className: 'bt-lf-log', role: 'alert' },
        t('Installation log'),
        h('code', { tabIndex: 0 }, [...(job?.log ?? []).map(step => (step === job.step ? '✗ ' : '✓ ') + steps[step]), failure].join('\n'))) : null,
      busy ? null : h('div', { className: 'bt-lf-actions' },
        direct ? h('button', { type: 'button', className: 'bt-soft', disabled: sending, onClick: install },
          failure ? t('Retry') : stopped ? t('Start Lightflow') : t('One-click install'))
        : draft && onDraft ? h('button', { type: 'button', className: 'bt-soft', onClick: () => onDraft(draft, { keepPanel: false }) },
          t('Try an example')) : null,
        h('button', { type: 'button', className: 'bt-soft', disabled: sending, onClick: refresh }, t('Refresh'))),
      draft && onDraft ? h('div', { className: 'bt-lf-hint' }, t('Review the draft in chat and send it to continue.')) : null,
      !busy && (missing || stopped) && ask ? h('div', { className: 'bt-lf-assist' },
        !sent && missing ? h('div', { className: 'bt-lf-hint bt-lf-install-hint' },
          direct ? h('span', null, t('If one-click installation fails, try Smart install.')) : null,
          t('This sends a request to the current chat asking the agent to fix the issue and complete the installation.')) : null,
        sent ? h('div', { role: 'status' }, t('Request sent to the current chat. Check there for the result.'))
          : h('button', { type: 'button', className: 'bt-soft', onClick: ask, disabled: sending },
            sending ? t('Sending…') : missing ? t('Smart install') : t('Ask Bot to start')),
        !sent && stopped ? h('div', { className: 'bt-lf-hint' }, t('Sends a setup request directly to the current chat.')) : null,
        delivery?.error ? h('div', { role: 'alert', className: 'bt-lf-log' }, delivery.error) : null) : null,
      error && !missing && !stopped ? h('details', null, h('summary', null, t('Details')), h('code', null, error)) : null))
}

/**
 * The tab body. `visible` is the chat map's own: polling stops while the map or the tab
 * leaves, and the whole view unmounts when the user switches to another tab.
 */
export function LightflowView({ visible = true, onDraft, onSend }) {
  const [summary, setSummary] = useState(null)
  const [summaryError, setSummaryError] = useState(null)
  const [requestError, setRequestError] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const installing = Boolean(summary?.setup?.busy)
  const [delivery, setDelivery] = useState(null)
  const sending = useRef(false)
  const ask = async () => {
    if (sending.current || submitting || installing || !onSend) return
    sending.current = true
    setDelivery({ pending: true })
    try {
      await onSend(setupPrompt(summary))
      setDelivery({ sent: true })
    } catch (error) {
      setDelivery({ error: messageOf(error) })
    } finally {
      sending.current = false
    }
  }
  const install = async () => {
    if (submitting || installing || sending.current) return
    setDelivery(null)
    setRequestError(null)
    setSubmitting(true)
    try {
      const setup = await call('lightflow-install', { setupId: summary?.setupId })
      setSummary(previous => ({ ...previous, setup }))
      setReload(value => value + 1)
    } catch (error) {
      setRequestError(messageOf(error))
      if (error.code === 'bot/stale') setReload(value => value + 1)
    } finally {
      setSubmitting(false)
    }
  }
  const [selection, setSelection] = useState({ workflow: null, run: null })
  const [runDelivery, setRunDelivery] = useState(null)
  const runLocked = useRef(false)
  useEffect(() => {
    if (!runDelivery?.sent) return undefined
    const timer = setTimeout(() => {
      runLocked.current = false
      setRunDelivery(null)
    }, 2000)
    return () => clearTimeout(timer)
  }, [runDelivery])
  const [graph, setGraph] = useState(null)
  const [graphError, setGraphError] = useState(null)
  const [reload, setReload] = useState(0)
  const pollGraph = useRef(null)
  const [detailId, setDetailId] = useState(null)
  const picked = useRef(false)
  // Set once the user picks a workflow or a run: the panel stops following a new run.
  const userPicked = useRef(false)

  useEffect(() => {
    if (!visible) return undefined
    const controller = new AbortController()
    let live = true
    let pending = false
    const load = () => {
      if (pending) return
      pending = true
      void readJson(SUMMARY_ROUTE, controller.signal).then(
        (body) => {
          if (!live) return
          const next = body?.running === false || (body?.running === true && Array.isArray(body.workflows)) ? body : null
          if (windowsHost(next)) clearInterval(timer)
          setSummary(next)
          if (next?.running) pollGraph.current?.(next)
          setSummaryError(next?.running === true && !next.error ? null : messageOf(next?.error ?? t('Offline')))
        },
        (error) => {
          if (!live || error?.name === 'AbortError') return
          setSummary(null)
          setSummaryError(messageOf(error))
        },
      ).finally(() => { pending = false })
    }
    const timer = setInterval(load, installing ? 600 : LIGHTFLOW_POLL_MS)
    load()
    return () => {
      live = false
      controller.abort()
      clearInterval(timer)
    }
  }, [visible, reload, installing])

  const workflows = workflowListOf(summary)
  const runs = runListOf(summary, selection.workflow)

  // Show the first workflow whose run is still going (else the first one) once the
  // daemon answers; any pick of the user's own holds from then on.
  useEffect(() => {
    if (!visible || picked.current || selection.workflow !== null || workflows.length === 0) return
    const preferred = workflows.find(workflow => countOf(workflow.run_counts?.running) > 0) ?? workflows[0]
    picked.current = true
    setSelection({ workflow: preferred.name, run: null })
  }, [visible, summary, selection.workflow])

  // Keep following whichever workflow has a run in flight until the user picks one.
  useEffect(() => {
    if (!visible || userPicked.current) return
    const active = activeWorkflowNameOf(workflows)
    if (active !== null && active !== selection.workflow) setSelection({ workflow: active, run: null })
  }, [visible, summary, selection.workflow])

  useEffect(() => {
    if (!visible || selection.workflow === null) return undefined
    const controller = new AbortController()
    let live = true
    let pending = false
    let latest = null
    setGraphError(null)
    const load = async () => {
      if (pending) return
      pending = true
      try {
        const body = await readJson(graphUrlOf(selection), controller.signal)
        if (!live) return
        if (!body?.workflow) throw new Error(textOf(body?.error) || 'no workflow')
        latest = body
        setGraph(body)
        setGraphError(null)
      } catch (error) {
        if (!live || error?.name === 'AbortError') return
        latest = null
        setGraphError(messageOf(error))
      } finally {
        pending = false
      }
    }
    // Share the summary timer. A slow request can finish before we check again.
    pollGraph.current = snapshot => {
      if (needsGraphRefresh(snapshot, selection, latest)) void load()
    }
    void load()
    return () => {
      live = false
      pollGraph.current = null
      controller.abort()
    }
  }, [visible, selection.workflow, selection.run, reload])

  const model = useMemo(() => (graph === null ? null : dagModelOf(graph)), [graph])
  const shownModel = model !== null && model.workflow?.name === selection.workflow ? model : null
  if (summary === null && summaryError === null) {
    return h('div', { className: 'bt-sapp bt-lf' }, h('div', { className: 'bt-lf-state', role: 'status' }, t('Checking…')))
  }
  if (windowsHost(summary)) {
    return h('div', { className: 'bt-sapp bt-lf' },
      h('div', { className: 'bt-lf-windows', role: 'status' },
        h('span', { className: 'bt-lf-windows-icon', 'aria-hidden': true }),
        h('strong', null, t('Lightflow is not yet supported on Windows')),
        h('p', null, t('Open a cloud workspace on this computer, or use Lightflow on macOS or Linux.'))))
  }
  if (workflows.length === 0) {
    const view = submitting ? { ...summary, setup: { busy: true } } : summary
    return setupView(view, summaryError, onDraft, () => {
      setDelivery(null)
      setRequestError(null)
      setReload(value => value + 1)
    }, install, requestError, onSend ? ask : null, delivery)
  }
  const runningCount = countOf(summary?.counts?.running)
  const totalRuns = countOf(summary?.counts?.runs)
  const offline = summaryError !== null
  const status = offline
    ? t('Offline')
    : runningCount > 0
      ? t('{count} running', { count: runningCount })
      : totalRuns > 0 ? t('{count} runs', { count: totalRuns }) : ''
  const tone = offline ? 'bad' : 'ok'
  const pickWorkflow = (name) => {
    picked.current = true
    userPicked.current = true
    setDetailId(null)
    setSelection({ workflow: name, run: null })
  }
  const pickRun = (name, id) => {
    picked.current = true
    userPicked.current = true
    setDetailId(null)
    setSelection({ workflow: name, run: id })
  }
  const currentWorkflow = workflows.find(workflow => workflow.name === selection.workflow) ?? null
  const selectedRun = selection.run === null ? null : runs.find(run => run.id === selection.run) ?? null
  const briefWorkflow = currentWorkflow ?? (shownModel === null ? null : shownModel.workflow)
  const briefRun = shownModel?.run ?? selectedRun
  const briefProgress = progressOf(briefRun?.progress)
    ?? (shownModel === null ? null : progressOfNodes(shownModel.nodes))
  const detailNode = detailId === null || shownModel === null ? null : shownModel.nodes.find(node => node.id === detailId) ?? null
  const runPrompt = currentWorkflow === null ? '' : runPromptOf(currentWorkflow)
  const runBusy = Boolean(runDelivery?.pending || runDelivery?.sent)
  const runWorkflow = async () => {
    if (!runPrompt || !onSend || runLocked.current) return
    runLocked.current = true
    setRunDelivery({ pending: true })
    try {
      await onSend(runPrompt)
      // Follow the new run even when starting from history. Respect a later picker change.
      setSelection(current => current === selection && current.run !== null
        ? { workflow: current.workflow, run: null } : current)
      setRunDelivery({ sent: true })
    } catch (error) {
      runLocked.current = false
      setRunDelivery({ error: messageOf(error) })
    }
  }
  return h('div', { className: 'bt-sapp bt-lf' },
    h('div', { className: 'bt-sapp-bar bt-lf-bar' },
      h('div', { className: 'bt-lf-status' },
        h('span', { className: 'bt-lf-daemon', title: summaryError ?? undefined },
          h('span', { className: 'bt-lf-dot', 'data-tone': tone }),
          status === '' ? null : h('span', null, status)),
        h('button', {
          type: 'button',
          className: 'bt-icon-btn bt-lf-refresh',
          'aria-label': t('Refresh'),
          title: t('Refresh'),
          onClick: () => setReload(value => value + 1),
        }, h(RefreshIcon))),
      h('div', { className: 'bt-lf-run-actions' },
        h('button', {
          type: 'button',
          className: 'bt-soft bt-soft-sm bt-lf-draft',
          disabled: !runPrompt || !onDraft || runBusy,
          onClick: () => onDraft(runPrompt),
        }, h(PencilIcon), t('Add to draft')),
        h('button', {
          type: 'button',
          className: 'bt-soft bt-soft-sm bt-lf-run',
          'aria-label': t('Run'),
          'aria-live': 'polite',
          disabled: !runPrompt || !onSend || runBusy,
          onClick: runWorkflow,
        }, runDelivery?.pending ? t('Sending…') : runDelivery?.sent ? t('Sent') : t('Run')))),
    runDelivery?.error ? h('div', { className: 'bt-lf-run-error', role: 'alert' }, runDelivery.error) : null,
    h('div', { className: 'bt-lf-pickers' },
      h(WorkflowPicker, { workflows, current: currentWorkflow, onPick: pickWorkflow }),
      h(RunPicker, {
        runs,
        run: shownModel === null ? null : shownModel.run,
        workflow: briefWorkflow,
        onPick: (id) => { if (selection.workflow !== null) pickRun(selection.workflow, id) },
      })),
    h(LightflowBrief, { run: briefRun, progress: briefProgress }),
    h('div', { className: 'bt-lf-bottom' },
      detailNode !== null && shownModel !== null
        ? h(NodeDetail, {
            key: `detail:${detailNode.id}`,
            node: detailNode,
            nodes: shownModel.nodes,
            onBack: () => setDetailId(null),
          })
        : shownModel !== null && shownModel.layout.nodes.length > 0
          ? h(Dag, { model: shownModel, onOpen: setDetailId })
          : graphError !== null && summaryError === null
            ? h('div', { className: 'bt-lf-state' },
                h('span', { className: 'bt-lf-dot', 'data-tone': 'bad' }),
                h('span', { className: 'bt-lf-state-text', title: graphError }, graphError),
                h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: () => setReload(value => value + 1) }, t('Retry')))
            : null))
}

