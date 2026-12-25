// Lazy graph preview for the New team dialog: strict workflow stages with next and
// feedback-loop edges, plus a role organization fallback for the five legacy templates.
import { createElement as h } from 'react'
import { t } from './i18n.js'

const NODE_W = 104
const NODE_H = 46
const COL_GAP = 22
const ROW_GAP = 16
const PAD = 8
const FALLBACK_W = 156
const FALLBACK_H = 42
const FALLBACK_GAP = 14

const LEGEND_KEYS = {
  role: 'Blue: Roles',
  task: 'White: Tasks',
  feedback: 'Red: Feedback and rework',
  delivery: 'Green: Final delivery',
  org: 'Lines: Handoffs',
}

const rowWidth = count => count * NODE_W + Math.max(0, count - 1) * COL_GAP

function fallbackGraph(template) {
  const roles = Array.isArray(template?.roles) ? template.roles : []
  const width = FALLBACK_W + PAD * 2
  const nodes = roles.map((role, index) => ({
    id: `role-${index}`,
    kind: 'role',
    title: role.role || role.name,
    subtitle: role.name,
    x: PAD,
    y: PAD + index * (FALLBACK_H + FALLBACK_GAP),
    w: FALLBACK_W,
    h: FALLBACK_H,
    tooltip: `${role.name}${role.role ? ` — ${role.role}` : ''}\n${role.instructions ?? ''}`,
  }))
  const edges = nodes.slice(0, -1).map((from, index) => {
    const to = nodes[index + 1]
    const sx = from.x + from.w / 2
    const sy = from.y + from.h
    const tx = to.x + to.w / 2
    const ty = to.y
    const midY = (sy + ty) / 2
    return {
      key: `${from.id}->${to.id}`,
      from: from.id,
      to: to.id,
      kind: 'org',
      tone: 'next',
      marker: 'next',
      path: `M ${sx} ${sy} C ${sx} ${midY} ${tx} ${midY} ${tx} ${ty}`,
    }
  })
  return {
    kind: 'fallback',
    width,
    height: nodes.length > 0 ? PAD * 2 + nodes.length * FALLBACK_H + (nodes.length - 1) * FALLBACK_GAP : FALLBACK_H + PAD * 2,
    nodes,
    edges,
    roles: [],
    legend: [{ kind: 'role' }, { kind: 'org' }],
  }
}

/** Pure graph model for a template: nodes, edges, dimensions and legend kinds. */
export function templateGraph(template) {
  const stages = template?.workflow?.stages
  if (!Array.isArray(stages) || stages.length === 0) return fallbackGraph(template)
  const byId = new Map(stages.map((step, index) => [step.id, { step, index }]))
  const layerOf = new Map()
  stages.forEach((step, index) => {
    let layer = 0
    for (let i = 0; i < index; i += 1) {
      const prev = stages[i]
      if (prev.next.includes(step.id)) layer = Math.max(layer, layerOf.get(prev.id) + 1)
    }
    layerOf.set(step.id, layer)
  })
  const rows = []
  for (const step of stages) {
    const layer = layerOf.get(step.id)
    rows[layer] ??= []
    rows[layer].push(step)
  }
  const maxCols = Math.max(...rows.map(row => row.length))
  const maxRowWidth = rowWidth(maxCols)
  const nodes = stages.map((step) => {
    const row = rows[layerOf.get(step.id)]
    const col = row.indexOf(step)
    const x = PAD + (maxRowWidth - rowWidth(row.length)) / 2 + col * (NODE_W + COL_GAP)
    const y = PAD + layerOf.get(step.id) * (NODE_H + ROW_GAP)
    const next = step.next.length > 0 ? step.next.map(id => byId.get(id)?.step.title ?? id).join(' / ') : '结束'
    const loop = step.loop ? `\n返工回环：${byId.get(step.loop)?.step.title ?? step.loop}` : ''
    return {
      id: step.id,
      kind: step.kind,
      title: step.title,
      subtitle: step.owner,
      x,
      y,
      w: NODE_W,
      h: NODE_H,
      tooltip: `${step.title}\n负责：${step.owner}\n下一步：${next}${loop}`,
    }
  })
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const loopPairs = new Set()
  for (const step of stages) if (step.loop) loopPairs.add(`${step.id}->${step.loop}`)
  const edgeSpecs = []
  const seen = new Set()
  const addEdge = (from, to, explicitLoop) => {
    const key = `${from}->${to}`
    if (seen.has(key) || !nodeById.has(from) || !nodeById.has(to)) return
    seen.add(key)
    const back = (byId.get(to)?.index ?? 0) <= (byId.get(from)?.index ?? 0)
    const kind = explicitLoop || loopPairs.has(key) || back ? 'loop' : 'next'
    edgeSpecs.push({ key, from, to, kind })
  }
  for (const step of stages) {
    for (const to of step.next) addEdge(step.id, to, false)
    if (step.loop) addEdge(step.id, step.loop, true)
  }
  const baseRight = PAD + maxRowWidth
  let loopCount = 0
  const edges = edgeSpecs.map((edge) => {
    const from = nodeById.get(edge.from)
    const to = nodeById.get(edge.to)
    if (edge.kind === 'loop') {
      const lane = loopCount
      loopCount += 1
      const laneX = baseRight + 12 + (lane % 6) * 6
      const x1 = from.x + from.w
      const y1 = from.y + from.h / 2
      const x2 = to.x + to.w
      const y2 = to.y + to.h / 2
      return {
        ...edge,
        tone: 'feedback',
        marker: 'loop',
        path: `M ${x1} ${y1} C ${laneX} ${y1} ${laneX} ${y2} ${x2} ${y2}`,
      }
    }
    const sx = from.x + from.w / 2
    const sy = from.y + from.h
    const tx = to.x + to.w / 2
    const ty = to.y
    const midY = (sy + ty) / 2
    const path = to.y > from.y
      ? `M ${sx} ${sy} C ${sx} ${midY} ${tx} ${midY} ${tx} ${ty}`
      : `M ${from.x + from.w} ${from.y + from.h / 2} C ${from.x + from.w + 16} ${from.y + from.h / 2} ${to.x - 16} ${to.y + to.h / 2} ${to.x} ${to.y + to.h / 2}`
    return {
      ...edge,
      tone: byId.get(edge.from)?.step.kind === 'feedback' ? 'feedback' : 'next',
      marker: 'next',
      path,
    }
  })
  const loopPad = loopCount > 0 ? 18 + (loopCount - 1) * 6 + 10 : 0
  const legend = (template.workflow.legend ?? []).map(item => ({ kind: item.kind }))
  return {
    kind: 'workflow',
    width: PAD * 2 + maxRowWidth + loopPad,
    height: PAD * 2 + rows.length * NODE_H + Math.max(0, rows.length - 1) * ROW_GAP,
    nodes,
    edges,
    roles: (template.roles ?? []).map(role => ({
      name: role.name,
      role: role.role,
      tooltip: `${role.name} — ${role.role}${role.multiple ? ' · 多名' : ''}`,
    })),
    legend: legend.length > 0 ? legend : [{ kind: 'role' }, { kind: 'task' }, { kind: 'feedback' }, { kind: 'delivery' }],
  }
}

