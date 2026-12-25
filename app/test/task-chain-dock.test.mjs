// The desktop Task chain dock above the composer: inline header tabs (Needs you,
// Claimed, Failed, Completed) plus a More popover menu for Ready/Waiting/Other/
// Canceled, always-visible loading/empty/failure states, collapse persistence,
// row click -> panel action + focus request, polling/visibility cleanup, and CSS.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { installMiniDom } from './mini-dom.mjs'

const APP = dirname(dirname(fileURLToPath(import.meta.url)))
const nodeRequire = createRequire(import.meta.url)
const React = nodeRequire('react')
const ReactDOM = nodeRequire('react-dom')
const ReactDOMClient = nodeRequire('react-dom/client')

const { outputFiles } = await build({
  stdin: {
    contents: "export { TaskChainDock, groupedTaskChains, defaultTabOf, TASK_CHAIN_VISIBLE_TABS, TASK_CHAIN_MORE_TABS, TASK_CHAIN_DOCK_POLL_MS, TASK_CHAIN_DOCK_COLLAPSED_KEY } from './ui/src/task-chain-dock.js'\nexport { peekTaskChainFocus, subscribeTaskChainFocus, resetTaskChainFocusForTests } from '../ds-bot/src/client/task-chain-focus.js'\n",
    resolveDir: APP,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  nodePaths: [fileURLToPath(new URL('../node_modules', import.meta.url))],
  external: ['react', 'react-dom', 'react-dom/client'],
})

const dom = installMiniDom()
const { document, window } = dom
const storage = new Map()
const localStorageStub = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => { storage.set(key, String(value)) },
  removeItem: key => { storage.delete(key) },
}
window.localStorage = localStorageStub
window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
window.innerWidth = 1280
window.innerHeight = 800
window.requestAnimationFrame = cb => { cb(); return 1 }
window.cancelAnimationFrame = () => {}
document.hidden = false
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let fetchImpl = async () => { throw new Error('fetch not configured') }
let fetchCalls = []
const intervals = []
let nextIntervalId = 1
const sandbox = {
  module: { exports: {} },
  exports: {},
  require: (name) => {
    if (name === 'react') return React
    if (name === 'react-dom') return ReactDOM
    if (name === 'react-dom/client') return ReactDOMClient
    throw new Error(`unexpected require: ${name}`)
  },
  window,
  document,
  navigator: { onLine: true },
  localStorage: localStorageStub,
  fetch: (...args) => {
    fetchCalls.push(args)
    return fetchImpl(...args)
  },
  setTimeout, clearTimeout,
  setInterval: (fn, ms) => {
    const entry = { id: nextIntervalId++, fn, ms, cleared: false }
    intervals.push(entry)
    return entry.id
  },
  clearInterval: (id) => {
    const entry = intervals.find(item => item.id === id)
    if (entry) entry.cleared = true
  },
  AbortController, URL, URLSearchParams, console,
  Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
}
runInNewContext(outputFiles[0].text, sandbox)
const {
  TaskChainDock,
  groupedTaskChains,
  defaultTabOf,
  TASK_CHAIN_VISIBLE_TABS,
  TASK_CHAIN_MORE_TABS,
  TASK_CHAIN_DOCK_POLL_MS,
  TASK_CHAIN_DOCK_COLLAPSED_KEY,
  peekTaskChainFocus,
  subscribeTaskChainFocus,
  resetTaskChainFocusForTests,
} = sandbox.module.exports

const GROUP_ORDER = ['needs-human', 'claimed', 'ready', 'waiting', 'failed', 'unknown', 'canceled', 'completed']
const jsonResponse = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })
const boardRow = (id, task, message = {}) => ({
  message: {
    id,
    text: `Task ${id} title\nFull body for ${id}`,
    channel: 'dsh/DS-Bot',
    createdAt: '2026-12-24T02:00:00.000Z',
    author: { name: 'lead' },
    labels: {},
    task,
    ...message,
  },
  replies: 0,
  last: null,
})

