// Shared Task chain dock above the composer (DSH plugin and desktop app): the
// Board's root chains grouped by status (same order and labels as the right-hand
// Task chain) and nested by their primary dependency parent, always visible while
// collapsible with localStorage persistence, read from the Board plugin's
// same-origin read route. Header holds the title and the visible status tabs on
// one row; the remaining groups live in a More popover menu. Clicking a row opens
// the root task timeline (or the TaskDialog when no action is provided); matched
// rows keep a separate Agent Chat button.
import { createElement as h, useEffect, useId, useMemo, useRef, useState } from 'react'
import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from './icons.js'
import { t } from './i18n.js'
import { TaskChainIcon } from './side-app-icons.js'
import { writeClipboard } from './dsh-primitives.js'
import { archiveBoardTask, fetchBoardTasks } from './board-tasks-fetch.js'
import { PopoverMenu, useAnchoredMenu } from './ui/popover.js'
import { TASK_CHAIN_GROUP_ORDER, buildTaskChain, buildTaskChainTree, groupTaskChains, normalizeBoardTasks } from '../shared/board-tasks.js'
import { TaskDialog } from './board-tasks-app.js'
import { assigneeBotOf } from './board-assignee.js'

export { TASK_CHAIN_DOCK_CSS } from './task-chain-dock-styles.js'

export const TASK_CHAIN_DOCK_POLL_MS = 5000
export const TASK_CHAIN_DOCK_COLLAPSED_KEY = 'dsb.task-chain-dock.collapsed.v1'
export const TASK_CHAIN_VISIBLE_TABS = ['needs-human', 'claimed', 'failed']
export const TASK_CHAIN_MORE_TABS = ['ready', 'waiting', 'unknown', 'canceled', 'archived']

const TASK_GROUP_LABEL_KEY = {
  'needs-human': 'Needs you',
  claimed: 'Claimed & completed',
  ready: 'Ready',
  waiting: 'Waiting',
  failed: 'Failed',
  unknown: 'Other',
  canceled: 'Canceled',
  archived: 'Archived',
}
const TASK_STATE_KEY = {
  ready: 'Ready',
  waiting: 'Waiting',
  claimed: 'Claimed',
  blocked: 'Blocked',
  completed: 'Completed',
  failed: 'Failed',
  canceled: 'Canceled',
  archived: 'Archived',
}
const DEFAULT_TAB = 'claimed'
const labelKeyOf = key => TASK_GROUP_LABEL_KEY[key] || 'Other'
const stateKeyOf = (state) => {
  const key = String(state ?? '').trim().toLowerCase()
  return Object.hasOwn(TASK_STATE_KEY, key) ? key : ''
}
const stateLabelOf = (state) => {
  const key = stateKeyOf(state)
  if (key !== '') return t(TASK_STATE_KEY[key])
  return String(state ?? '').trim() || t('Ready')
}
const errorMessageOf = (error) => {
  if (error && typeof error.message === 'string' && error.message.trim() !== '') return error.message.trim()
  return String(error ?? 'Request failed')
}

function taskChainDataFromTasks(tasks) {
  const chain = buildTaskChain(tasks)
  const tree = buildTaskChainTree(chain)
  const byKey = new Map(groupTaskChains(chain.chains).map(group => [group.key, group.chains]))
  return {
    groups: TASK_CHAIN_GROUP_ORDER.map(key => ({ key, chains: byKey.get(key) ?? [] })),
    nodeById: tree.nodeById,
    childrenOf: chain.childrenOf,
    trees: tree.trees,
  }
}

function taskChainDataOf(rows) {
  return taskChainDataFromTasks(normalizeBoardTasks(rows))
}

/** The Board's root chains bucketed in the Task chain side app's status order. */
export function groupedTaskChains(rows) {
  return taskChainDataOf(rows).groups
}

/** Always open on the merged claimed/completed tab until the user picks another status tab. */
export function defaultTabOf() {
  return DEFAULT_TAB
}