export function TeamTemplateGraph({ template }) {
  const model = templateGraph(template)
  return h('div', { className: 'bt-team-tpl-graph', 'data-graph': model.kind, role: 'group', 'aria-label': t('Workflow graph') },
    model.roles.length > 0
      ? h('div', { className: 'bt-team-tpl-graph-roles', 'aria-label': t('Roles') },
          model.roles.map(role => h('span', { key: role.name, className: 'bt-team-tpl-graph-role', 'data-kind': 'role', title: role.tooltip }, role.name)))
      : null,
    h('div', { className: 'bt-team-tpl-graph-legend' },
      model.legend.map(item => h('span', { key: item.kind, className: 'bt-team-tpl-graph-legend-item', 'data-kind': item.kind }, t(LEGEND_KEYS[item.kind] ?? item.kind)))),
    h('div', { className: 'bt-team-tpl-graph-scroll' },
      h('div', { className: 'bt-team-tpl-graph-canvas', style: { width: `${model.width}px`, height: `${model.height}px` } },
        h('svg', {
          className: 'bt-team-tpl-graph-edges',
          width: model.width,
          height: model.height,
          viewBox: `0 0 ${model.width} ${model.height}`,
          'aria-hidden': true,
        },
        h('defs', null,
          h('marker', { id: 'bt-tpl-arrow', viewBox: '0 0 8 8', refX: '7', refY: '4', markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse' },
            h('path', { className: 'bt-team-tpl-graph-arrow', d: 'M0 0 8 4 0 8z' })),
          h('marker', { id: 'bt-tpl-arrow-loop', viewBox: '0 0 8 8', refX: '7', refY: '4', markerWidth: '6', markerHeight: '6', orient: 'auto-start-reverse' },
            h('path', { className: 'bt-team-tpl-graph-arrow-loop', d: 'M0 0 8 4 0 8z' }))),
        model.edges.map(edge => h('path', {
          key: edge.key,
          className: `bt-team-tpl-graph-edge bt-team-tpl-graph-edge-${edge.kind}`,
          d: edge.path,
          'data-edge': edge.kind,
          'data-from': edge.from,
          'data-to': edge.to,
          'data-tone': edge.tone,
          'marker-end': edge.marker === 'loop' ? 'url(#bt-tpl-arrow-loop)' : 'url(#bt-tpl-arrow)',
        }))),
        model.nodes.map(node => h('div', {
          key: node.id,
          className: 'bt-team-tpl-graph-node',
          'data-kind': node.kind,
          'data-node': node.id,
          title: node.tooltip,
          style: { left: `${node.x}px`, top: `${node.y}px`, width: `${node.w}px`, height: `${node.h}px` },
        },
        h('span', { className: 'bt-team-tpl-graph-node-title' }, node.title),
        node.subtitle ? h('span', { className: 'bt-team-tpl-graph-node-sub' }, node.subtitle) : null)),
      )),
  )
}