const resetHarness = () => {
  for (const host of Array.from(document.body.children)) host.remove()
  fetchImpl = async () => { throw new Error('fetch not configured') }
  fetchCalls = []
  intervals.length = 0
  nextIntervalId = 1
  document.hidden = false
  storage.clear()
  resetTaskChainFocusForTests()
}

const reactProps = (el) => {
  const key = Object.keys(el).find(name => name.startsWith('__reactProps$'))
  return key ? el[key] : {}
}
const click = async (el) => {
  assert.ok(el, 'expected element to click')
  await React.act(async () => {
    reactProps(el).onClick?.({ preventDefault() {}, stopPropagation() {}, currentTarget: el, target: el })
  })
}
const makeEvent = (type, patch = {}) => {
  const event = new window.Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, patch)
  return event
}
const settle = async (ms = 0) => {
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
}
const all = selector => Array.from(document.body.querySelectorAll(selector))
const byClass = className => all(`.${className}`)
const tabs = () => all('.bt-tcd-tab').filter(el => el.getAttribute('role') === 'tab')
const tabOf = key => tabs().find(el => el.getAttribute('data-tab') === key)
const moreButton = () => document.body.querySelector('.bt-tcd-more')
const menu = () => document.body.querySelector('.bt-tcd-more-menu')
const menuItems = () => all('.bt-tcd-more-item')
const body = () => document.body.querySelector('.bt-tcd-body')
const head = () => document.body.querySelector('.bt-tcd-head')
const toggle = () => document.body.querySelector('.bt-tcd-toggle')
const rowIds = () => byClass('bt-tcd-row').map(row => row.getAttribute('data-task-id'))

const sampleBoard = () => ({
  tasks: [
    boardRow('100', { state: 'claimed' }, { createdAt: '2026-12-24T00:00:00.000Z' }),
    boardRow('101', { state: 'claimed', for: 'local:user:konghayao+Chief' }, { createdAt: '2026-12-24T00:00:02.000Z' }),
    boardRow('102', { state: 'ready' }, { createdAt: '2026-12-24T00:00:05.000Z' }),
    boardRow('103', { state: 'claimed' }, { createdAt: '2026-12-24T00:00:01.000Z' }),
    boardRow('104', { state: 'waiting', needs: ['101'] }, { createdAt: '2026-12-24T00:00:06.000Z' }),
    boardRow('105', { state: 'blocked' }, { createdAt: '2026-12-24T00:00:07.000Z' }),
    boardRow('106', { state: 'failed' }, { createdAt: '2026-12-24T00:00:08.000Z' }),
    boardRow('107', { state: 'completed' }, { createdAt: '2026-12-24T00:00:09.000Z' }),
    boardRow('108', { state: 'canceled' }, { createdAt: '2026-12-24T00:00:10.000Z' }),
    boardRow('109', { state: 'mystery' }, { createdAt: '2026-12-24T00:00:11.000Z' }),
    boardRow('110', { state: 'waiting' }, { createdAt: '2026-12-24T00:00:12.000Z' }),
  ],
  cursor: null,
})