function readCollapsed() {
  try {
    return globalThis.localStorage?.getItem(TASK_CHAIN_DOCK_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

function writeCollapsed(collapsed) {
  try {
    globalThis.localStorage?.setItem(TASK_CHAIN_DOCK_COLLAPSED_KEY, collapsed ? '1' : '0')
  } catch { /* storage unavailable */ }
}

const followingLabelOf = descendants => (descendants > 0
  ? (descendants === 1 ? t('1 following task') : t('{count} following tasks', { count: descendants }))
  : '')

const EMPTY_GROUPS = TASK_CHAIN_GROUP_ORDER.map(key => ({ key, chains: [] }))
const EMPTY_TASK_DATA = { groups: EMPTY_GROUPS, nodeById: new Map(), childrenOf: new Map(), trees: new Map() }
const EMPTY_TODOS = []
const useNoRoster = () => null

export function TaskChainDock({ pollMs = TASK_CHAIN_DOCK_POLL_MS, actions = null, sessionId = null, roster = null, useRoster } = {}) {
  // Desktop passes the roster value; the DSH plugin slot injects a roster hook.
  const resolvedRoster = roster ?? (useRoster ?? useNoRoster)(value => value)
  const [tasks, setTasks] = useState([])
  const data = useMemo(() => tasks.length === 0 ? EMPTY_TASK_DATA : taskChainDataFromTasks(tasks), [tasks])
  const [loaded, setLoaded] = useState(false)
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [selectedKey, setSelectedKey] = useState(null)
  const [detailId, setDetailId] = useState(null)
  const [copiedId, setCopiedId] = useState(null)
  const [archivingIds, setArchivingIds] = useState(() => new Set())
  const [archiveError, setArchiveError] = useState('')
  const [collapsedNodes, setCollapsedNodes] = useState(() => new Set())
  const archivingRef = useRef(new Set())
  const loadRef = useRef(null)
  const moreMenu = useAnchoredMenu(180, 'right')
  const bodyId = useId()
  const listId = `${bodyId}-list`
  const aliveRef = useRef(true)
  const copyTimerRef = useRef(null)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    let disposed = false
    let generation = 0
    let running = false
    let controller = null
    const load = (force = false) => {
      if (disposed) return Promise.resolve()
      if (typeof document !== 'undefined' && document?.hidden) return Promise.resolve()
      if (running && !force) return Promise.resolve()
      if (running && force) {
        generation += 1
        controller?.abort()
        controller = null
        running = false
      }
      running = true
      const own = ++generation
      controller = typeof AbortController === 'function' ? new AbortController() : null
      const signal = controller?.signal
      const current = () => !disposed && own === generation && signal?.aborted !== true
      return fetchBoardTasks(signal).then(
        (rows) => {
          if (!current()) return
          setTasks(normalizeBoardTasks(rows))
          setLoaded(true)
        },
        () => { if (current()) setLoaded(true) /* keep the last chains on failure */ },
      ).finally(() => {
        if (own === generation) { running = false; controller = null }
      })
    }
    loadRef.current = load
    const abortCurrent = () => {
      generation += 1
      controller?.abort()
      controller = null
      running = false
    }
    const onVisibility = () => {
      if (disposed) return
      if (document?.hidden) abortCurrent()
      else load()
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    const timer = typeof setInterval === 'function'
      ? setInterval(() => { if (typeof document === 'undefined' || !document.hidden) load() }, pollMs)
      : null
    load()
    return () => {
      disposed = true
      generation += 1
      controller?.abort()
      controller = null
      if (timer !== null) clearInterval(timer)
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
      if (loadRef.current === load) loadRef.current = null
    }
  }, [pollMs])

  useEffect(() => {
    if (detailId !== null && !data.nodeById.has(detailId)) {
      setDetailId(null)
      setCopiedId(null)
    }
  }, [detailId, data])

  const groups = data.groups
  const activeKey = selectedKey ?? defaultTabOf(groups)
  const activeGroup = groups.find(group => group.key === activeKey)
  const activeChains = activeGroup ? activeGroup.chains : []
  const totalChains = groups.reduce((sum, group) => sum + group.chains.length, 0)
  const activeLabelKey = labelKeyOf(activeKey)
  const inMore = TASK_CHAIN_MORE_TABS.includes(activeKey)
  const groupOf = key => groups.find(group => group.key === key) ?? { key, chains: [] }
  const emptyText = !loaded
    ? t('Loading Board tasks…')
    : totalChains === 0
      ? t('No Board tasks yet')
      : t('No matching Board tasks')

  const toggle = () => {
    const next = !collapsed
    if (next) moreMenu.close()
    writeCollapsed(next)
    setCollapsed(next)
  }
  const openMore = () => {
    if (moreMenu.isOpen) moreMenu.close()
    else moreMenu.open()
  }
  const pickTab = (key) => {
    setSelectedKey(key)
    moreMenu.close()
    moreMenu.button.current?.focus?.({ preventScroll: true })
  }
  const openTask = (taskId) => {
    setDetailId(taskId)
    setCopiedId(null)
  }
  const closeDetail = () => {
    setDetailId(null)
    setCopiedId(null)
  }
  const openAssigneeFor = (node) => {
    if (!node || typeof actions?.openAgentChat !== 'function') return false
    const bot = assigneeBotOf(node.assignee, resolvedRoster)
    if (!bot) return false
    if (sessionId) actions.openAgentChat(bot.id, sessionId)
    else actions.openAgentChat(bot.id)
    return true
  }
  const openTimelineFor = (node) => {
    if (!node || typeof actions?.openTaskTimeline !== 'function') return false
    if (sessionId) actions.openTaskTimeline(node.id, sessionId)
    else actions.openTaskTimeline(node.id)
    return true
  }
  const toggleNode = (nodeId) => {
    setCollapsedNodes((previous) => {
      const next = new Set(previous)
      if (next.has(nodeId)) next.delete(nodeId)
      else next.add(nodeId)
      return next
    })
  }
  const activateNode = (node) => {
    if (!openTimelineFor(node)) openTask(node.id)
  }
  const archiveTask = async (id) => {
    const taskId = typeof id === 'string' ? id.trim() : ''
    if (taskId === '' || archivingRef.current.has(taskId)) return
    archivingRef.current.add(taskId)
    setArchivingIds(new Set(archivingRef.current))
    setArchiveError('')
    try {
      await archiveBoardTask(taskId)
      if (!aliveRef.current) return
      setTasks(previous => previous.map(task => (task.id === taskId ? { ...task, state: 'archived' } : task)))
      await loadRef.current?.(true)
    } catch (failure) {
      if (aliveRef.current) setArchiveError(errorMessageOf(failure))
    } finally {
      archivingRef.current.delete(taskId)
      if (aliveRef.current) setArchivingIds(new Set(archivingRef.current))
    }
  }
  const locateTask = (id) => {
    if (!data.nodeById.has(id)) return
    setDetailId(id)
    setCopiedId(null)
  }
  const copyTaskContent = (text, id) => {
    void Promise.resolve(writeClipboard(text)).then((ok) => {
      if (!aliveRef.current || ok === false) return
      setCopiedId(id)
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null
        if (aliveRef.current) setCopiedId(null)
      }, 1400)
    })
  }
  const selectedNode = detailId !== null ? data.nodeById.get(detailId) ?? null : null
  const tabButton = group => h('button', {
    key: group.key,
    type: 'button',
    role: 'tab',
    className: 'bt-tcd-tab',
    'data-tab': group.key,
    'aria-controls': listId,
    'aria-selected': activeKey === group.key,
    'aria-label': `${t(labelKeyOf(group.key))} ${group.chains.length}`,
    onClick: () => setSelectedKey(group.key),
  },
    h('span', { className: 'bt-tcd-tab-label' }, t(labelKeyOf(group.key))),
    h('span', { className: 'bt-tcd-tab-count' }, String(group.chains.length)))

  const renderBranch = (treeNode, depth = 0, following = '', root = false) => {
    const node = treeNode.node
    const title = node.title || `#${node.id}`
    const stateLabel = stateLabelOf(node.state)
    const stateKey = stateKeyOf(node.state) || 'unknown'
    const matched = node.assignee !== '' && assigneeBotOf(node.assignee, resolvedRoster) !== null
    const completed = stateKey === 'completed'
    const busy = archivingIds.has(node.id)
    const hasChildren = treeNode.children.length > 0
    const expanded = !collapsedNodes.has(node.id)
    const childrenId = `${listId}-children-${node.id}`
    const needText = Array.isArray(node.needs) && node.needs.length > 0
      ? t('Needs: {ids}', { ids: node.needs.map(id => `#${id}`).join(', ') })
      : ''
    return h('li', {
      key: node.id,
      className: root ? 'bt-tcd-item bt-tcd-item-root' : 'bt-tcd-item',
      'data-node-id': node.id,
      'data-root-task': root ? 'true' : undefined,
      'data-has-children': root ? (hasChildren ? 'true' : 'false') : undefined,
      'data-root-id': root ? node.id : undefined,
    },
      h('div', {
        className: 'bt-tcd-row',
        'data-task-id': node.id,
        'data-depth': depth,
        'data-parent-id': treeNode.parentId ?? undefined,
        'data-parent-task': node.parent ? node.parent : undefined,
        'data-root-task': root ? 'true' : undefined,
        'data-has-children': root ? (hasChildren ? 'true' : 'false') : undefined,
        'data-state': stateKey,
      },
        hasChildren
          ? h('button', {
              type: 'button',
              className: 'bt-tcd-chevron',
              'aria-expanded': expanded,
              'aria-controls': childrenId,
              'aria-label': expanded ? t('Collapse task list') : t('Expand task list'),
              title: expanded ? t('Collapse task list') : t('Expand task list'),
              onClick: (event) => {
                event?.preventDefault?.()
                event?.stopPropagation?.()
                toggleNode(node.id)
              },
            }, h(ChevronRightIcon))
          : null,
        h('button', {
          type: 'button',
          className: 'bt-tcd-row-hit',
          title: node.text || title,
          'aria-label': `${t('Task {id}: {title}', { id: `#${node.id}`, title })} · ${t(activeLabelKey)}`,
          onClick: () => activateNode(node),
        },
          h('span', { className: 'bt-tcd-id' }, `${t('Task')} #${node.id}`),
          h('span', { className: 'bt-tcd-state', 'data-state': stateKey }, stateLabel),
          h('span', { className: 'bt-tcd-row-title' }, title),
          node.assignee !== '' || following !== '' || needText !== ''
            ? h('span', { className: 'bt-tcd-row-meta' },
                node.assignee !== '' ? h('span', { className: 'bt-tcd-assignee' }, `@${node.assignee}`) : null,
                following !== '' ? h('span', { className: 'bt-tcd-following' }, following) : null,
                needText !== '' ? h('span', { className: 'bt-tcd-needs' }, needText) : null)
            : null),
        matched && typeof actions?.openAgentChat === 'function'
          ? h('button', {
              type: 'button',
              className: 'bt-tcd-chat',
              title: t('Agent chat'),
              'aria-label': t('Agent chat'),
              onClick: (event) => {
                event?.preventDefault?.()
                event?.stopPropagation?.()
                openAssigneeFor(node)
              },
            }, t('Agent chat'))
          : null,
        h('button', {
          type: 'button',
          className: 'bt-tcd-details',
          title: t('Details'),
          'aria-label': t('Task details: {title}', { title: `#${node.id} ${title}` }),
          'aria-haspopup': 'dialog',
          onClick: (event) => {
            event?.preventDefault?.()
            event?.stopPropagation?.()
            openTask(node.id)
          },
        }, t('Details')),
        completed
          ? h('button', {
              type: 'button',
              className: 'bt-tcd-details bt-tcd-ack',
              disabled: busy,
              'aria-busy': busy || undefined,
              'aria-label': t('Acknowledge'),
              title: t('Acknowledge'),
              onClick: (event) => {
                event?.preventDefault?.()
                event?.stopPropagation?.()
                void archiveTask(node.id)
              },
            }, t('Acknowledge'))
          : null),
      hasChildren
        ? h('ul', {
            id: childrenId,
            className: 'bt-tcd-children',
            role: 'group',
            'data-parent-id': node.id,
            hidden: !expanded,
          }, treeNode.children.map(child => renderBranch(child, depth + 1, '', false)))
        : null)
  }

  return h('div', { className: 'bt-tcd', 'data-task-chain-dock': '' },
    h('div', { className: 'bt-tcd-panel' },
      h('div', { className: 'bt-tcd-head' },
        h('button', {
          type: 'button',
          className: 'bt-tcd-toggle',
          'aria-controls': bodyId,
          'aria-expanded': !collapsed,
          onClick: toggle,
        },
          h('span', { className: 'bt-tcd-chev', 'aria-hidden': true }, h(ChevronRightIcon)),
          h('span', { className: 'bt-tcd-lead', 'aria-hidden': true }, h(TaskChainIcon)),
          h('span', { className: 'bt-tcd-title' }, t('Task chain')),
          h('span', { className: 'bt-tcd-count' }, `${t(activeLabelKey)} · ${activeChains.length}`)),
        !collapsed
          ? h('div', { className: 'bt-tcd-tabs' },
              h('div', { className: 'bt-tcd-tablist', role: 'tablist', 'aria-label': t('Task chain') },
                TASK_CHAIN_VISIBLE_TABS.map(key => tabButton(groupOf(key)))),
              h('button', {
                ref: moreMenu.button,
                type: 'button',
                className: 'bt-tcd-tab bt-tcd-more',
                'data-more': '',
                'data-active': inMore ? 'true' : undefined,
                'aria-haspopup': 'menu',
                'aria-expanded': moreMenu.isOpen,
                'aria-label': inMore ? `${t('More')} · ${t(activeLabelKey)} ${activeChains.length}` : t('More'),
                onClick: openMore,
              },
                h('span', { className: 'bt-tcd-tab-label' }, t('More')),
                inMore
                  ? h('span', { className: 'bt-tcd-more-current' }, `${t(activeLabelKey)} ${activeChains.length}`)
                  : null,
                h('span', { className: 'bt-tcd-more-caret', 'aria-hidden': true }, h(ChevronDownIcon))))
          : null),
      archiveError !== ''
        ? h('div', { className: 'bt-tcd-error', role: 'alert' }, `${t('Could not archive task')}: ${archiveError}`)
        : null,
      h('div', { id: bodyId, className: 'bt-tcd-body', hidden: collapsed, 'data-group': activeKey },
        activeChains.length > 0
          ? h('ul', { id: listId, className: 'bt-tcd-list', role: 'tabpanel' },
              activeChains.map(({ rootId, descendants }) => {
                const rootTree = data.trees.get(rootId)
                if (!rootTree) return null
                return renderBranch(rootTree, 0, followingLabelOf(descendants), true)
              }))
          : h('div', { id: listId, className: 'bt-tcd-empty', role: 'tabpanel' }, emptyText))),
    moreMenu.shownPlace === null
      ? null
      : h(PopoverMenu, {
          menuRef: moreMenu.menu,
          place: moreMenu.shownPlace,
          leaving: moreMenu.leaving,
          label: t('More'),
          className: 'bt-tcd-more-menu',
        },
          TASK_CHAIN_MORE_TABS.map(key => {
            const group = groupOf(key)
            const selected = activeKey === key
            return h('button', {
              key,
              type: 'button',
              role: 'menuitemradio',
              'aria-checked': selected,
              className: 'bt-menu-item bt-tcd-more-item',
              'data-tab': key,
              onClick: () => pickTab(key),
            },
              h('span', { className: 'bt-menu-label' }, t(labelKeyOf(key))),
              h('span', { className: 'bt-menu-hint' }, String(group.chains.length)),
              selected ? h('span', { className: 'bt-menu-check', 'aria-hidden': true }, h(CheckIcon)) : null)
          })),
    selectedNode
      ? h(TaskDialog, {
          key: selectedNode.id,
          node: selectedNode,
          nodeById: data.nodeById,
          childIds: data.childrenOf.get(selectedNode.id) ?? [],
          onLocate: locateTask,
          linkedTodos: EMPTY_TODOS,
          onClose: closeDetail,
          copied: copiedId === selectedNode.id,
          onCopy: () => copyTaskContent(selectedNode.text || selectedNode.title || `#${selectedNode.id}`, selectedNode.id),
          onAcknowledge: archiveTask,
          acknowledgeBusy: archivingIds.has(selectedNode.id),
          archiveError,
        })
      : null)
}
