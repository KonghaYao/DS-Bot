// The desktop Task chain dock above the composer: inline header tabs (Needs you,
// Claimed, Failed, Completed) plus a More popover menu for Ready/Waiting/Other/
// Canceled, always-visible loading/empty/failure states, collapse persistence,
// row click -> local Markdown TaskDialog (no right-panel action/focus store),
// polling/visibility cleanup, and CSS.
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
    contents: "export { TaskChainDock, TASK_CHAIN_DOCK_CSS, groupedTaskChains, defaultTabOf, TASK_CHAIN_VISIBLE_TABS, TASK_CHAIN_MORE_TABS, TASK_CHAIN_DOCK_POLL_MS, TASK_CHAIN_DOCK_COLLAPSED_KEY } from '../ds-bot/src/client/task-chain-dock.js'\nexport { peekTaskChainFocus, subscribeTaskChainFocus, resetTaskChainFocusForTests } from '../ds-bot/src/client/task-chain-focus.js'\n",
    resolveDir: APP,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  nodePaths: [fileURLToPath(new URL('../node_modules', import.meta.url))],
  external: ['react', 'react-dom', 'react-dom/client'],
  plugins: [{
    name: 'dock-dsh-primitives-stub',
    setup(bundler) {
      bundler.onResolve({ filter: /dsh-primitives\.js$/ }, () => ({ path: 'dsh-primitives', namespace: 'dock-stub' }))
      bundler.onLoad({ filter: /.*/, namespace: 'dock-stub' }, () => ({
        contents: `
          import { createElement as h } from 'react'
          export const writeClipboard = async (text) => { globalThis.__copiedTaskText = text; return true }
          export const MarkdownText = ({ text, labels }) => h('div', { className: 'md_markdown bt-md', 'data-markdown-text': text }, text)
        `,
        resolveDir: APP,
        loader: 'js',
      }))
    },
  }],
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
  TASK_CHAIN_DOCK_CSS,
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

const GROUP_ORDER = ['needs-human', 'claimed', 'ready', 'waiting', 'failed', 'unknown', 'canceled', 'archived']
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
  await React.act(async () => { root.render(React.createElement(TaskChainDock, props)) })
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

test('groupedTaskChains buckets roots in the right-panel status order, mixes claimed/completed, and defaults to the merged tab', () => {
  assert.deepEqual(Array.from(TASK_CHAIN_VISIBLE_TABS), ['needs-human', 'claimed', 'failed'])
  assert.deepEqual(Array.from(TASK_CHAIN_MORE_TABS), ['ready', 'waiting', 'unknown', 'canceled', 'archived'])
  const groups = groupedTaskChains(sampleBoard().tasks)
  assert.deepEqual(Array.from(groups, group => group.key), GROUP_ORDER)
  const claimed = groups.find(group => group.key === 'claimed')
  assert.deepEqual(Array.from(claimed.chains, chain => chain.rootId), ['107', '101', '103', '100'])
  assert.equal(groups.some(group => group.key === 'completed'), false, 'completed does not get its own group')
  assert.equal(claimed.chains.find(chain => chain.rootId === '101').descendants, 1)
  assert.deepEqual(Array.from(groups.find(group => group.key === 'ready').chains, chain => chain.rootId), ['102'])
  assert.deepEqual(Array.from(groups.find(group => group.key === 'needs-human').chains, chain => chain.rootId), ['105'])
  assert.equal(defaultTabOf(groups), 'claimed')
  assert.equal(defaultTabOf(groupedTaskChains([boardRow('102', { state: 'ready' }), boardRow('106', { state: 'completed' })])), 'claimed')
  assert.equal(defaultTabOf(groupedTaskChains([boardRow('105', { state: 'blocked' }), boardRow('102', { state: 'ready' })])), 'claimed')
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
    assert.ok(toggle().textContent.includes('Claimed & completed · 4'))
    assert.equal(body().getAttribute('data-group'), 'claimed')

    assert.deepEqual(tabs().map(el => el.getAttribute('data-tab')), ['needs-human', 'claimed', 'failed'])
    assert.deepEqual(tabs().map(el => el.getAttribute('aria-selected')), ['false', 'true', 'false'])
    assert.equal(tabs().every(el => el.getAttribute('aria-controls') === `${body().id}-list`), true)
    const tabInfo = Object.fromEntries(tabs().map(el => [el.getAttribute('data-tab'), {
      label: el.querySelector('.bt-tcd-tab-label')?.textContent,
      count: el.querySelector('.bt-tcd-tab-count')?.textContent,
    }]))
    assert.deepEqual(tabInfo, {
      'needs-human': { label: 'Needs you', count: '1' },
      claimed: { label: 'Claimed & completed', count: '4' },
      failed: { label: 'Failed', count: '1' },
    })
    assert.equal(document.body.textContent.includes('Needs your decision'), false, 'the dock uses the short Needs you label')
    assert.equal(moreButton().getAttribute('aria-haspopup'), 'menu')
    assert.equal(moreButton().getAttribute('aria-expanded'), 'false')
    assert.equal(moreButton().getAttribute('data-active'), null)
    assert.equal(document.body.textContent.includes('Ready'), false, 'hidden groups do not appear as tabs before opening More')
    assert.equal(menu(), null)

    assert.deepEqual(rowIds(), ['107', '101', '104', '103', '100'])
    const completedRow = document.body.querySelector('[data-task-id="107"]')
    assert.equal(completedRow.getAttribute('data-state'), 'completed')
    assert.equal(completedRow.querySelector('.bt-tcd-state')?.textContent, 'Completed')
    assert.equal(completedRow.querySelector('.bt-tcd-state')?.getAttribute('data-state'), 'completed')
    const firstRow = document.body.querySelector('[data-task-id="101"]')
    const firstHit = firstRow.querySelector('.bt-tcd-row-hit')
    assert.equal(firstRow.getAttribute('data-state'), 'claimed')
    assert.equal(firstRow.querySelector('.bt-tcd-id')?.textContent, 'Task #101')
    assert.equal(firstRow.querySelector('.bt-tcd-state')?.textContent, 'Claimed')
    assert.equal(firstRow.querySelector('.bt-tcd-state')?.getAttribute('data-state'), 'claimed')
    assert.equal(firstRow.querySelector('.bt-tcd-row-title')?.textContent, 'Task 101 title')
    assert.equal(firstHit.getAttribute('title'), 'Task 101 title\nFull body for 101')
    assert.match(firstHit.getAttribute('aria-label'), /^Task #101: Task 101 title · Claimed & completed$/)
    assert.equal(firstRow.querySelector('.bt-tcd-assignee')?.textContent, '@Chief')
    assert.equal(firstRow.querySelector('.bt-tcd-following')?.textContent, '1 following task')
    assert.equal(firstRow.querySelectorAll('button').length, 3, 'rows with children add the tree chevron and Details buttons')
    assert.ok(firstRow.querySelector('.bt-tcd-chevron'), 'the root with a child dependency shows a chevron')
    assert.equal(firstRow.querySelector('.bt-tcd-chevron').getAttribute('aria-expanded'), 'true')
    const child104 = document.body.querySelector('[data-task-id="104"]')
    assert.equal(child104.getAttribute('data-depth'), '1')
    assert.equal(child104.getAttribute('data-parent-id'), '101')
    assert.equal(child104.querySelector('.bt-tcd-needs')?.textContent, 'Needs: #101')
    assert.equal(byClass('bt-tcd-row').length, 5, 'child 104 renders inside root 101\'s tree')
    assert.equal(completedRow.querySelector('.bt-tcd-ack')?.textContent, 'Acknowledge')
    assert.equal(completedRow.querySelectorAll('button').length, 3, 'completed row adds Details and the acknowledge button')

    const intervalCount = intervals.length
    await click(tabOf('needs-human'))
    assert.equal(body().getAttribute('data-group'), 'needs-human')
    assert.deepEqual(rowIds(), ['105'])
    assert.ok(toggle().textContent.includes('Needs you · 1'))
    assert.match(byClass('bt-tcd-row-hit')[0].getAttribute('aria-label'), /· Needs you$/)
    await click(tabOf('failed'))
    assert.deepEqual(rowIds(), ['106'])
    await click(tabOf('claimed'))
    assert.deepEqual(rowIds(), ['107', '101', '104', '103', '100'])
    assert.equal(tabOf('completed'), undefined, 'completed has no separate tab')
    assert.equal(toggle().getAttribute('aria-expanded'), 'true')
    assert.equal(intervals.length, intervalCount, 'switching tabs does not restart polling')
  } finally {
    await view.unmount()
  }
})