const mountDock = async (props = {}, handler = null, presetStorage = null) => {
  resetHarness()
  if (presetStorage !== null) for (const [key, value] of Object.entries(presetStorage)) storage.set(key, value)
  if (handler !== null) fetchImpl = handler
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = ReactDOMClient.createRoot(host)
  const defaultProps = { sessionId: 's1', actions: { openTaskChain() {} }, ...props }
  await React.act(async () => { root.render(React.createElement(TaskChainDock, defaultProps)) })
  await settle()
  return {
    host,
    async unmount() {
      await React.act(async () => { root.unmount() })
      host.remove()
    },
  }
}
const pendingFetch = () => {
  const holder = {}
  holder.promise = new Promise((resolve, reject) => { holder.resolve = resolve; holder.reject = reject })
  return holder
}
const resolveFetch = async (holder, value) => {
  await React.act(async () => {
    holder.resolve(value)
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

test('groupedTaskChains buckets roots in the right-panel status order and defaultTabOf prefers Claimed then the first non-empty group', () => {
  assert.deepEqual(Array.from(TASK_CHAIN_VISIBLE_TABS), ['needs-human', 'claimed', 'failed', 'completed'])
  assert.deepEqual(Array.from(TASK_CHAIN_MORE_TABS), ['ready', 'waiting', 'unknown', 'canceled'])
  const groups = groupedTaskChains(sampleBoard().tasks)
  assert.deepEqual(Array.from(groups, group => group.key), GROUP_ORDER)
  const claimed = groups.find(group => group.key === 'claimed')
  assert.deepEqual(Array.from(claimed.chains, chain => chain.rootId), ['101', '103', '100'])
  assert.equal(claimed.chains[0].descendants, 1)
  assert.deepEqual(Array.from(groups.find(group => group.key === 'ready').chains, chain => chain.rootId), ['102'])
  assert.deepEqual(Array.from(groups.find(group => group.key === 'needs-human').chains, chain => chain.rootId), ['105'])
  assert.equal(defaultTabOf(groups), 'claimed')
  assert.equal(defaultTabOf(groupedTaskChains([boardRow('102', { state: 'ready' }), boardRow('106', { state: 'completed' })])), 'ready')
  assert.equal(defaultTabOf(groupedTaskChains([boardRow('105', { state: 'blocked' }), boardRow('102', { state: 'ready' })])), 'needs-human')
  assert.equal(defaultTabOf(groupedTaskChains([])), 'claimed')
})

test('visible status tabs sit in the header row with shortened Needs you label, counts, and filtered rows', async () => {
  resetHarness()
  const view = await mountDock({}, async () => jsonResponse(sampleBoard()))
  try {
    const header = head()
    assert.ok(header)
    assert.ok(header.querySelector('.bt-tcd-toggle'), 'collapse toggle is in the header row')
    assert.ok(header.querySelector('.bt-tcd-tabs'), 'status tabs are in the header row')
    assert.equal(body().querySelector('.bt-tcd-tabs'), null, 'no separate tab row below the header')
    assert.equal(toggle().getAttribute('aria-controls'), body().id)
    assert.equal(toggle().getAttribute('aria-expanded'), 'true')
    assert.ok(toggle().textContent.includes('Task chain'))
    assert.ok(toggle().textContent.includes('Claimed · 3'))
    assert.equal(body().getAttribute('data-group'), 'claimed')

    assert.deepEqual(tabs().map(el => el.getAttribute('data-tab')), ['needs-human', 'claimed', 'failed', 'completed'])
    assert.deepEqual(tabs().map(el => el.getAttribute('aria-selected')), ['false', 'true', 'false', 'false'])
    assert.equal(tabs().every(el => el.getAttribute('aria-controls') === `${body().id}-list`), true)
    const tabInfo = Object.fromEntries(tabs().map(el => [el.getAttribute('data-tab'), {
      label: el.querySelector('.bt-tcd-tab-label')?.textContent,
      count: el.querySelector('.bt-tcd-tab-count')?.textContent,
    }]))
    assert.deepEqual(tabInfo, {
      'needs-human': { label: 'Needs you', count: '1' },
      claimed: { label: 'Claimed', count: '3' },
      failed: { label: 'Failed', count: '1' },
      completed: { label: 'Completed', count: '1' },
    })
    assert.equal(document.body.textContent.includes('Needs your decision'), false, 'the dock uses the short Needs you label')
    assert.equal(moreButton().getAttribute('aria-haspopup'), 'menu')
    assert.equal(moreButton().getAttribute('aria-expanded'), 'false')
    assert.equal(moreButton().getAttribute('data-active'), null)
    assert.equal(document.body.textContent.includes('Ready'), false, 'hidden groups do not appear as tabs before opening More')
    assert.equal(menu(), null)

    assert.deepEqual(rowIds(), ['101', '103', '100'])
    const firstRow = byClass('bt-tcd-row')[0]
    const firstHit = firstRow.querySelector('.bt-tcd-row-hit')
    assert.equal(firstRow.querySelector('.bt-tcd-id')?.textContent, 'Task #101')
    assert.equal(firstRow.querySelector('.bt-tcd-row-title')?.textContent, 'Task 101 title')
    assert.equal(firstHit.getAttribute('title'), 'Task 101 title\nFull body for 101')
    assert.match(firstHit.getAttribute('aria-label'), /^Task #101: Task 101 title · Claimed$/)
    assert.equal(firstRow.querySelector('.bt-tcd-assignee')?.textContent, '@Chief')
    assert.equal(firstRow.querySelector('.bt-tcd-following')?.textContent, '1 following task')
    assert.equal(firstRow.querySelectorAll('button').length, 1)

    const intervalCount = intervals.length
    await click(tabOf('needs-human'))
    assert.equal(body().getAttribute('data-group'), 'needs-human')
    assert.deepEqual(rowIds(), ['105'])
    assert.ok(toggle().textContent.includes('Needs you · 1'))
    assert.match(byClass('bt-tcd-row-hit')[0].getAttribute('aria-label'), /· Needs you$/)
    await click(tabOf('failed'))
    assert.deepEqual(rowIds(), ['106'])
    await click(tabOf('completed'))
    assert.deepEqual(rowIds(), ['107'])
    await click(tabOf('claimed'))
    assert.deepEqual(rowIds(), ['101', '103', '100'])
    assert.equal(toggle().getAttribute('aria-expanded'), 'true')
    assert.equal(intervals.length, intervalCount, 'switching tabs does not restart polling')
  } finally {
    await view.unmount()
  }
})

test('More opens a PopoverMenu with Ready/Waiting/Other/Canceled, selects a hidden group, and closes on pick, outside click, and Escape', async () => {
  resetHarness()
  const view = await mountDock({}, async () => jsonResponse(sampleBoard()))
  try {
    await click(moreButton())
    assert.ok(menu(), 'More opens the canonical PopoverMenu portal')
    assert.equal(menu().getAttribute('role'), 'menu')
    assert.equal(moreButton().getAttribute('aria-expanded'), 'true')
    assert.deepEqual(menuItems().map(el => el.getAttribute('data-tab')), ['ready', 'waiting', 'unknown', 'canceled'])
    const itemInfo = menuItems().map(el => ({
      role: el.getAttribute('role'),
      checked: el.getAttribute('aria-checked'),
      label: el.querySelector('.bt-menu-label')?.textContent,
      count: el.querySelector('.bt-menu-hint')?.textContent,
    }))
    assert.deepEqual(itemInfo, [
      { role: 'menuitemradio', checked: 'false', label: 'Ready', count: '1' },
      { role: 'menuitemradio', checked: 'false', label: 'Waiting', count: '1' },
      { role: 'menuitemradio', checked: 'false', label: 'Other', count: '1' },
      { role: 'menuitemradio', checked: 'false', label: 'Canceled', count: '1' },
    ])

    await click(menuItems().find(el => el.getAttribute('data-tab') === 'ready'))
    await settle()
    assert.equal(menu(), null, 'picking a menu item closes the menu')
    assert.equal(body().getAttribute('data-group'), 'ready')
    assert.deepEqual(rowIds(), ['102'])
    assert.ok(toggle().textContent.includes('Ready · 1'))
    assert.equal(moreButton().getAttribute('data-active'), 'true', 'More shows an active state for a hidden group')
    assert.equal(moreButton().getAttribute('aria-expanded'), 'false')
    assert.ok(moreButton().textContent.includes('Ready 1'), 'More shows the current hidden group and count')
    assert.equal(tabs().every(el => el.getAttribute('aria-selected') === 'false'), true)

    await click(moreButton())
    assert.ok(menu())
    assert.equal(menuItems().find(el => el.getAttribute('data-tab') === 'ready').getAttribute('aria-checked'), 'true')
    await click(menuItems().find(el => el.getAttribute('data-tab') === 'waiting'))
    await settle()
    assert.equal(body().getAttribute('data-group'), 'waiting')
    assert.deepEqual(rowIds(), ['110'])
    assert.ok(toggle().textContent.includes('Waiting · 1'))

    // Outside click closes the menu without changing the active group.
    await click(moreButton())
    assert.ok(menu())
    await React.act(async () => { window.dispatchEvent(makeEvent('mousedown')) })
    await settle(20)
    assert.equal(menu(), null, 'an outside mousedown closes the More menu')
    assert.equal(body().getAttribute('data-group'), 'waiting')

    await click(moreButton())
    assert.ok(menu())
    const moreEl = moreButton()
    await React.act(async () => {
      document.dispatchEvent(makeEvent('keydown', { key: 'Escape', keyCode: 27 }))
    })
    await settle(20)
    assert.equal(menu(), null, 'Escape closes the More menu')
    assert.equal(document.activeElement, moreEl, 'closing with Escape returns focus to More')

    // A visible tab clears the More active state.
    await click(tabOf('completed'))
    assert.deepEqual(rowIds(), ['107'])
    assert.equal(moreButton().getAttribute('data-active'), null)
    assert.equal(moreButton().textContent.includes('Completed'), false)
  } finally {
    await view.unmount()
  }
})

test('when Claimed is empty the first non-empty group is selected through More, keeping the header count correct', async () => {
  resetHarness()
  const view = await mountDock({}, async () => jsonResponse({
    tasks: [
      boardRow('102', { state: 'ready' }, { createdAt: '2026-12-24T00:00:05.000Z' }),
      boardRow('107', { state: 'completed' }, { createdAt: '2026-12-24T00:00:06.000Z' }),
    ],
    cursor: null,
  }))
  try {
    assert.equal(body().getAttribute('data-group'), 'ready')
    assert.equal(moreButton().getAttribute('data-active'), 'true')
    assert.ok(moreButton().textContent.includes('Ready 1'))
    assert.ok(toggle().textContent.includes('Ready · 1'))
    assert.equal(tabs().every(el => el.getAttribute('aria-selected') === 'false'), true)
    assert.deepEqual(rowIds(), ['102'])
    await click(moreButton())
    assert.equal(menuItems().find(el => el.getAttribute('data-tab') === 'ready').getAttribute('aria-checked'), 'true')
    await click(tabOf('claimed'))
    assert.equal(document.body.querySelector('.bt-tcd-empty')?.textContent, 'No matching Board tasks')
    assert.equal(document.body.querySelectorAll('.bt-tcd-row').length, 0)
  } finally {
    await view.unmount()
  }
})

test('TaskChainDock stays visible while loading, when empty, and after the first load fails', async () => {
  resetHarness()
  const holder = pendingFetch()
  const loading = await mountDock({}, () => holder.promise)
  try {
    assert.ok(head(), 'loading does not hide the header')
    assert.equal(tabs().length, 4)
    assert.equal(body().getAttribute('data-group'), 'claimed')
    assert.equal(document.body.querySelector('.bt-tcd-empty')?.textContent, 'Loading Board tasks…')
    await resolveFetch(holder, jsonResponse({ tasks: [], cursor: null }))
    await settle()
    assert.ok(head())
    assert.equal(document.body.querySelector('.bt-tcd-empty')?.textContent, 'No Board tasks yet')
    assert.deepEqual(tabs().map(el => el.querySelector('.bt-tcd-tab-count')?.textContent), ['0', '0', '0', '0'])
  } finally {
    await loading.unmount()
  }

  const failed = await mountDock({}, async () => { throw new Error('network down') })
  try {
    await settle()
    assert.ok(head(), 'a failed first load keeps the dock visible')
    assert.equal(tabs().length, 4)
    assert.equal(document.body.querySelector('.bt-tcd-empty')?.textContent, 'No Board tasks yet')
    assert.equal(all('[role="alert"]').length, 0, 'failures stay silent')
  } finally {
    await failed.unmount()
  }
})

test('TaskChainDock collapses from its header, hides inline tabs/menu, keeps the compact header, and persists state', async () => {
  resetHarness()
  const view = await mountDock({}, async () => jsonResponse(sampleBoard()))
  try {
    await click(tabOf('completed'))
    assert.deepEqual(rowIds(), ['107'])
    await click(moreButton())
    assert.ok(menu(), 'menu is open before collapsing')
    await click(toggle())
    await settle()
    assert.equal(toggle().getAttribute('aria-expanded'), 'false')
    assert.equal(body().hasAttribute('hidden'), true)
    assert.equal(tabs().length, 0, 'expanded-only tabs are hidden when collapsed')
    assert.equal(moreButton(), null, 'the More trigger is hidden when collapsed')
    assert.equal(menu(), null, 'collapsing closes an open More menu')
    assert.equal(storage.get(TASK_CHAIN_DOCK_COLLAPSED_KEY), '1')
    assert.ok(toggle().textContent.includes('Task chain'), 'compact header keeps the title')
    assert.ok(toggle().textContent.includes('Completed · 1'), 'compact header keeps the active tab and count')

    await click(toggle())
    await settle()
    assert.equal(toggle().getAttribute('aria-expanded'), 'true')
    assert.equal(body().hasAttribute('hidden'), false)
    assert.equal(tabs().length, 4)
    assert.equal(body().getAttribute('data-group'), 'completed', 'expanding keeps the chosen tab')
    assert.deepEqual(rowIds(), ['107'])
    assert.equal(storage.get(TASK_CHAIN_DOCK_COLLAPSED_KEY), '0')
  } finally {
    await view.unmount()
  }

  const remembered = await mountDock({}, async () => jsonResponse(sampleBoard()), { [TASK_CHAIN_DOCK_COLLAPSED_KEY]: '1' })
  try {
    assert.equal(toggle().getAttribute('aria-expanded'), 'false')
    assert.equal(body().hasAttribute('hidden'), true)
    assert.equal(tabs().length, 0)
    assert.ok(toggle().textContent.includes('Task chain'))
  } finally {
    await remembered.unmount()
  }
})

test('clicking rows across visible and More groups opens the panel action and sends fresh focus requests', async () => {
  resetHarness()
  fetchImpl = async () => jsonResponse(sampleBoard())
  const actionCalls = []
  const focusEvents = []
  const off = subscribeTaskChainFocus(event => focusEvents.push(event))
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = ReactDOMClient.createRoot(host)
  try {
    await React.act(async () => {
      root.render(React.createElement(TaskChainDock, {
        sessionId: 'sess-1',
        actions: { openTaskChain: (taskId, sessionId) => actionCalls.push({ taskId, sessionId }) },
      }))
    })
    await settle()
    const rowHit = id => document.body.querySelector(`[data-task-id="${id}"]`)?.querySelector('.bt-tcd-row-hit')
    await click(rowHit('101'))
    assert.deepEqual(actionCalls, [{ taskId: '101', sessionId: 'sess-1' }])
    assert.equal(focusEvents.length, 1)
    assert.deepEqual(JSON.parse(JSON.stringify(focusEvents[0])), { taskId: '101', seq: 1 })
    assert.deepEqual(JSON.parse(JSON.stringify(peekTaskChainFocus())), { taskId: '101', seq: 1 })

    await click(rowHit('101'))
    assert.deepEqual(actionCalls.map(call => call.taskId), ['101', '101'], 'same-task click still fires')
    assert.deepEqual(focusEvents.map(event => event.seq), [1, 2], 'same-task focus gets a new sequence')

    await click(moreButton())
    await click(menuItems().find(el => el.getAttribute('data-tab') === 'ready'))
    await settle()
    await click(rowHit('102'))
    await click(tabOf('failed'))
    await click(rowHit('106'))
    assert.deepEqual(actionCalls.map(call => call.taskId), ['101', '101', '102', '106'])
    assert.deepEqual(focusEvents.map(event => [event.taskId, event.seq]), [['101', 1], ['101', 2], ['102', 3], ['106', 4]])
    assert.deepEqual(JSON.parse(JSON.stringify(peekTaskChainFocus())), { taskId: '106', seq: 4 })
  } finally {
    off()
    await React.act(async () => { root.unmount() })
    host.remove()
  }
})

test('TaskChainDock polls every 5s, pauses and aborts while hidden, resumes, keeps data on failure, and cleans up', async () => {
  resetHarness()
  assert.equal(TASK_CHAIN_DOCK_POLL_MS, 5000)
  let current = pendingFetch()
  fetchImpl = (url, init) => { current.init = init; return current.promise }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = ReactDOMClient.createRoot(host)
  try {
    await React.act(async () => {
      root.render(React.createElement(TaskChainDock, { sessionId: 's1', actions: { openTaskChain() {} } }))
    })
    assert.equal(intervals.length, 1)
    assert.equal(intervals[0].ms, 5000)
    assert.equal(fetchCalls.length, 1)
    assert.equal(String(fetchCalls[0][0]), 'api/rs-board.read?view=tasks&state=all&limit=200')

    await resolveFetch(current, jsonResponse({ tasks: [boardRow('100', { state: 'claimed' })], cursor: null }))
    await settle()
    assert.deepEqual(rowIds(), ['100'])
    assert.equal(body().getAttribute('data-group'), 'claimed')

    // Poll refresh switches the default tab to the first non-empty group while none was chosen.
    current = pendingFetch()
    await React.act(async () => { intervals[0].fn() })
    assert.equal(fetchCalls.length, 2)
    await resolveFetch(current, jsonResponse({ tasks: [boardRow('101', { state: 'ready' }, { createdAt: '2026-12-24T00:00:02.000Z' })], cursor: null }))
    await settle()
    assert.equal(body().getAttribute('data-group'), 'ready')
    assert.equal(moreButton().getAttribute('data-active'), 'true')
    assert.deepEqual(rowIds(), ['101'])

    // A failed poll keeps the last result silently.
    current = pendingFetch()
    await React.act(async () => { intervals[0].fn() })
    assert.equal(fetchCalls.length, 3)
    await React.act(async () => {
      current.reject(new Error('network down'))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    assert.equal(body().getAttribute('data-group'), 'ready')
    assert.deepEqual(rowIds(), ['101'])
    assert.equal(all('[role="alert"]').length, 0)

    // Hidden page aborts the in-flight request and skips interval polls.
    current = pendingFetch()
    await React.act(async () => { intervals[0].fn() })
    assert.equal(fetchCalls.length, 4)
    const signal = current.init.signal
    document.hidden = true
    await React.act(async () => { document.dispatchEvent(makeEvent('visibilitychange')) })
    assert.equal(signal.aborted, true, 'hiding aborts the in-flight Board read')
    await React.act(async () => { intervals[0].fn() })
    assert.equal(fetchCalls.length, 4, 'hidden intervals do not fetch')

    // Visible again loads immediately.
    document.hidden = false
    current = pendingFetch()
    await React.act(async () => { document.dispatchEvent(makeEvent('visibilitychange')) })
    assert.equal(fetchCalls.length, 5)
    await resolveFetch(current, jsonResponse({ tasks: [boardRow('102', { state: 'claimed' })], cursor: null }))
    await settle()
    assert.deepEqual(rowIds(), ['102'])

    // Unmount aborts an in-flight read, clears the interval, and stops listening.
    current = pendingFetch()
    await React.act(async () => { intervals[0].fn() })
    const unmountSignal = current.init.signal
    await React.act(async () => { root.unmount() })
    assert.equal(intervals[0].cleared, true)
    assert.equal(unmountSignal.aborted, true)
    document.hidden = false
    await React.act(async () => { document.dispatchEvent(makeEvent('visibilitychange')) })
    assert.equal(fetchCalls.length, 6, 'no refresh after unmount')
  } finally {
    host.remove()
  }
})

test('the desktop composer mounts the dock with inline header tabs, a More menu, and narrow-safe CSS', () => {
  const queueDock = readFileSync(new URL('../ui/src/queue-dock.js', import.meta.url), 'utf8')
  assert.match(queueDock, /import \{ TaskChainDock \} from '\.\/task-chain-dock\.js'/)
  assert.match(queueDock, /!classic \? h\(TaskChainDock, \{ sessionId, actions \}\) : null/)
  const lazy = readFileSync(new URL('../ui/src/lazy-client/queue-dock-lazy.js', import.meta.url), 'utf8')
  assert.match(lazy, /const canTaskChain = !classic && typeof actions\?\.openTaskChain === 'function'/)
  const dock = readFileSync(new URL('../ui/src/task-chain-dock.js', import.meta.url), 'utf8')
  assert.match(dock, /import \{ PopoverMenu, useAnchoredMenu \} from '\.\.\/\.\.\/\.\.\/ds-bot\/src\/client\/ui\/popover\.js'/)
  assert.match(dock, /export const TASK_CHAIN_VISIBLE_TABS = \['needs-human', 'claimed', 'failed', 'completed'\]/)
  assert.match(dock, /export const TASK_CHAIN_MORE_TABS = \['ready', 'waiting', 'unknown', 'canceled'\]/)
  assert.match(dock, /'needs-human': 'Needs you'/)
  assert.doesNotMatch(dock, /Needs your decision/, 'dock labels are separate from the right-hand panel group keys')
  assert.match(dock, /if \(!canOpen\) return null/)
  assert.doesNotMatch(dock, /chains\.length === 0\) return null/, 'the dock stays visible without tasks')
  assert.match(dock, /Loading Board tasks…/)
  assert.match(dock, /No Board tasks yet/)
  assert.match(dock, /No matching Board tasks/)
  const css = readFileSync(new URL('../ui/src/app.css', import.meta.url), 'utf8')
  assert.match(css, /\.bt-tcd\{[^}]*max-width:min\(992px,100%\)[^}]*margin:0 auto/)
  assert.match(css, /\.bt-tcd-head\{[^}]*display:flex;align-items:center;[^}]*min-width:0/)
  assert.match(css, /\.bt-tcd-tabs\{[^}]*justify-content:flex-end;[^}]*flex:1 1 auto;min-width:0/)
  assert.match(css, /\.bt-tcd-tablist\{[^}]*min-width:0;overflow-x:auto/)
  assert.match(css, /\.bt-tcd-more\{[^}]*flex:none/)
  assert.match(css, /\.bt-tcd-tab\[aria-selected=true\],\.bt-tcd-more\[data-active=true\]\{[^}]*var\(--bt-accent-soft\)/)
  assert.match(css, /\.bt-tcd-body\[hidden\]\{display:none\}/)
  assert.match(css, /\.bt-tcd-list\{[^}]*max-height:168px[^}]*overflow-y:auto/)
  assert.match(css, /\.bt-tcd-empty\{[^}]*min-height:44px/)
  assert.match(css, /\.bt-tcd-row-title\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)
  assert.match(css, /\.bt-tcd-more-menu\{min-width:180px\}/)
  assert.match(css, /@media \(max-width:520px\)\{\.bt-tcd-lead\{display:none\}/)
})
