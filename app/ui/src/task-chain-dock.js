// Desktop Task chain dock above the composer: the Board's root chains grouped by
// status (same order and labels as the right-hand Task chain), always visible
// while collapsible with localStorage persistence, read from the Board plugin's
// same-origin read route. Header holds the title and the visible status tabs on
// one row; the remaining groups live in a More popover menu. Clicking a row opens
// that task's detail dialog right here in Chat, reusing the Markdown TaskDialog.
import { createElement as h, useEffect, useId, useRef, useState } from 'react'
import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from '../../../ds-bot/src/client/icons.js'
import { t } from '../../../ds-bot/src/client/i18n.js'
import { TaskChainIcon } from '../../../ds-bot/src/client/side-app-icons.js'
import { writeClipboard } from '../../../ds-bot/src/client/dsh-primitives.js'
import { fetchBoardTasks } from '../../../ds-bot/src/client/board-tasks-fetch.js'
import { PopoverMenu, useAnchoredMenu } from '../../../ds-bot/src/client/ui/popover.js'
import { TASK_CHAIN_GROUP_ORDER, buildTaskChain, groupTaskChains, normalizeBoardTasks } from '../../../ds-bot/src/shared/board-tasks.js'
import { TaskDialog } from '../../../ds-bot/src/client/board-tasks-app.js'

export const TASK_CHAIN_DOCK_POLL_MS = 5000
export const TASK_CHAIN_DOCK_COLLAPSED_KEY = 'dsb.task-chain-dock.collapsed.v1'
export const TASK_CHAIN_VISIBLE_TABS = ['needs-human', 'claimed', 'failed', 'completed']
export const TASK_CHAIN_MORE_TABS = ['ready', 'waiting', 'unknown', 'canceled']

const TASK_GROUP_LABEL_KEY = {
  'needs-human': 'Needs you',
  claimed: 'Claimed',
  ready: 'Ready',
  waiting: 'Waiting',
  failed: 'Failed',
  unknown: 'Other',
  canceled: 'Canceled',
  completed: 'Completed',
}
const DEFAULT_TAB = 'claimed'
const labelKeyOf = key => TASK_GROUP_LABEL_KEY[key] || 'Other'

function taskChainDataOf(rows) {
  const chain = buildTaskChain(normalizeBoardTasks(rows))
  const byKey = new Map(groupTaskChains(chain.chains).map(group => [group.key, group.chains]))
  return {
    groups: TASK_CHAIN_GROUP_ORDER.map(key => ({ key, chains: byKey.get(key) ?? [] })),
    nodeById: new Map(chain.nodes.map(node => [node.id, node])),
    childrenOf: chain.childrenOf,
  }
}

/** The Board's root chains bucketed in the Task chain side app's status order. */
export function groupedTaskChains(rows) {
  return taskChainDataOf(rows).groups
}

/** Prefer Claimed when it has tasks, then the first non-empty group, then Claimed. */
export function defaultTabOf(groups) {
  const claimed = groups.find(group => group.key === DEFAULT_TAB)
  if (claimed && claimed.chains.length > 0) return DEFAULT_TAB
  const first = groups.find(group => group.chains.length > 0)
  return first ? first.key : DEFAULT_TAB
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
const EMPTY_TASK_DATA = { groups: EMPTY_GROUPS, nodeById: new Map(), childrenOf: new Map() }
const EMPTY_TODOS = []

export function TaskChainDock({ pollMs = TASK_CHAIN_DOCK_POLL_MS } = {}) {
  const [data, setData] = useState(EMPTY_TASK_DATA)
  const [loaded, setLoaded] = useState(false)
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [selectedKey, setSelectedKey] = useState(null)
  const [detailId, setDetailId] = useState(null)
  const [copiedId, setCopiedId] = useState(null)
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
    const load = () => {
      if (disposed || running) return
      if (typeof document !== 'undefined' && document?.hidden) return
      running = true
      const own = ++generation
      controller = typeof AbortController === 'function' ? new AbortController() : null
      const signal = controller?.signal
      const current = () => !disposed && own === generation && signal?.aborted !== true
      fetchBoardTasks(signal).then(
        (rows) => {
          if (!current()) return
          setData(taskChainDataOf(rows))
          setLoaded(true)
        },
        () => { if (current()) setLoaded(true) /* keep the last chains on failure */ },
      ).finally(() => {
        if (own === generation) { running = false; controller = null }
      })
    }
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
      h('div', { id: bodyId, className: 'bt-tcd-body', hidden: collapsed, 'data-group': activeKey },
        activeChains.length > 0
          ? h('ul', { id: listId, className: 'bt-tcd-list', role: 'tabpanel' },
              activeChains.map(({ rootId, root, descendants }) => {
                const title = root.title || `#${root.id}`
                const following = followingLabelOf(descendants)
                return h('li', { key: rootId, className: 'bt-tcd-row', 'data-task-id': root.id },
                  h('button', {
                    type: 'button',
                    className: 'bt-tcd-row-hit',
                    title: root.text || title,
                    'aria-label': `${t('Task {id}: {title}', { id: `#${root.id}`, title })} · ${t(activeLabelKey)}`,
                    onClick: () => openTask(root.id),
                  },
                    h('span', { className: 'bt-tcd-id' }, `${t('Task')} #${root.id}`),
                    h('span', { className: 'bt-tcd-row-title' }, title),
                    root.assignee !== '' || following !== ''
                      ? h('span', { className: 'bt-tcd-row-meta' },
                          root.assignee !== '' ? h('span', { className: 'bt-tcd-assignee' }, `@${root.assignee}`) : null,
                          following !== '' ? h('span', { className: 'bt-tcd-following' }, following) : null)
                      : null))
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
        })
      : null)
}