test('More opens a PopoverMenu with Ready/Waiting/Other/Canceled/Archived, selects a hidden group, and closes on pick, outside click, and Escape', async () => {
  resetHarness()
  const view = await mountDock({}, async () => jsonResponse(sampleBoard()))
  try {
    await click(moreButton())
    assert.ok(menu(), 'More opens the canonical PopoverMenu portal')
    assert.equal(menu().getAttribute('role'), 'menu')
    assert.equal(moreButton().getAttribute('aria-expanded'), 'true')
    assert.deepEqual(menuItems().map(el => el.getAttribute('data-tab')), ['ready', 'waiting', 'unknown', 'canceled', 'archived'])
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
      { role: 'menuitemradio', checked: 'false', label: 'Archived', count: '0' },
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
    await click(tabOf('failed'))
    assert.deepEqual(rowIds(), ['106'])
    assert.equal(moreButton().getAttribute('data-active'), null)
    assert.equal(moreButton().textContent.includes('Archived'), false)
  } finally {
    await view.unmount()
  }
})

test('when Claimed is empty the dock stays on Claimed, and other groups are reachable through More', async () => {
  resetHarness()
  const view = await mountDock({}, async () => jsonResponse({
    tasks: [
      boardRow('102', { state: 'ready' }, { createdAt: '2026-12-24T00:00:05.000Z' }),
      boardRow('109', { state: 'archived' }, { createdAt: '2026-12-24T00:00:06.000Z' }),
    ],
    cursor: null,
  }))
  try {
    assert.equal(body().getAttribute('data-group'), 'claimed')
    assert.ok(toggle().textContent.includes('Claimed & completed · 0'))
    assert.equal(tabOf('claimed').getAttribute('aria-selected'), 'true')
    assert.equal(moreButton().getAttribute('data-active'), null)
    assert.equal(document.body.querySelector('.bt-tcd-empty')?.textContent, 'No matching Board tasks')
    assert.equal(document.body.querySelectorAll('.bt-tcd-row').length, 0)
    await click(moreButton())
    await click(menuItems().find(el => el.getAttribute('data-tab') === 'ready'))
    assert.equal(body().getAttribute('data-group'), 'ready')
    assert.equal(moreButton().getAttribute('data-active'), 'true')
    assert.ok(moreButton().textContent.includes('Ready 1'))
    assert.ok(toggle().textContent.includes('Ready · 1'))
    assert.deepEqual(rowIds(), ['102'])
    await click(tabOf('claimed'))
    assert.equal(document.body.querySelector('.bt-tcd-empty')?.textContent, 'No matching Board tasks')
    assert.equal(document.body.querySelectorAll('.bt-tcd-row').length, 0)
    await click(moreButton())
    await click(menuItems().find(el => el.getAttribute('data-tab') === 'archived'))
    await settle()
    assert.equal(body().getAttribute('data-group'), 'archived')
    assert.deepEqual(rowIds(), ['109'])
    assert.ok(moreButton().textContent.includes('Archived 1'))
    assert.equal(document.body.querySelector('[data-task-id="109"]')?.querySelector('.bt-tcd-state')?.textContent, 'Archived')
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
    assert.equal(tabs().length, 3)
    assert.equal(body().getAttribute('data-group'), 'claimed')
    assert.equal(document.body.querySelector('.bt-tcd-empty')?.textContent, 'Loading Board tasks…')
    await resolveFetch(holder, jsonResponse({ tasks: [], cursor: null }))
    await settle()
    assert.ok(head())
    assert.equal(document.body.querySelector('.bt-tcd-empty')?.textContent, 'No Board tasks yet')
    assert.deepEqual(tabs().map(el => el.querySelector('.bt-tcd-tab-count')?.textContent), ['0', '0', '0'])
  } finally {
    await loading.unmount()
  }

  const failed = await mountDock({}, async () => { throw new Error('network down') })
  try {
    await settle()
    assert.ok(head(), 'a failed first load keeps the dock visible')
    assert.equal(tabs().length, 3)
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
    await click(tabOf('failed'))
    assert.deepEqual(rowIds(), ['106'])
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
    assert.ok(toggle().textContent.includes('Failed · 1'), 'compact header keeps the active tab and count')

    await click(toggle())
    await settle()
    assert.equal(toggle().getAttribute('aria-expanded'), 'true')
    assert.equal(body().hasAttribute('hidden'), false)
    assert.equal(tabs().length, 3)
    assert.equal(body().getAttribute('data-group'), 'failed', 'expanding keeps the chosen tab')
    assert.deepEqual(rowIds(), ['106'])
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

const dialogRoot = () => document.body.querySelector('[data-task-dialog]')
const dialogTitle = () => document.body.querySelector('.bt-ui-dialog-title')?.textContent ?? ''
const dialogMarkdown = () => document.body.querySelector('.md_markdown')
const dialogBody = () => document.body.querySelector('.bt-tchain-dialog-body')
const rowHit = id => document.body.querySelector(`[data-task-id="${id}"]`)?.querySelector('.bt-tcd-row-hit')

test('clicking rows opens the local Markdown TaskDialog without calling the right-panel action or focus store', async () => {
  resetHarness()
  fetchImpl = async () => jsonResponse({
    tasks: [
      boardRow('101', { state: 'claimed', title: 'Markdown task', for: 'local:user:konghayao+Chief' }, { text: '# Plan\n\n- **bold** item\n- `inline` item', createdAt: '2026-12-24T00:00:02.000Z' }),
      boardRow('104', { state: 'waiting', needs: ['101'] }, { createdAt: '2026-12-24T00:00:06.000Z' }),
      boardRow('102', { state: 'ready' }, { createdAt: '2026-12-24T00:00:05.000Z' }),
      boardRow('106', { state: 'failed' }, { createdAt: '2026-12-24T00:00:08.000Z' }),
    ],
    cursor: null,
  })
  const actionCalls = []
  const focusEvents = []
  const off = subscribeTaskChainFocus(event => focusEvents.push(event))
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = ReactDOMClient.createRoot(host)
  try {
    await React.act(async () => {
      root.render(React.createElement(TaskChainDock, {
        actions: { openTaskChain: (taskId, sessionId) => actionCalls.push({ taskId, sessionId }) },
      }))
    })
    await settle()
    assert.equal(dialogRoot(), null, 'no dialog before clicking a row')

    // Row opens the real TaskDialog (portal) with title, markdown content and metadata.
    await click(rowHit('101'))
    await settle()
    assert.ok(dialogRoot(), 'clicking a row opens the local TaskDialog')
    assert.equal(dialogRoot().getAttribute('data-task-dialog'), '101')
    assert.equal(dialogTitle(), 'Task #101: Markdown task')
    const markdown = dialogMarkdown()
    assert.ok(markdown, 'description renders through MarkdownText')
    assert.equal(markdown.getAttribute('data-markdown-text'), '# Plan\n\n- **bold** item\n- `inline` item')
    assert.equal(markdown.textContent, '# Plan\n\n- **bold** item\n- `inline` item')
    assert.ok(dialogBody().textContent.includes('@Chief'))
    assert.ok(dialogBody().textContent.includes('Full body for 104') === false)
    assert.deepEqual(actionCalls, [], 'the dock does not call actions.openTaskChain')
    assert.deepEqual(focusEvents, [], 'the dock does not emit Task chain focus requests')
    assert.equal(peekTaskChainFocus(), null)

    // Children link locates the child task inside the dialog.
    const childLink = Array.from(dialogRoot().querySelectorAll('.bt-tchain-link')).find(el => el.textContent === '#104')
    assert.ok(childLink, 'dialog shows the child task link')
    await click(childLink)
    await settle()
    assert.equal(dialogRoot().getAttribute('data-task-dialog'), '104')
    assert.equal(dialogTitle(), 'Task #104: Task 104 title')
    assert.equal(dialogMarkdown().getAttribute('data-markdown-text'), 'Task 104 title\nFull body for 104')

    // Copy writes through writeClipboard and briefly shows Copied.
    await click(dialogRoot().querySelector('.bt-tchain-copy'))
    await settle()
    assert.equal(sandbox.__copiedTaskText, 'Task 104 title\nFull body for 104')
    assert.equal(dialogRoot().querySelector('.bt-tchain-copy').getAttribute('aria-label'), 'Copied')

    // Close button closes the dialog and leaves the active tab/list intact.
    await click(dialogRoot().querySelector('.bt-ui-dialog-close'))
    await settle()
    assert.equal(dialogRoot(), null)
    assert.equal(body().getAttribute('data-group'), 'claimed')
    assert.deepEqual(rowIds(), ['101', '104'])

    // Reopening the same task works; Escape and backdrop click also close it.
    await click(rowHit('101'))
    await settle()
    assert.equal(dialogTitle(), 'Task #101: Markdown task')
    await React.act(async () => { window.dispatchEvent(makeEvent('keydown', { key: 'Escape', keyCode: 27 })) })
    await settle()
    assert.equal(dialogRoot(), null, 'Escape closes the TaskDialog')

    await click(rowHit('101'))
    await settle()
    assert.ok(dialogRoot())
    const mask = document.body.querySelector('[data-bt-dialog-mask]')
    assert.ok(mask)
    await React.act(async () => {
      const props = reactProps(mask)
      props.onMouseDown?.({ button: 0, target: mask, currentTarget: mask })
      props.onClick?.({ target: mask, currentTarget: mask })
    })
    await settle()
    assert.equal(dialogRoot(), null, 'backdrop click closes the TaskDialog')
    assert.deepEqual(actionCalls, [])
    assert.deepEqual(focusEvents, [])

    // Switching to a hidden group from More and to a visible group opens their tasks too.
    await click(moreButton())
    await click(menuItems().find(el => el.getAttribute('data-tab') === 'ready'))
    await settle()
    await click(rowHit('102'))
    await settle()
    assert.equal(dialogTitle(), 'Task #102: Task 102 title')
    await click(dialogRoot().querySelector('.bt-ui-dialog-close'))
    await settle()
    assert.equal(body().getAttribute('data-group'), 'ready', 'closing the dialog keeps the current tab')
    await click(tabOf('failed'))
    await click(rowHit('106'))
    await settle()
    assert.equal(dialogTitle(), 'Task #106: Task 106 title')
    assert.deepEqual(actionCalls, [])
    assert.deepEqual(focusEvents, [])
    assert.equal(peekTaskChainFocus(), null)
  } finally {
    off()
    await React.act(async () => { root.unmount() })
    host.remove()
  }
})

test('clicking a task row needs no actions prop and still opens the TaskDialog', async () => {
  const view = await mountDock({}, async () => jsonResponse({ tasks: [boardRow('201', { state: 'claimed' }, { text: 'Title only' })], cursor: null }))
  try {
    assert.equal(document.body.querySelector('.bt-tcd-row-hit') !== null, true, 'dock renders and polls without openTaskChain')
    await click(document.body.querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.equal(dialogTitle(), 'Task #201: Title only')
    assert.equal(dialogMarkdown().getAttribute('data-markdown-text'), 'Title only')
  } finally {
    await view.unmount()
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
      root.render(React.createElement(TaskChainDock, {}))
    })
    assert.equal(intervals.length, 1)
    assert.equal(intervals[0].ms, 5000)
    assert.equal(fetchCalls.length, 1)
    assert.equal(String(fetchCalls[0][0]), 'api/rs-board.read?view=tasks&state=all&limit=200')

    await resolveFetch(current, jsonResponse({ tasks: [boardRow('100', { state: 'claimed' })], cursor: null }))
    await settle()
    assert.deepEqual(rowIds(), ['100'])
    assert.equal(body().getAttribute('data-group'), 'claimed')
    await click(document.body.querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.equal(dialogTitle(), 'Task #100: Task 100 title')

    // Poll refresh keeps the default Claimed tab while none was chosen;
    // a task that disappears on refresh closes its open dialog safely.
    current = pendingFetch()
    await React.act(async () => { intervals[0].fn() })
    assert.equal(fetchCalls.length, 2)
    await resolveFetch(current, jsonResponse({ tasks: [boardRow('101', { state: 'ready' }, { createdAt: '2026-12-24T00:00:02.000Z' })], cursor: null }))
    await settle()
    assert.equal(dialogRoot(), null, 'a vanished task closes its dialog safely')
    assert.equal(body().getAttribute('data-group'), 'claimed')
    assert.equal(moreButton().getAttribute('data-active'), null)
    assert.deepEqual(rowIds(), [])

    // A failed poll keeps the last result silently.
    current = pendingFetch()
    await React.act(async () => { intervals[0].fn() })
    assert.equal(fetchCalls.length, 3)
    await React.act(async () => {
      current.reject(new Error('network down'))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    assert.equal(body().getAttribute('data-group'), 'claimed')
    assert.deepEqual(rowIds(), [])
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

test('TaskChainDock renders nested dependency trees with per-node folding, multi-parent needs, and child actions', async () => {
  resetHarness()
  let archived103 = false
  const archiveCalls = []
  const chatCalls = []
  const timelineCalls = []
  const actions = {
    openTaskTimeline: (...args) => timelineCalls.push(args),
    openAgentChat: (...args) => chatCalls.push(args),
  }
  const roster = { bots: [{ id: 'bot-chief', name: 'Chief' }, { id: 'bot-deploy', name: 'Deploy', handle: 'deploy' }] }
  const view = await mountDock({ actions, sessionId: 'sess-tree', roster }, async (url, init = {}) => {
    if (String(url).startsWith('api/rs-board.read')) {
      return jsonResponse({
        tasks: [
          boardRow('100', { state: 'claimed', title: 'Root', for: 'local:user:konghayao+Chief' }, { createdAt: '2026-12-24T00:00:01.000Z' }),
          boardRow('101', { state: 'claimed', title: 'Branch', needs: ['100'], for: 'local:user:konghayao+Chief' }, { createdAt: '2026-12-24T00:00:02.000Z' }),
          boardRow('102', { state: 'claimed', title: 'Other branch', needs: ['100'] }, { createdAt: '2026-12-24T00:00:03.000Z' }),
          boardRow('103', { state: archived103 ? 'archived' : 'completed', title: 'Join', needs: ['101', '102'], for: 'local:user:konghayao+deploy' }, { createdAt: '2026-12-24T00:00:04.000Z' }),
          boardRow('104', { state: 'claimed', title: 'Leaf', needs: ['103'], for: 'local:user:konghayao+Chief' }, { createdAt: '2026-12-24T00:00:05.000Z' }),
        ],
        cursor: null,
      })
    }
    if (String(url) === 'api/rs-board.archive') {
      archiveCalls.push({ url: String(url), init, body: JSON.parse(init.body ?? '{}') })
      archived103 = true
      return jsonResponse({ ok: true, message: 'Archived' })
    }
    throw new Error(`unexpected fetch: ${String(url)}`)
  })
  try {
    const row = id => document.body.querySelector(`[data-task-id="${id}"]`)
    assert.deepEqual(
      rowIds().map(id => [id, row(id).getAttribute('data-depth'), row(id).getAttribute('data-parent-id')]),
      [['100', '0', null], ['101', '1', '100'], ['103', '2', '101'], ['104', '3', '103'], ['102', '1', '100']],
    )
    assert.equal(all('.bt-tcd-row').filter(el => el.getAttribute('data-task-id') === '103').length, 1, 'join renders once')
    assert.equal(row('103').querySelector('.bt-tcd-needs')?.textContent, 'Needs: #101, #102', 'multi-parent dependency stays visible')
    assert.equal(row('101').querySelector('.bt-tcd-state')?.getAttribute('data-state'), 'claimed')
    assert.equal(row('104').querySelector('.bt-tcd-state')?.getAttribute('data-state'), 'claimed')
    assert.equal(row('103').querySelector('.bt-tcd-state')?.getAttribute('data-state'), 'completed')
    assert.equal(row('103').querySelector('.bt-tcd-state')?.textContent, 'Completed')
    assert.equal(row('102').querySelector('.bt-tcd-chevron'), null, 'leaf rows have no chevron')
    assert.ok(row('101').querySelector('.bt-tcd-chevron'))
    assert.ok(row('103').querySelector('.bt-tcd-chevron'))

    const chevron101 = () => row('101').querySelector('.bt-tcd-chevron')
    const chevron103 = () => row('103').querySelector('.bt-tcd-chevron')
    const childrenOf = id => all('.bt-tcd-children').find(el => el.id === row(id).querySelector('.bt-tcd-chevron')?.getAttribute('aria-controls'))
    assert.equal(chevron101().getAttribute('aria-expanded'), 'true')
    assert.equal(chevron101().getAttribute('aria-label'), 'Collapse task list')
    const children101 = childrenOf('101')
    assert.ok(children101, 'parent controls its nested children list')
    assert.deepEqual(Array.from(children101.querySelectorAll('.bt-tcd-row'), el => el.getAttribute('data-task-id')), ['103', '104'])
    assert.equal(childrenOf('102'), undefined, 'secondary parent has no duplicate branch')

    await click(chevron101())
    await settle()
    assert.equal(chevron101().getAttribute('aria-expanded'), 'false')
    assert.equal(children101.hasAttribute('hidden'), true)
    assert.equal(childrenOf('103').hasAttribute('hidden'), false, 'child collapse state is independent')
    assert.deepEqual(chatCalls, [], 'chevron click does not open Agent chat')
    assert.deepEqual(timelineCalls, [], 'chevron click does not open the timeline')
    assert.equal(dialogRoot(), null, 'chevron click does not open the dialog')

    // Row click opens the clicked task's root timeline and does not toggle the chevron.
    await click(row('101').querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.deepEqual(timelineCalls, [['101', 'sess-tree']])
    assert.deepEqual(chatCalls, [])
    assert.equal(children101.hasAttribute('hidden'), true)
    assert.equal(dialogRoot(), null)

    await click(chevron101())
    await settle()
    assert.equal(children101.hasAttribute('hidden'), false)
    await click(chevron103())
    await settle()
    assert.equal(childrenOf('103').hasAttribute('hidden'), true)
    await click(chevron101())
    await click(chevron101())
    await settle()
    assert.equal(children101.hasAttribute('hidden'), false)
    assert.equal(childrenOf('103').hasAttribute('hidden'), true, 'per-node collapse state survives parent folding')
    await click(chevron103())
    await settle()

    // Child rows open the root timeline; Agent Chat and Details stay separate buttons.
    await click(row('103').querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.deepEqual(timelineCalls.at(-1), ['103', 'sess-tree'])
    assert.equal(dialogRoot(), null)
    await click(row('103').querySelector('.bt-tcd-chat'))
    await settle()
    assert.deepEqual(chatCalls.at(-1), ['bot-deploy', 'sess-tree'])
    assert.deepEqual(timelineCalls.at(-1), ['103', 'sess-tree'])
    await click(row('104').querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.deepEqual(timelineCalls.at(-1), ['104', 'sess-tree'])
    await click(row('104').querySelector('.bt-tcd-chat'))
    await settle()
    assert.deepEqual(chatCalls.at(-1), ['bot-chief', 'sess-tree'])
    await click(row('103').querySelector('.bt-tcd-details'))
    await settle()
    assert.equal(dialogTitle(), 'Task #103: Join')
    assert.deepEqual(chatCalls.length, 2, 'details click does not open Agent chat')
    await click(dialogRoot().querySelector('.bt-ui-dialog-close'))
    await settle()
    await click(row('102').querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.deepEqual(timelineCalls.at(-1), ['102', 'sess-tree'])
    assert.equal(dialogRoot(), null)
    await click(row('102').querySelector('.bt-tcd-details'))
    await settle()
    assert.equal(dialogTitle(), 'Task #102: Other branch')
    await click(dialogRoot().querySelector('.bt-ui-dialog-close'))
    await settle()

    // Completed child rows keep acknowledge and archive without activating the row.
    const ack103 = row('103').querySelector('.bt-tcd-ack')
    assert.ok(ack103)
    assert.equal(ack103.textContent, 'Acknowledge')
    await React.act(async () => {
      reactProps(ack103).onClick({ stopPropagation() {}, preventDefault() {} })
    })
    await settle(20)
    assert.equal(archiveCalls.length, 1)
    assert.deepEqual(archiveCalls[0].body, { id: '103' })
    assert.equal(archiveCalls[0].init.method, 'POST')
    assert.equal(row('103').querySelector('.bt-tcd-state')?.textContent, 'Archived')
    assert.equal(row('103').querySelector('.bt-tcd-ack'), null)
    assert.equal(chatCalls.length, 2)
    assert.deepEqual(timelineCalls.at(-1), ['102', 'sess-tree'])
    assert.equal(dialogRoot(), null)
  } finally {
    await view.unmount()
  }
})

test('the desktop composer mounts the dock with inline header tabs, a More menu, and narrow-safe CSS', () => {
  const queueDock = readFileSync(new URL('../ui/src/queue-dock.js', import.meta.url), 'utf8')
  assert.match(queueDock, /import \{ TaskChainDock, TASK_CHAIN_DOCK_CSS \} from '\.\.\/\.\.\/\.\.\/ds-bot\/src\/client\/task-chain-dock\.js'/)
  assert.match(queueDock, /installStyles\(TASK_CHAIN_DOCK_CSS, 'task-chain-dock'\)/)
  assert.match(queueDock, /!classic \? h\(TaskChainDock, \{ actions, sessionId, roster \}\) : null/)
  const composerArea = readFileSync(new URL('../ui/src/composer-area.js', import.meta.url), 'utf8')
  assert.match(composerArea, /h\(MemoDesktopQueueDock, \{[\s\S]*?roster,\s*\}\)/)
  const lazy = readFileSync(new URL('../ui/src/lazy-client/queue-dock-lazy.js', import.meta.url), 'utf8')
  assert.match(lazy, /const canTaskChain = !classic\n/)
  assert.doesNotMatch(lazy, /openTaskChain/)
  const dock = readFileSync(new URL('../../ds-bot/src/client/task-chain-dock.js', import.meta.url), 'utf8')
  assert.match(dock, /import \{ PopoverMenu, useAnchoredMenu \} from '\.\/ui\/popover\.js'/)
  assert.match(dock, /buildTaskChainTree/)
  assert.match(dock, /data-depth/)
  assert.match(dock, /bt-tcd-chevron/)
  assert.match(dock, /bt-tcd-children/)
  assert.match(dock, /import \{ TaskDialog \} from '\.\/board-tasks-app\.js'/)
  assert.match(dock, /export const TASK_CHAIN_VISIBLE_TABS = \['needs-human', 'claimed', 'failed'\]/)
  assert.match(dock, /export const TASK_CHAIN_MORE_TABS = \['ready', 'waiting', 'unknown', 'canceled', 'archived'\]/)
  assert.match(dock, /'needs-human': 'Needs you'/)
  assert.doesNotMatch(dock, /Needs your decision/, 'dock labels are separate from the right-hand panel group keys')
  assert.doesNotMatch(dock, /openTaskChain|requestTaskChainFocus|canOpen/, 'row clicks stay local and polling needs no host action')
  assert.doesNotMatch(dock, /chains\.length === 0\) return null/, 'the dock stays visible without tasks')
  assert.match(dock, /Loading Board tasks…/)
  assert.match(dock, /No Board tasks yet/)
  assert.match(dock, /No matching Board tasks/)
  assert.match(dock, /onLocate: locateTask/)
  assert.match(dock, /onClose: closeDetail/)
  const boardApp = readFileSync(new URL('../../ds-bot/src/client/board-tasks-app.js', import.meta.url), 'utf8')
  assert.match(boardApp, /export function TaskDialog\(/)
  const appCss = readFileSync(new URL('../ui/src/app.css', import.meta.url), 'utf8')
  assert.doesNotMatch(appCss, /\.bt-tcd/, 'the shared Task chain dock CSS has one source, not app.css')
  const css = TASK_CHAIN_DOCK_CSS
  assert.match(css, /\.bt-tcd\{[^}]*width:calc\(100% - var\(--bt-composer-side,0px\)[^}]*max-width:min\(calc\(var\(--bt-composer-max-w,992px\)[^}]*margin:0 auto/)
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
  assert.match(css, /\.bt-tcd-state\{/)
  assert.match(css, /\.bt-tcd-state\[data-state=claimed\]\{[^}]*var\(--bt-star\)/)
  assert.match(css, /\.bt-tcd-state\[data-state=completed\]\{[^}]*var\(--bt-green\)/)
  assert.match(css, /\.bt-tcd-details\{/)
  assert.match(css, /\.bt-tcd-ack\{/)
  assert.match(css, /\.bt-tcd-error\{/)
  assert.match(css, /\.bt-tcd-chevron\{/)
  assert.match(css, /\.bt-tcd-children\{[^}]*border-left:\.5px solid var\(--bt-line\)/)
  assert.match(css, /\.bt-tcd-needs\{/)
  assert.match(css, /@media \(max-width:520px\)\{\.bt-tcd-lead\{display:none\}/)
})

test('task chain dock rows open the root timeline, keep an Agent Chat button for matched assignees, and keep details', async () => {
  resetHarness()
  const timelineCalls = []
  const calls = []
  const actions = {
    openTaskTimeline: (taskId, sessionId) => timelineCalls.push([taskId, sessionId]),
    openAgentChat: (botId, sessionId) => calls.push([botId, sessionId]),
  }
  const roster = { bots: [{ id: 'bot-chief', name: 'Chief' }, { id: 'bot-deploy', name: 'Deploy', handle: 'deploy' }] }
  const view = await mountDock({ actions, sessionId: 'sess-main', roster }, async () => jsonResponse({
    tasks: [
      boardRow('101', { state: 'claimed', title: 'Root task', for: 'local:user:konghayao+Chief' }, { createdAt: '2026-12-24T00:00:04.000Z' }),
      boardRow('102', { state: 'waiting', title: 'Child task', needs: ['101'], for: 'local:user:konghayao+deploy' }, { createdAt: '2026-12-24T00:00:03.000Z' }),
      boardRow('103', { state: 'claimed', title: 'Unmatched root', for: 'local:user:konghayao+Nobody' }, { createdAt: '2026-12-24T00:00:02.000Z' }),
      boardRow('104', { state: 'completed', title: 'Done task', for: 'local:user:konghayao+Chief' }, { createdAt: '2026-12-24T00:00:01.000Z' }),
    ],
    cursor: null,
  }))
  try {
    const row = id => document.body.querySelector(`[data-task-id="${id}"]`)
    assert.equal(row('101').querySelector('.bt-tcd-assignee')?.textContent, '@Chief')
    assert.equal(row('101').querySelector('.bt-tcd-assignee')?.tagName, 'SPAN', 'assignee names stay plain text')
    assert.equal(row('101').querySelector('.bt-tcd-row-hit').querySelector('.bt-tcd-ack'), null)
    const hit101 = row('101').querySelector('.bt-tcd-row-hit')
    assert.equal(hit101.querySelector('.bt-tcd-details'), null, 'details is a sibling, not nested in the row button')
    assert.equal(hit101.querySelector('.bt-tcd-chat'), null, 'Agent Chat is a sibling, not nested in the row button')
    assert.equal(hit101.querySelectorAll('button').length, 0, 'row button has no nested buttons')

    await click(hit101)
    await settle()
    assert.deepEqual(timelineCalls, [['101', 'sess-main']])
    assert.deepEqual(calls, [])
    assert.equal(dialogRoot(), null, 'row click opens the root timeline instead of a dialog')
    const chat101 = row('101').querySelector('.bt-tcd-chat')
    assert.ok(chat101, 'matched rows keep an Agent Chat button')
    await click(chat101)
    await settle()
    assert.deepEqual(calls, [['bot-chief', 'sess-main']])
    assert.deepEqual(timelineCalls, [['101', 'sess-main']])
    const details101 = row('101').querySelector('.bt-tcd-details')
    assert.ok(details101, 'rows keep a details button')
    assert.equal(details101.getAttribute('aria-haspopup'), 'dialog')
    await click(details101)
    await settle()
    assert.equal(dialogTitle(), 'Task #101: Root task')
    assert.deepEqual(timelineCalls, [['101', 'sess-main']], 'details click does not open the timeline')
    await click(dialogRoot().querySelector('.bt-ui-dialog-close'))
    await settle()

    // Matched child row opens its root timeline; its Agent Chat button opens Deploy.
    await click(row('102').querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.deepEqual(timelineCalls.at(-1), ['102', 'sess-main'])
    await click(row('102').querySelector('.bt-tcd-chat'))
    await settle()
    assert.deepEqual(calls.at(-1), ['bot-deploy', 'sess-main'])

    // Completed matched row still offers timeline, Agent Chat, Details and acknowledge separately.
    const row104 = row('104')
    assert.equal(row104.querySelector('.bt-tcd-state')?.textContent, 'Completed')
    await click(row104.querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.deepEqual(timelineCalls.at(-1), ['104', 'sess-main'])
    assert.equal(dialogRoot(), null)
    await click(row104.querySelector('.bt-tcd-chat'))
    await settle()
    assert.deepEqual(calls.at(-1), ['bot-chief', 'sess-main'])
    assert.ok(row104.querySelector('.bt-tcd-details'))
    assert.ok(row104.querySelector('.bt-tcd-ack'))

    // Unmatched rows have no Agent Chat button, open the timeline, and keep Details.
    const before = timelineCalls.length
    const row103 = row('103')
    assert.equal(row103.querySelector('.bt-tcd-assignee')?.tagName, 'SPAN')
    assert.equal(row103.querySelector('.bt-tcd-assignee')?.textContent, '@Nobody')
    assert.equal(row103.querySelector('.bt-tcd-chat'), null)
    assert.ok(row103.querySelector('.bt-tcd-details'))
    await click(row103.querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.equal(timelineCalls.length, before + 1)
    assert.equal(timelineCalls.at(-1)[0], '103')
    assert.equal(dialogRoot(), null)
    await click(row103.querySelector('.bt-tcd-details'))
    await settle()
    assert.equal(dialogTitle(), 'Task #103: Unmatched root')
    await click(dialogRoot().querySelector('.bt-ui-dialog-close'))
    await settle()
  } finally {
    await view.unmount()
  }
})

test('task chain dock row click and Agent Chat button call their actions with one argument when no session is known', async () => {
  resetHarness()
  const timelineCalls = []
  const calls = []
  const roster = { bots: [{ id: 'bot-chief', name: 'Chief' }] }
  const actions = {
    openTaskTimeline: (...args) => timelineCalls.push(args),
    openAgentChat: (...args) => calls.push(args),
  }
  const view = await mountDock({ actions, roster }, async () => jsonResponse({
    tasks: [boardRow('104', { state: 'claimed', title: 'No session', for: 'local:user:konghayao+Chief' }, { createdAt: '2026-12-24T00:00:02.000Z' })],
    cursor: null,
  }))
  try {
    const row = document.body.querySelector('[data-task-id="104"]')
    assert.equal(row.querySelector('.bt-tcd-assignee')?.textContent, '@Chief')
    await click(row.querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.deepEqual(timelineCalls, [['104']])
    assert.deepEqual(calls, [])
    await click(row.querySelector('.bt-tcd-chat'))
    await settle()
    assert.deepEqual(calls, [['bot-chief']])
  } finally {
    await view.unmount()
  }
})

test('task chain dock acknowledge archives completed rows, handles failure, and shows the Archived group in More', async () => {
  resetHarness()
  let archived = false
  let archiveMode = 'pending'
  const archivePending = Promise.withResolvers()
  const archiveCalls = []
  const boardReads = []
  const handler = async (url, init = {}) => {
    if (String(url).startsWith('api/rs-board.read')) {
      boardReads.push(String(url))
      return jsonResponse({
        tasks: [
          boardRow('201', { state: archived ? 'archived' : 'completed', title: 'Done task', for: 'local:user:konghayao+Chief' }, { createdAt: '2026-12-24T00:00:06.000Z' }),
          boardRow('202', { state: 'claimed', title: 'Active task', for: 'local:user:konghayao+Deploy' }, { createdAt: '2026-12-24T00:00:05.000Z' }),
        ],
        cursor: null,
      })
    }
    if (String(url) === 'api/rs-board.archive') {
      archiveCalls.push({ url: String(url), init, body: JSON.parse(init.body ?? '{}') })
      if (archiveMode === 'pending') return archivePending.promise
      if (archiveMode === 'fail') return jsonResponse({ ok: false, error: 'Archive refused' })
      archived = true
      return jsonResponse({ ok: true, message: 'Archived' })
    }
    throw new Error(`unexpected fetch: ${String(url)}`)
  }
  const chatCalls = []
  const actions = { openAgentChat: (...args) => chatCalls.push(args) }
  const roster = { bots: [{ id: 'bot-chief', name: 'Chief' }, { id: 'bot-deploy', name: 'Deploy' }] }
  const view = await mountDock({ actions, sessionId: 'sess-main', roster }, handler)
  try {
    const row = id => document.body.querySelector(`[data-task-id="${id}"]`)
    const ack = () => row('201').querySelector('.bt-tcd-ack')
    assert.equal(ack().tagName, 'BUTTON')
    assert.equal(ack().textContent, 'Acknowledge')
    assert.equal(row('202').querySelector('.bt-tcd-ack'), null, 'claimed rows offer no acknowledge')

    archiveMode = 'pending'
    await React.act(async () => {
      reactProps(ack()).onClick({ stopPropagation() {}, preventDefault() {} })
    })
    await settle()
    assert.equal(archiveCalls.length, 1)
    assert.equal(archiveCalls[0].url, 'api/rs-board.archive')
    assert.deepEqual(archiveCalls[0].body, { id: '201' })
    assert.equal(archiveCalls[0].init.method, 'POST')
    assert.equal(archiveCalls[0].init.credentials, 'same-origin')
    assert.equal(archiveCalls[0].init.cache, 'no-store')
    assert.equal(ack().disabled, true, 'pending acknowledge disables the button')
    await click(ack())
    await settle()
    assert.equal(archiveCalls.length, 1, 'pending acknowledge ignores repeated clicks')
    assert.deepEqual(chatCalls, [], 'acknowledge never opens Agent chat')

    archiveMode = 'fail'
    await React.act(async () => {
      archivePending.resolve(jsonResponse({ ok: false, error: 'Archive refused' }))
      await new Promise(resolve => setTimeout(resolve, 0))
    })
    await settle(10)
    assert.equal(ack().disabled, false, 'failure restores the acknowledge button')
    const error = document.body.querySelector('.bt-tcd-error')
    assert.ok(error)
    assert.equal(error.getAttribute('role'), 'alert')
    assert.ok(error.textContent.includes('Archive refused'))
    assert.equal(archived, false)

    archiveMode = 'ok'
    const readsBefore = boardReads.length
    await click(ack())
    await settle(20)
    assert.equal(archiveCalls.length, 2)
    assert.equal(boardReads.length, readsBefore + 1, 'archive success refreshes Board tasks')
    assert.equal(document.body.querySelector('.bt-tcd-error'), null)
    assert.deepEqual(rowIds(), ['202'], 'archived task leaves the claimed/completed tab')
    await click(moreButton())
    const archivedItem = menuItems().find(el => el.getAttribute('data-tab') === 'archived')
    assert.ok(archivedItem)
    assert.equal(archivedItem.querySelector('.bt-menu-hint')?.textContent, '1')
    await click(archivedItem)
    await settle()
    assert.equal(body().getAttribute('data-group'), 'archived')
    assert.deepEqual(rowIds(), ['201'])
    const archivedRow = row('201')
    assert.equal(archivedRow.querySelector('.bt-tcd-state')?.textContent, 'Archived')
    assert.equal(archivedRow.querySelector('.bt-tcd-ack'), null, 'archived rows do not acknowledge again')
    assert.ok(archivedRow.querySelector('.bt-tcd-details'))
    assert.deepEqual(chatCalls, [])
  } finally {
    await view.unmount()
  }
})

test('task chain dock renders one big-task container with parent-only, canceled and needs children', async () => {
  resetHarness()
  const timelineCalls = []
  const actions = {
    openTaskTimeline: (taskId, sessionId) => timelineCalls.push([taskId, sessionId]),
    openAgentChat: () => {},
  }
  const roster = { bots: [{ id: 'bot-chief', name: 'Chief' }] }
  const view = await mountDock({ actions, sessionId: 'sess-h', roster }, async () => jsonResponse({
    tasks: [
      boardRow('500', { state: 'claimed', title: 'Big task', for: 'local:user:konghayao+Chief' }, { createdAt: '2026-12-24T00:00:01.000Z' }),
      boardRow('501', { state: 'ready', title: 'Parent-only child', parent: '500' }, { createdAt: '2026-12-24T00:00:02.000Z' }),
      boardRow('502', { state: 'claimed', title: 'Grandchild', parent: '501' }, { createdAt: '2026-12-24T00:00:03.000Z' }),
      boardRow('503', { state: 'canceled', title: 'Canceled child', parent: '500' }, { createdAt: '2026-12-24T00:00:04.000Z' }),
      boardRow('504', { state: 'ready', title: 'Needs child', parent: '501', needs: ['500'] }, { createdAt: '2026-12-24T00:00:05.000Z' }),
      boardRow('600', { state: 'ready', title: 'Standalone root' }, { createdAt: '2026-12-24T00:00:06.000Z' }),
    ],
    cursor: null,
  }))
  try {
    const row = id => document.body.querySelector(`[data-task-id="${id}"]`)
    const rootItem = document.body.querySelector('.bt-tcd-item-root')
    assert.ok(rootItem, 'the big task is wrapped in a root container')
    assert.equal(rootItem.getAttribute('data-root-task'), 'true')
    assert.equal(rootItem.getAttribute('data-root-id'), '500')
    assert.equal(rootItem.getAttribute('data-has-children'), 'true')
    assert.equal(row('500').getAttribute('data-root-task'), 'true')
    assert.equal(row('500').getAttribute('data-has-children'), 'true')
    assert.ok(row('500').querySelector('.bt-tcd-chat'), 'matched root keeps Agent Chat')
    assert.equal(rootItem.querySelector('[data-task-id="503"]') !== null, true, 'canceled child stays inside the big-task container')
    assert.deepEqual(
      ['501', '502', '503', '504'].map(id => [id, row(id).getAttribute('data-depth'), row(id).getAttribute('data-parent-id'), row(id).getAttribute('data-parent-task')]),
      [
        ['501', '1', '500', '500'],
        ['502', '2', '501', '501'],
        ['503', '1', '500', '500'],
        ['504', '2', '501', '501'],
      ],
    )
    assert.equal(row('501').querySelector('.bt-tcd-needs'), null, 'parent-only child has no needs label')
    assert.equal(row('504').querySelector('.bt-tcd-needs')?.textContent, 'Needs: #500')
    assert.equal(row('503').getAttribute('data-state'), 'canceled')
    assert.equal(row('503').querySelector('.bt-tcd-state')?.textContent, 'Canceled')
    assert.equal(row('503').querySelector('.bt-tcd-state')?.getAttribute('data-state'), 'canceled')
    assert.deepEqual(rowIds(), ['500', '501', '502', '504', '503'])
    assert.equal(tabOf('claimed')?.querySelector('.bt-tcd-tab-count')?.textContent, '1', 'the claimed tab counts the big-task root once')
    const group = groupedTaskChains([
      boardRow('500', { state: 'claimed' }, { createdAt: '2026-12-24T00:00:01.000Z' }),
      boardRow('503', { state: 'canceled', parent: '500' }, { createdAt: '2026-12-24T00:00:02.000Z' }),
    ])
    assert.equal(group.find(item => item.key === 'canceled').chains.length, 0, 'canceled child does not become its own group')
    assert.deepEqual(Array.from(group.find(item => item.key === 'claimed').chains, item => item.rootId), ['500'])
    assert.equal(group.find(item => item.key === 'claimed').chains[0].items.some(item => item.id === '503'), true)

    // Clicking root or any descendant opens the timeline with that clicked task id.
    await click(row('502').querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.deepEqual(timelineCalls, [['502', 'sess-h']])
    await click(row('503').querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.deepEqual(timelineCalls.at(-1), ['503', 'sess-h'])
    await click(row('500').querySelector('.bt-tcd-row-hit'))
    await settle()
    assert.deepEqual(timelineCalls.at(-1), ['500', 'sess-h'])

    // Details children follow the parent hierarchy, and needs remains visible.
    await click(row('500').querySelector('.bt-tcd-details'))
    await settle()
    assert.equal(dialogTitle(), 'Task #500: Big task')
    assert.deepEqual(Array.from(dialogRoot().querySelectorAll('.bt-tchain-link'), el => el.textContent), ['#501', '#503', '#504'])
    await click(dialogRoot().querySelector('.bt-ui-dialog-close'))
    await settle()
    await click(row('504').querySelector('.bt-tcd-details'))
    await settle()
    assert.equal(dialogTitle(), 'Task #504: Needs child')
    assert.deepEqual(Array.from(dialogRoot().querySelectorAll('.bt-tchain-link'), el => el.textContent), ['#500'])
    await click(dialogRoot().querySelector('.bt-ui-dialog-close'))
    await settle()

    const css = TASK_CHAIN_DOCK_CSS
    assert.match(css, /\.bt-tcd-item-root\{min-width:0\}/)
    assert.doesNotMatch(css, /\.bt-tcd-item-root\{[^}]*(?:border|background|border-radius|box-shadow|overflow)/, 'root items stay flat and transparent')
    assert.doesNotMatch(css, /\.bt-tcd-item-root\[data-has-children=true\]\{/, 'no accent frame on root items')
    assert.doesNotMatch(css, /\.bt-tcd-list>\.bt-tcd-item-root\[data-has-children=true\]/, 'no root inner separator')
    assert.match(css, /\.bt-tcd-children\{[^}]*border-left:\.5px solid var\(--bt-line\)/, 'neutral tree line remains')
    assert.match(css, /\.bt-tcd-item-root>\.bt-tcd-row \.bt-tcd-row-title\{font-weight:600\}/)
    assert.match(css, /\.bt-tcd-state\[data-state=canceled\]\{[^}]*var\(--bt-ink-3\)/)
  } finally {
    await view.unmount()
  }
})
