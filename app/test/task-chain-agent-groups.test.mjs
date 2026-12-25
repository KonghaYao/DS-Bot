// Task chain Side App status-only view: no status/agent toggle or Agent chat buttons,
// compact single-line task rows, and active claimed agents rendered as list items under
// each big-task root alongside subtasks.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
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
    contents: "export { BoardTasksView } from '../ds-bot/src/client/board-tasks-app.js'\nexport { requestTaskChainFocus, peekTaskChainFocus, resetTaskChainFocusForTests } from '../ds-bot/src/client/task-chain-focus.js'\n",
    resolveDir: APP,
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  nodePaths: [fileURLToPath(new URL('../node_modules', import.meta.url))],
  external: ['react', 'react-dom', 'react-dom/client'],
  plugins: [{
    name: 'agent-groups-stubs',
    setup(bundler) {
      bundler.onResolve({ filter: /dsh-primitives\.js$/ }, () => ({ path: 'dsh-primitives', namespace: 'agent-groups-stub' }))
      bundler.onLoad({ filter: /.*/, namespace: 'agent-groups-stub' }, () => ({
        contents: `import { createElement as h } from 'react'\nexport const writeClipboard = async () => true\nexport const MarkdownText = ({ text }) => h('div', { className: 'md_markdown bt-md', 'data-markdown-text': text }, text)`,
        resolveDir: APP,
        loader: 'js',
      }))
    },
  }],
})

const dom = installMiniDom()
const { document, window } = dom
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
window.innerWidth = 1280
window.innerHeight = 800
window.requestAnimationFrame = cb => { cb(); return 1 }
window.cancelAnimationFrame = () => {}
document.hidden = false
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const storage = new Map()
const localStorageStub = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => { storage.set(key, String(value)) },
  removeItem: key => { storage.delete(key) },
}
window.localStorage = localStorageStub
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
const { BoardTasksView, requestTaskChainFocus, peekTaskChainFocus, resetTaskChainFocusForTests } = sandbox.module.exports

const settle = async (ms = 0) => {
  await React.act(async () => { await new Promise(resolve => setTimeout(resolve, ms)) })
}
const reactProps = (el) => {
  const key = Object.keys(el).find(name => name.startsWith('__reactProps$'))
  return key ? el[key] : {}
}
const clickEl = async (el) => {
  assert.ok(el, 'expected element to click')
  await React.act(async () => {
    reactProps(el).onClick?.({ preventDefault() {}, stopPropagation() {}, currentTarget: el, target: el })
  })
}
const plain = value => JSON.parse(JSON.stringify(value))
const jsonResponse = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => data })
const routeBoardFetch = (board) => async (url, init = {}) => {
  if (String(url).startsWith('api/rs-board.read')) return jsonResponse(typeof board === 'function' ? board() : board)
  let body = null
  try { body = JSON.parse(init?.body ?? 'null') } catch { body = null }
  if (body?.endpoint === 'chat-map-board-todos') return jsonResponse({ ok: true, value: { todos: [] } })
  throw new Error(`unexpected fetch: ${String(url)}`)
}
const mountBoard = async (props) => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = ReactDOMClient.createRoot(host)
  await React.act(async () => { root.render(React.createElement(BoardTasksView, props)) })
  await settle(10)
  return {
    host,
    async rerender(next) {
      await React.act(async () => { root.render(React.createElement(BoardTasksView, next)) })
      await settle(10)
    },
    async unmount() {
      await React.act(async () => { root.unmount() })
      host.remove()
    },
  }
}
const makeStore = (initial) => {
  let value = initial
  const listeners = new Set()
  return {
    get: () => value,
    set(next) {
      value = next
      for (const fn of [...listeners]) fn()
    },
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}
const boardRow = (id, task, message = {}) => ({
  message: {
    id,
    text: `Task ${id} title\nBody for ${id}`,
    channel: 'dsh/DS-Bot',
    createdAt: '2026-12-24T02:00:00.000Z',
    author: { name: 'lead' },
    labels: { area: 'ui' },
    task,
    ...message,
  },
  replies: 0,
  last: null,
})


const sourceOf = relative => readFileSync(join(APP, relative), 'utf8')

test('task chain keeps status-only view, compact two-line CSS, state-colored ids and no chat/reply/status-dot chrome', () => {
  const boardApp = sourceOf('../ds-bot/src/client/board-tasks-app.js')
  assert.doesNotMatch(boardApp, /groupTasksByAgent|Segmented|By status|By agent|Group tasks by/)
  assert.doesNotMatch(boardApp, /chatButtonFor|openAssigneeFor|bt-tchain-chat|chatButton/)
  assert.doesNotMatch(boardApp, /renderAgentRow|agentSections|collapsedAgents|groupMode|bt-tchain-agent/)
  assert.doesNotMatch(boardApp, /activeAgentsFor|renderLiveItem|bt-tchain-live-node|bt-tchain-row-live/)
  assert.doesNotMatch(boardApp, /bt-tchain-state|bt-tchain-replies/)
  assert.equal((boardApp.match(/bt-tchain-dot/g) ?? []).length, 1, 'only the dialog badge keeps a dot')
  assert.match(boardApp, /const liveStatusForNode = \(node\) => \{/)
  assert.match(boardApp, /if \(!isClaimedState\(node\?\.state\)\) return null/)
  assert.match(boardApp, /if \(!status\.bot \|\| status\.botId === null\) return null/)
  assert.match(boardApp, /const hasWork = workEntry !== undefined && workEntry !== null/)
  assert.match(boardApp, /if \(!hasWork && !hasActivity\) return null/)
  assert.match(boardApp, /className: 'bt-tchain-sub'/)
  assert.match(boardApp, /className: 'bt-tchain-live'/)
  assert.match(boardApp, /const flattenDescendants = \(treeNode, out = \[\]\) => \{/)
  assert.match(boardApp, /descendants\.map\(renderSubtaskBranch\)/)
  assert.doesNotMatch(boardApp, /followingLabel|bt-tchain-following|1 following task|\{count\} following tasks/, 'no following-task badge logic remains')
  assert.equal((boardApp.match(/className: 'bt-tchain-items'/g) ?? []).length, 1, 'only the root renders a descendant list')
  assert.doesNotMatch(boardApp, /renderTreeBranch\(child|chainTree\.parentOf/, 'no nested lists and no deep-ancestor collapse walks')
  assert.match(boardApp, /className: 'bt-tchain-id',\n      'data-state': stateKey,\n      title: stateLabel,/)
  assert.match(boardApp, /const lineOne = h\('span', \{ className: 'bt-tchain-row-head' \},\n    h\('span', \{ className: 'bt-cmap-row-title bt-tchain-title' \}, title\)\)/, 'title line carries the title alone; id lives in the right-end trail')
  assert.match(boardApp, /const trail = h\('div', \{ className: 'bt-tchain-row-trail' \},\n    actionsNode,\n    h\('span', \{[\s\S]*?className: 'bt-tchain-id'[\s\S]*?\}, `#\$\{node\.id\}`\)\)/, 'trail renders actions before the task id')
  assert.match(boardApp, /\)\)\),\n  trail,\n  judgment\)/, 'row renders chevron, hit, trail, then judgment')
  assert.match(boardApp, /title: \[fullText, stateLabel, needsLabel, todoLabel, missingLabel/)
  assert.match(boardApp, /const actionsNode = root && isCompleted && typeof onAcknowledge === 'function'/)
  assert.match(boardApp, /className: 'bt-icon-btn bt-tchain-ack'/)
  assert.match(boardApp, /const agentCheck = \(\) => h\('span', \{ className: 'bt-name-check', title: t\('Completed'\), 'aria-hidden': true \}, h\(CheckIcon\)\)/)
  assert.match(boardApp, /const assigneeMark = assignee !== '' \? \(isCompleted \? agentCheck\(\) : agentAvatar\(assignee, roster\)\) : null/)
  assert.equal((boardApp.match(/\.\.\.\(assigneeMark \? \[assigneeMark\] : \[\]\), `@\$\{assignee\}`/g) ?? []).length, 2, 'root and subtask assignees render avatar/check before the name')
  assert.doesNotMatch(boardApp, /agentAvatar\(assignee, roster\), `@\$\{assignee\}`/, 'no avatar-after-name render remains')
  assert.doesNotMatch(boardApp, /`@\$\{assignee\}`, isCompleted/, 'no completed-check-after-name render remains')
  assert.doesNotMatch(boardApp, /replyLabel !== '' \? h\('span'/)

  const css = sourceOf('../ds-bot/src/client/side-app-styles.js')
  assert.equal(css.includes('.bt-tchain-following'), false, 'the following-task badge style is gone')
  assert.doesNotMatch(css, /bt-tchain-chat|bt-tchain-seg|bt-tchain-agent|bt-tchain-bigtask|bt-tchain-parenttask|bt-tchain-row-live|bt-tchain-live-node|bt-tchain-live-item|bt-tchain-state|bt-tchain-replies/)
  assert.equal((css.match(/\.bt-tchain-items\{/g) ?? []).length, 1, 'one indentation and tree-line layer remains')
  const chainCss = css.slice(css.indexOf('.bt-tchain-root{'), css.indexOf('.bt-tchain-judgment{'))
  assert.doesNotMatch(chainCss, /\.bt-tchain-items[^{]*\.bt-tchain-items|data-flattened|data-depth/, 'no nested or depth-based indentation rules')
  const chainRule = /\.bt-tchain-chain\{([^}]*)\}/.exec(css)
  assert.ok(chainRule)
  assert.match(chainRule[1], /\.5px solid color-mix\(in srgb,var\(--bt-ink\) 20%,transparent\)/, 'every big task has a deeper neutral hairline divider above it')
  assert.doesNotMatch(chainRule[1], /var\(--bt-line\)/, 'the divider no longer uses the faint base line token')
  assert.match(chainRule[1], /padding-top:10px/, 'the divider clears the big-task row')
  assert.doesNotMatch(chainRule[1], /border-(?!top)|background|border-radius|box-shadow/, 'the divider stays a hairline without card chrome')
  assert.doesNotMatch(chainRule[1], /var\(--bt-(?:accent|warn|danger|green|star)\)/, 'the divider is neutral, not accent/colored')
  assert.doesNotMatch(chainRule[1], /margin-left|margin-right|padding-left|padding-right/, 'the divider spans the scroll content width, not the tree indent')
  const itemsRule = /\.bt-tchain-items\{([^}]*)\}/.exec(css)
  assert.ok(itemsRule)
  assert.match(itemsRule[1], /border-left:\.5px solid color-mix\(in srgb,var\(--bt-ink\) 20%,transparent\)/, 'the tree line uses the deeper neutral color')
  assert.doesNotMatch(itemsRule[1], /var\(--bt-line\)|var\(--bt-(?:accent|warn|danger|green|star)\)/, 'the tree line stays neutral and darker than the base line')
  const branchRule = /\.bt-tchain-items>\.bt-tchain-node::before\{([^}]*)\}/.exec(css)
  assert.ok(branchRule)
  assert.match(branchRule[1], /background:color-mix\(in srgb,var\(--bt-ink\) 20%,transparent\)/, 'the branch line uses the deeper neutral color')
  assert.match(branchRule[1], /height:\.5px/)
  assert.doesNotMatch(branchRule[1], /var\(--bt-line\)|var\(--bt-(?:accent|warn|danger|green|star)\)/, 'the branch line stays neutral and darker than the base line')
  assert.equal(/\.bt-tchain-row\[data-state=[^\]]+\] \.bt-tchain-dot/.test(css), false)
  assert.match(css, /\.bt-tchain-row\[data-state=claimed\] \.bt-tchain-id\{color:color-mix\(in srgb,var\(--bt-star\) 58%,var\(--bt-ink\)\)\}/)
  assert.match(css, /\.bt-tchain-row\[data-state=completed\] \.bt-tchain-id\{color:color-mix\(in srgb,var\(--bt-green\) 58%,var\(--bt-ink\)\)\}/)
  assert.match(css, /\.bt-tchain-row\[data-state=canceled\] \.bt-tchain-id\{color:var\(--bt-ink-3\)\}/)
  const idRule = /(?:^|\n)\.bt-tchain-id\{([^}]*)\}/.exec(css)
  assert.ok(idRule)
  assert.match(idRule[1], /flex:none/)
  assert.match(idRule[1], /display:inline-flex/)
  assert.match(idRule[1], /color:var\(--bt-tag-ink\)/)
  assert.match(idRule[1], /font-family:var\(--bt-mono\)/)
  assert.match(idRule[1], /font-size:10\.5px/)
  assert.match(idRule[1], /line-height:16px/)
  assert.match(idRule[1], /font-variant-numeric:tabular-nums/)
  assert.match(idRule[1], /white-space:nowrap/)
  assert.doesNotMatch(idRule[1], /(?:^|;)(?:background|height|padding|border-radius|border)(?:-|:)/, 'task ids carry no badge background, height, padding, radius or border')
  const assigneeRule = /\.bt-tchain-assignee\{([^}]*)\}/.exec(css)
  assert.ok(assigneeRule, 'assignee name rule exists')
  assert.match(assigneeRule[1], /flex:none/, 'assignee names never shrink')
  assert.match(assigneeRule[1], /white-space:nowrap/)
  assert.doesNotMatch(assigneeRule[1], /max-width|overflow|text-overflow|ellipsis/, 'assignee names are never clipped or ellipsized')
  const checkRule = /\.bt-name-check\{([^}]*)\}/.exec(css)
  assert.ok(checkRule, 'completed check icon rule exists')
  assert.match(checkRule[1], /color:var\(--bt-green\)/, 'completed check icon is green')
  assert.doesNotMatch(checkRule[1], /background|box-shadow|border-radius|border:/, 'completed check has no circular background or ring')
  assert.doesNotMatch(css, /\.bt-name-ava\.bt-name-check/, 'completed check no longer reuses the avatar circle')
  assert.match(css, /\.bt-name-check>svg\{display:block;flex:none\}/, 'check icon renders inline without a badge shell')
  assert.match(css, /\.bt-tchain-live\{[^}]*flex:1 1 auto;min-width:0/, 'following live phrase keeps shrinking with ellipsis')

  const rootHitRule = /\.bt-tchain-row\[data-root-task=true\] \.bt-cmap-row-hit\{([^}]*)\}/.exec(css)
  assert.ok(rootHitRule)
  assert.match(rootHitRule[1], /white-space:normal/)
  assert.match(rootHitRule[1], /overflow:visible/)
  const rootTitleRule = /\.bt-tchain-row\[data-root-task=true\] \.bt-tchain-title\{([^}]*)\}/.exec(css)
  assert.ok(rootTitleRule)
  assert.match(rootTitleRule[1], /font-weight:600/)
  assert.match(rootTitleRule[1], /font-size:14px/)
  assert.match(rootTitleRule[1], /line-height:20px/)
  assert.doesNotMatch(rootTitleRule[1], /white-space:normal|overflow:visible|overflow-wrap:anywhere/, 'root title stays single-line')
  assert.match(css, /\.bt-tchain-root\[data-has-children=true\]>\.bt-tchain-node-root>\.bt-tchain-root-body \.bt-tchain-title\{font-weight:600\}/)

  const subHitRule = /\.bt-tchain-row:not\(\[data-root-task=true\]\) \.bt-cmap-row-hit\{([^}]*)\}/.exec(css)
  assert.ok(subHitRule)
  assert.match(subHitRule[1], /overflow:hidden/)
  const subHeadRule = /\.bt-tchain-row:not\(\[data-root-task=true\]\) \.bt-tchain-row-head\{([^}]*)\}/.exec(css)
  assert.ok(subHeadRule)
  assert.match(subHeadRule[1], /white-space:nowrap/)
  assert.match(subHeadRule[1], /overflow:hidden/)
  const titleRule = /(?:^|\n)\.bt-tchain-title\{([^}]*)\}/.exec(css)
  assert.ok(titleRule)
  assert.match(titleRule[1], /font-weight:400/)
  assert.match(titleRule[1], /flex:1 1 0/)
  assert.match(titleRule[1], /min-width:0/)
  assert.match(titleRule[1], /overflow:hidden/)
  assert.match(titleRule[1], /white-space:nowrap/)
  assert.match(titleRule[1], /text-overflow:ellipsis/)
  const headRule = /(?:^|\n)\.bt-tchain-row-head\{([^}]*)\}/.exec(css)
  assert.ok(headRule)
  assert.match(headRule[1], /display:flex/)
  assert.match(headRule[1], /align-items:center/)
  assert.match(headRule[1], /flex-wrap:nowrap/)
  assert.match(css, /\.bt-tchain-id\{flex:none;display:inline-flex;align-items:center;color:var\(--bt-tag-ink\);font-family:var\(--bt-mono\);font-size:10\.5px;line-height:16px;font-variant-numeric:tabular-nums;white-space:nowrap;cursor:pointer\}/)
  const trailRule = /\.bt-tchain-row-trail\{([^}]*)\}/.exec(css)
  assert.ok(trailRule)
  assert.match(trailRule[1], /grid-column:3/)
  assert.match(trailRule[1], /grid-row:1/)
  assert.match(trailRule[1], /display:flex/)
  assert.match(trailRule[1], /align-items:center/)
  assert.match(trailRule[1], /justify-content:flex-end/)
  assert.match(trailRule[1], /min-width:0/)
  assert.match(css, /\.bt-tchain-row\[data-root-task=true\]>\.bt-tchain-row-trail\{padding-top:6px\}/)
  assert.equal(css.includes('.bt-tchain-row[data-state=canceled]>.bt-tchain-row-hit .bt-tchain-id'), false, 'canceled id selector follows the id out of the row hit')
  const subRule = /\.bt-tchain-sub\{([^}]*)\}/.exec(css)
  assert.ok(subRule)
  assert.match(subRule[1], /display:flex/)
  assert.match(subRule[1], /white-space:nowrap/)
  assert.match(subRule[1], /overflow:hidden/)
  assert.doesNotMatch(subRule[1], /border|background|box-shadow|border-radius/, 'second line adds no card shell')
  assert.match(css, /\.bt-tchain-live-phrase\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)
  assert.match(css, /\.bt-tchain-live-time\{[^}]*white-space:nowrap/)
  assert.match(css, /\.bt-tchain-row-actions \.bt-tchain-ack\{box-sizing:border-box;width:22px;height:22px;padding:0;border-radius:6px;flex:none\}/)
  const rowCss = css.slice(css.indexOf('.bt-tchain-row{'), css.indexOf('.bt-tchain-judgment{'))
  assert.doesNotMatch(rowCss, /#[0-9a-f]{3,8}\b|rgba?\(|!important/iu, 'task rows use --bt-* tokens only')
  const liveCss = css.slice(css.indexOf('.bt-tchain-live{'), css.indexOf('.bt-tchain-dialog .bt-ui-dialog-head'))
  assert.doesNotMatch(liveCss, /#[0-9a-f]{3,8}\b|rgba?\(|!important/iu, 'inline live CSS uses --bt-* tokens only')
  assert.match(boardApp, /liveIndicatorNode\(live\)/, 'task chain live row renders the shared indicator helper')
  const liveSpinRule = /(?:^|\n)\.bt-live-spin\{([^}]*)\}/.exec(css)
  assert.ok(liveSpinRule, 'shared live indicator rule exists')
  assert.match(liveSpinRule[1], /width:10px;height:10px/)
  assert.match(liveSpinRule[1], /border-radius:50%/)
  assert.match(liveSpinRule[1], /border:1\.5px solid color-mix\(in srgb,var\(--bt-accent\) 28%,transparent\)/)
  assert.match(liveSpinRule[1], /border-top-color:var\(--bt-accent\)/)
  assert.match(liveSpinRule[1], /animation:bt-live-spin \.9s linear infinite/)
  assert.match(css, /@keyframes bt-live-spin\{to\{transform:rotate\(360deg\)\}\}/)
  assert.match(css, /@keyframes bt-live-pulse\{/)
  const alertSpin = /\.bt-live-spin\[data-live-state=alert\]\{([^}]*)\}/.exec(css)
  assert.ok(alertSpin)
  assert.match(alertSpin[1], /var\(--bt-warn\)/)
  assert.match(alertSpin[1], /animation:bt-live-pulse/)
  const waitingSpin = /\.bt-live-spin\[data-live-state=waiting\]\{([^}]*)\}/.exec(css)
  assert.ok(waitingSpin)
  assert.match(waitingSpin[1], /var\(--bt-accent\)/)
  assert.match(waitingSpin[1], /animation:bt-live-pulse/)
  assert.match(css, /\.bt-tchain-live\[data-live-state=working\] \.bt-tchain-live-phrase,\.bt-timeline-live-state\[data-status=working\] \.bt-timeline-live-phrase\{font-weight:500\}/)
  const workingShimmer = /\.bt-tchain-live\[data-live-state=working\] \.bt-shimmer,[^{]*\{([^}]*)\}/.exec(css)
  assert.ok(workingShimmer, 'working shimmer accent override exists')
  assert.match(workingShimmer[1], /--bt-shimmer-base:color-mix\(in srgb,var\(--bt-accent\) 45%,transparent\)/)
  assert.match(workingShimmer[1], /background-image:linear-gradient\(90deg,var\(--bt-shimmer-base\) 0%,[^}]*var\(--bt-accent\)/)
  assert.match(workingShimmer[1], /background-size:200% 100%/)
  const waitingShimmer = /\.bt-tchain-live\[data-live-state=waiting\] \.bt-shimmer,[^{]*\{([^}]*)\}/.exec(css)
  assert.ok(waitingShimmer, 'waiting shimmer accent override exists')
  assert.match(waitingShimmer[1], /var\(--bt-accent\)/)
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{[\s\S]*?\.bt-live-spin,\.bt-live-spin\[data-live-state\]\{animation:none\}[\s\S]*?\.bt-tchain-live\[data-live-state=working\] \.bt-shimmer[^{]*\{animation:none;background:none;color:var\(--bt-accent\);will-change:auto\}/, 'reduced motion keeps a static indicator and readable accent phrase')
  assert.match(css, /body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-live-spin,body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-live-spin\[data-live-state\]\{animation:none\}/, 'effects=reduced/off disables the live indicator animation')
  assert.match(css, /body:is\(\[data-bt-effects=reduced\],\[data-bt-effects=off\]\) \.bt-tchain-live\[data-live-state=working\] \.bt-shimmer[^{]*\{animation:none;background:none;color:var\(--bt-accent\);will-change:auto\}/, 'effects=reduced/off restores readable accent phrasing')
  assert.match(css, /\.bt-tchain-live-time\{[^}]*color:var\(--bt-ink-3\)/, 'elapsed time stays neutral')
})

test('the desktop build keeps the status-only task chain in a lazy chunk and within the eager JS budget', () => {
  const distIndex = join(APP, 'ui/dist/index.html')
  if (!existsSync(distIndex)) return
  const html = readFileSync(distIndex, 'utf8')
  const eagerJs = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.js)"/g)].map(match => match[1])
  let total = 0
  for (const file of eagerJs) {
    total += statSync(join(APP, 'ui/dist', file)).size
    const source = readFileSync(join(APP, 'ui/dist', file), 'utf8')
    assert.doesNotMatch(source, /bt-tchain-live|bt-tchain-sub|bt-tchain-agent|groupTasksByAgent|bt-tchain-row-live/, `${file} must not bundle the Task chain view eagerly`)
  }
  assert.ok(total < 1_382_400, `eager JS budget regression: ${total} B`)
  const assetDir = join(APP, 'ui/dist/assets')
  const jsAssets = readdirSync(assetDir).filter(file => file.endsWith('.js'))
  const boardChunk = jsAssets.find(file => {
    const source = readFileSync(join(assetDir, file), 'utf8')
    return source.includes('bt-tchain-sub') && source.includes('bt-tchain-live-phrase') && source.includes('Task chain')
  })
  assert.ok(boardChunk, 'a lazy chunk must carry the Task chain status view')
  assert.equal(eagerJs.includes(`assets/${boardChunk}`), false, 'Task chain chunk is not eager')
  assert.doesNotMatch(readFileSync(join(assetDir, boardChunk), 'utf8'), /bt-tchain-agent-head|bt-tchain-seg|By agent|bt-tchain-live-node/)
})

test('BoardTasksView renders subtask two-line rows with inline live status, state-colored ids and multiline roots', async () => {
  for (const host of Array.from(document.body.children)) host.remove()
  fetchCalls = []
  intervals.length = 0
  nextIntervalId = 1
  document.hidden = false
  storage.clear()
  const now = Date.now()
  const workStore = makeStore({
    bots: {
      chief: { since: now - 4000, tool: 'read', target: 'foo.ts' },
      coder: { since: now - 2000, tool: 'bash' },
    },
  })
  const activityStore = makeStore({ chief: 'working', coder: 'working' })
  const useWork = selector => React.useSyncExternalStore(workStore.subscribe, () => selector(workStore.get()))
  const useActivity = selector => React.useSyncExternalStore(activityStore.subscribe, () => selector(activityStore.get()))
  const roster = {
    bots: [
      { id: 'chief', name: 'Chief', role: 'CEO', avatar: { image: 'data:image/png;base64,fenix' } },
      { id: 'coder', name: 'Coder UI', role: 'Frontend' },
      { id: 'writer', name: 'Writer', role: 'Docs' },
    ],
  }
  let board = {
    tasks: [
      boardRow('1000', { state: 'claimed', title: 'Big task', for: 'local:user:k+Chief' }),
      boardRow('1001', { state: 'claimed', title: 'UI child', parent: '1000', for: 'local:user:k+Coder UI' }),
      boardRow('1002', { state: 'ready', title: 'Ready child', parent: '1000', for: 'local:user:k+Coder UI' }),
      boardRow('1003', { state: 'completed', title: 'Done child', parent: '1000', for: 'local:user:k+Writer' }),
      boardRow('1006', { state: 'completed', title: 'Deep done child', parent: '1003', for: 'local:user:k+Writer' }),
      boardRow('1004', { state: 'blocked', title: 'Blocked child', parent: '1000', for: 'local:user:k+Chief' }),
      boardRow('1005', { state: 'claimed', title: 'Unassigned child', parent: '1000' }),
      boardRow('1100', { state: 'claimed', title: 'Unassigned big' }),
      boardRow('1200', { state: 'claimed', title: 'Unmatched big', for: 'local:user:k+Ghost' }),
    ],
    cursor: null,
  }
  const archiveCalls = []
  fetchImpl = async (url, init = {}) => {
    if (String(url) === 'api/rs-board.archive') {
      archiveCalls.push(JSON.parse(init.body ?? '{}'))
      return jsonResponse({ ok: true })
    }
    return routeBoardFetch(() => board)(url, init)
  }
  const timelineCalls = []
  const chatCalls = []
  const actions = {
    openTaskTimeline: (taskId, sessionId) => timelineCalls.push([taskId, sessionId]),
    openAgentChat: (botId, sessionId) => chatCalls.push([botId, sessionId]),
  }
  const view = await mountBoard({
    visible: true,
    actions,
    roster,
    sessionId: 'sess-live',
    useWork,
    useActivity,
  })

  // Status-only view, no Agent chat, no active-agent list items, no reply/status-dot chrome.
  assert.equal(document.querySelector('.bt-tchain-seg'), null)
  assert.equal(document.querySelector('.bt-tchain-agent-group'), null)
  assert.equal(document.body.textContent.includes('By agent'), false)
  assert.equal(document.body.textContent.includes('By status'), false)
  assert.equal(document.querySelectorAll('.bt-tchain-chat').length, 0)
  assert.equal(document.querySelectorAll('.bt-tchain-live-node').length, 0)
  assert.equal(document.querySelectorAll('.bt-tchain-row-live').length, 0)
  assert.equal(document.querySelectorAll('.bt-tchain-replies').length, 0)
  assert.equal(document.querySelectorAll('.bt-tchain-state').length, 0)
  assert.equal(document.querySelectorAll('.bt-tchain-dot').length, 0)
  const rowButtons = Array.from(document.querySelectorAll('.bt-tchain-row')).flatMap(row => Array.from(row.querySelectorAll('button')))
  assert.equal(rowButtons.some(button => button.textContent.includes('Agent chat')), false)
  assert.equal(rowButtons.every(button => {
    const label = button.getAttribute('aria-label') ?? ''
    return label.startsWith('Task ') || ['Collapse task list', 'Expand task list', 'Acknowledge'].includes(label)
  }), true)

  const rows = () => Array.from(document.body.querySelectorAll('.bt-tchain-row'))
  const rowOf = id => rows().find(row => row.getAttribute('data-task-id') === id)
  const section = rootId => Array.from(document.body.querySelectorAll('.bt-tchain-chain')).find(el => el.getAttribute('data-root-id') === rootId)
  const hitOf = id => rowOf(id).querySelector('.bt-tchain-row-hit')
  const trailOf = id => rowOf(id).querySelector('.bt-tchain-row-trail')
  const linesOf = id => Array.from(hitOf(id).children)
  const subOf = id => rowOf(id).querySelector('.bt-tchain-sub')
  const liveOf = id => rowOf(id).querySelector('.bt-tchain-live')
  // The assignee text stays its own text node and the avatar follows it as an element child.
  const assigneeText = el => Array.from(el.childNodes).filter(node => node.nodeType === 3).map(node => node.textContent).join('')
  const nodeOrder = el => Array.from(el.childNodes)
    .filter(node => node.nodeType === 3 || node.classList?.contains('bt-name-ava') || node.classList?.contains('bt-name-check'))
    .map(node => (node.nodeType === 3 ? `text:${node.textContent}` : node.classList.contains('bt-name-check') ? 'check' : 'avatar'))
  const assigneeOf = id => subOf(id).querySelector('.bt-tchain-assignee')

  // Root rows allow multiline and never show live status or an independent active row.
  assert.equal(rowOf('1000').getAttribute('data-root-task'), 'true')
  assert.equal(rowOf('1000').querySelectorAll('.bt-tchain-meta').length, 1)
  assert.equal(rowOf('1000').querySelectorAll('.bt-tchain-following').length, 0, 'root rows render no following-task badge')
  assert.equal(hitOf('1000').textContent.includes('following task'), false)
  assert.equal(hitOf('1000').getAttribute('aria-label').includes('following task'), false)
  assert.equal(hitOf('1000').getAttribute('title').includes('following task'), false)
  assert.ok(rowOf('1000').querySelector('.bt-tchain-meta').textContent.includes('Chief'), 'root meta keeps its assignee')
  assert.equal(rowOf('1000').querySelector('.bt-name-ava') !== null, true, 'root meta keeps its inline avatar')
  assert.equal(rowOf('1000').querySelectorAll('.bt-tchain-sub').length, 0)
  assert.equal(rowOf('1000').querySelectorAll('.bt-tchain-live').length, 0)
  const rootHead1000 = hitOf('1000').querySelector('.bt-tchain-row-head')
  assert.equal(rootHead1000.children.length, 1, 'root first line carries the title alone')
  assert.equal(rootHead1000.children[0].classList.contains('bt-tchain-title'), true, 'root title stays on the left')
  assert.equal(hitOf('1000').querySelector('.bt-tchain-id'), null, 'root id moves out of the row button')
  assert.equal(rowOf('1000').querySelector('.bt-tchain-id').textContent, '#1000')
  assert.equal(rowOf('1000').querySelector('.bt-tchain-id').getAttribute('data-state'), 'claimed')
  assert.equal(hitOf('1000').querySelector('.bt-tchain-title').textContent, 'Big task')
  const rootTrail1000 = trailOf('1000')
  assert.ok(rootTrail1000, 'root row has a right-end trail for the id')
  assert.equal(rootTrail1000.children.length, 1, 'claimed root trail carries only the task id')
  assert.equal(rootTrail1000.children[0].classList.contains('bt-tchain-id'), true, 'root id stays rightmost without actions')
  assert.equal(rowOf('1000').querySelector('.bt-tchain-ack'), null, 'claimed root renders no acknowledge button')
  assert.ok(hitOf('1000').getAttribute('aria-label').includes('Claimed'))
  assert.ok(hitOf('1000').getAttribute('title').includes('Claimed'))
  assert.equal(rowOf('1100').querySelectorAll('.bt-tchain-sub').length, 0)
  assert.equal(rowOf('1100').querySelectorAll('.bt-tchain-live').length, 0)
  assert.equal(rowOf('1200').querySelectorAll('.bt-tchain-live').length, 0)

  // Claimed subtask: exactly two lines; line 1 title+id, line 2 @assignee + live tool message.
  assert.equal(linesOf('1001').length, 2)
  assert.equal(linesOf('1001')[0].classList.contains('bt-tchain-row-head'), true)
  assert.equal(linesOf('1001')[1].classList.contains('bt-tchain-sub'), true)
  assert.equal(hitOf('1001').querySelectorAll('.bt-tchain-row-head').length, 1)
  const head1001 = hitOf('1001').querySelector('.bt-tchain-row-head')
  assert.equal(head1001.children.length, 1, 'first line carries the title alone')
  assert.equal(head1001.children[0].classList.contains('bt-tchain-title'), true, 'subtask title stays on the left')
  assert.equal(hitOf('1001').querySelector('.bt-tchain-id'), null, 'subtask id moves out of the row button')
  assert.equal(rowOf('1001').querySelector('.bt-tchain-id').textContent, '#1001')
  assert.equal(rowOf('1001').querySelector('.bt-tchain-id').getAttribute('data-state'), 'claimed')
  assert.equal(head1001.querySelector('.bt-tchain-title').textContent, 'UI child')
  const subTrail1001 = trailOf('1001')
  assert.ok(subTrail1001, 'subtask row has a right-end trail for the id')
  assert.equal(subTrail1001.children.length, 1, 'subtask trail carries only the task id and no actions placeholder')
  assert.equal(subTrail1001.children[0].classList.contains('bt-tchain-id'), true, 'subtask id stays rightmost')
  assert.equal(rowOf('1001').querySelectorAll('.bt-tchain-state').length, 0)
  assert.equal(rowOf('1001').querySelectorAll('.bt-tchain-dot').length, 0)
  assert.equal(rowOf('1001').querySelectorAll('.bt-tchain-replies').length, 0)
  assert.equal(assigneeText(assigneeOf('1001')), '@Coder UI')
  assert.deepEqual(nodeOrder(assigneeOf('1001')), ['avatar', 'text:@Coder UI'], 'subtask avatar renders before the assignee name')
  const subAvatar = assigneeOf('1001').querySelector('.bt-name-ava')
  assert.ok(subAvatar, 'subtask assignee renders an inline avatar')
  assert.equal(subAvatar.getAttribute('aria-hidden'), 'true')
  assert.equal(subAvatar.getAttribute('title'), 'Coder UI')
  assert.equal(subAvatar.querySelector('.bt-mark').style.width, '15px')
  assert.equal(subAvatar.querySelector('.bt-mark-img'), null, 'character avatar keeps its svg mark')
  assert.ok(subAvatar.querySelector('svg'))
  assert.equal(subAvatar.querySelector('.bt-badge'), null, 'inline avatar has no state badge')
  const rootMeta = rowOf('1000').querySelector('.bt-tchain-meta')
  const rootAssignee = rootMeta.querySelector('.bt-tchain-assignee')
  assert.deepEqual(nodeOrder(rootAssignee), ['avatar', 'text:@Chief'], 'root avatar renders before the assignee name')
  const rootAvatar = rootAssignee.querySelector('.bt-name-ava')
  assert.ok(rootAvatar, 'root meta assignee renders an inline avatar')
  assert.equal(rootAvatar.getAttribute('title'), 'Chief')
  assert.equal(rootAvatar.querySelector('.bt-mark').getAttribute('data-shape'), 'image')
  const rootImg = rootAvatar.querySelector('.bt-mark-img')
  assert.equal(rootImg.localName, 'img')
  assert.equal(rootImg.getAttribute('src'), 'data:image/png;base64,fenix')
  assert.equal(rootImg.getAttribute('alt'), '')
  const unmatchedAssignee = rowOf('1200').querySelector('.bt-tchain-meta').querySelector('.bt-tchain-assignee')
  assert.equal(assigneeText(unmatchedAssignee), '@Ghost')
  assert.equal(unmatchedAssignee.querySelector('.bt-name-ava'), null, 'unmatched assignee keeps plain text')
  assert.equal(liveOf('1001').getAttribute('data-live-state'), 'working')
  assert.ok(liveOf('1001').textContent.includes('Running shell commands'))
  assert.ok(liveOf('1001').querySelector('.bt-shimmer'))
  assert.ok(liveOf('1001').querySelector('.bt-tchain-live-time'))
  const liveIndicator1001 = liveOf('1001').querySelector('.bt-live-spin')
  assert.ok(liveIndicator1001, 'working live row renders the compact animated indicator')
  assert.equal(liveIndicator1001.getAttribute('aria-hidden'), 'true')
  assert.equal(liveIndicator1001.getAttribute('data-live-state'), 'working')
  assert.equal(Array.from(liveOf('1001').children)[0], liveIndicator1001, 'indicator leads the live status before the phrase')
  assert.equal(document.querySelectorAll('.bt-live-spin').length, 1, 'only the live claimed subtask renders an indicator')
  for (const id of ['1002', '1003', '1004', '1005']) {
    assert.equal(rowOf(id).querySelector('.bt-live-spin'), null, `non-live subtask ${id} renders no indicator`)
  }
  assert.equal(rowOf('1000').querySelector('.bt-live-spin'), null, 'the root row renders no live indicator')
  assert.ok(hitOf('1001').getAttribute('aria-label').includes('Claimed'))
  assert.ok(hitOf('1001').getAttribute('title').includes('Claimed'))

  // Non-claimed/completed subtasks keep @assignee on line 2; completed shows a check badge.
  assert.equal(linesOf('1002').length, 2)
  assert.equal(assigneeText(assigneeOf('1002')), '@Coder UI')
  assert.deepEqual(nodeOrder(assigneeOf('1002')), ['avatar', 'text:@Coder UI'], 'ready subtask renders the avatar before its name')
  assert.equal(rowOf('1002').querySelectorAll('.bt-tchain-live').length, 0)
  assert.equal(linesOf('1003').length, 2)
  assert.equal(assigneeText(assigneeOf('1003')), '@Writer')
  assert.deepEqual(nodeOrder(assigneeOf('1003')), ['check', 'text:@Writer'], 'completed subtask replaces its avatar with a check icon before the name')
  const check1003 = assigneeOf('1003').querySelector('.bt-name-check')
  assert.ok(check1003, 'completed subtask renders a check icon')
  assert.equal(check1003.classList.contains('bt-name-ava'), false, 'completed check has no circular avatar shell')
  assert.equal(check1003.getAttribute('aria-hidden'), 'true')
  assert.equal(check1003.getAttribute('title'), 'Completed')
  assert.ok(check1003.querySelector('svg'), 'check badge renders the CheckIcon')
  assert.equal(assigneeOf('1003').querySelector('.bt-mark'), null, 'completed subtask renders no avatar mark')
  assert.equal(rowOf('1003').querySelectorAll('.bt-tchain-live').length, 0)
  assert.equal(linesOf('1004').length, 2)
  assert.equal(assigneeText(assigneeOf('1004')), '@Chief')
  assert.deepEqual(nodeOrder(assigneeOf('1004')), ['avatar', 'text:@Chief'], 'blocked subtask renders the avatar before its name')
  assert.equal(rowOf('1004').querySelectorAll('.bt-tchain-live').length, 0)
  assert.equal(hitOf('1004').getAttribute('aria-label').includes('Blocked'), true)

  // Unassigned claimed subtask has neither assignee nor live status: no second line at all.
  assert.equal(linesOf('1005').length, 1)
  assert.equal(rowOf('1005').querySelectorAll('.bt-tchain-sub').length, 0)
  assert.equal(rowOf('1005').querySelectorAll('.bt-tchain-live').length, 0)

  // State colors come from data-state on rows and task ids; only 1001 is live, and roots are never live.
  assert.equal(document.querySelectorAll('.bt-tchain-live').length, 1)
  assert.equal(rowOf('1001').getAttribute('data-state'), 'claimed')
  assert.equal(rowOf('1001').querySelector('.bt-tchain-id').getAttribute('data-state'), 'claimed')
  assert.equal(rowOf('1002').querySelector('.bt-tchain-id').getAttribute('data-state'), 'ready')
  assert.equal(rowOf('1003').querySelector('.bt-tchain-id').getAttribute('data-state'), 'completed')
  assert.equal(rowOf('1003').getAttribute('data-state'), 'completed')
  assert.equal(rowOf('1004').querySelector('.bt-tchain-id').getAttribute('data-state'), 'blocked')

  // Subtasks render no acknowledge button or empty actions placeholder; row clicks open the timeline only.
  for (const id of ['1001', '1002', '1003', '1004', '1005', '1006']) {
    assert.equal(rowOf(id).querySelector('.bt-tchain-ack'), null, `subtask ${id} renders no acknowledge button`)
    assert.equal(rowOf(id).querySelector('.bt-tchain-row-actions'), null, `subtask ${id} leaves no empty actions placeholder`)
    const trailChildren = Array.from(trailOf(id).children)
    assert.equal(trailChildren.length, 1, `subtask ${id} trail carries only the task id`)
    assert.equal(trailChildren[0].classList.contains('bt-tchain-id'), true, `subtask ${id} id stays rightmost`)
  }
  assert.equal(rowOf('1000').querySelector('.bt-tchain-ack'), null, 'claimed root renders no acknowledge button')
  await clickEl(hitOf('1001'))
  await settle()
  assert.deepEqual(plain(timelineCalls), [['1001', 'sess-live']])
  assert.deepEqual(plain(chatCalls), [])
  await clickEl(hitOf('1003'))
  await settle()
  assert.deepEqual(plain(timelineCalls), [['1001', 'sess-live'], ['1003', 'sess-live']])
  assert.deepEqual(plain(archiveCalls), [], 'row clicks on completed subtasks never archive')

  // Store updates refresh the inline second-line live message.
  await React.act(async () => {
    workStore.set({
      bots: {
        chief: { since: now - 8000, tool: 'edit', target: 'app.js' },
        coder: { since: now - 5000, tool: 'bash' },
      },
    })
    activityStore.set({ chief: 'working', coder: 'waiting' })
  })
  await settle()
  assert.ok(liveOf('1001').textContent.includes('Waiting · Running shell commands'))
  assert.equal(liveOf('1001').getAttribute('data-live-state'), 'waiting')
  assert.equal(liveOf('1001').querySelector('.bt-live-spin').getAttribute('data-live-state'), 'waiting', 'waiting live row keeps the shared indicator')
  assert.equal(rowOf('1000').querySelectorAll('.bt-tchain-live').length, 0)

  // Agent end hides only the running status and keeps @assignee on line 2.
  await React.act(async () => {
    workStore.set({ bots: { chief: { since: now - 8000, tool: 'edit', target: 'app.js' } } })
    activityStore.set({ chief: 'working' })
  })
  await settle()
  assert.equal(liveOf('1001'), null)
  assert.equal(linesOf('1001').length, 2)
  assert.equal(assigneeText(assigneeOf('1001')), '@Coder UI')
  assert.ok(assigneeOf('1001').querySelector('.bt-name-ava'), 'avatar stays beside the assignee after live status ends')
  assert.deepEqual(nodeOrder(assigneeOf('1001')), ['avatar', 'text:@Coder UI'], 'avatar stays before the name while the task is still claimed')
  assert.equal(document.querySelectorAll('.bt-tchain-live').length, 0)
  assert.equal(document.querySelectorAll('.bt-live-spin').length, 0, 'no live indicator remains once work ends')

  // Collapsing the root hides its subtasks; no third line ever appears.
  const chevron1000 = rowOf('1000').querySelector('.bt-tchain-chevron')
  await clickEl(chevron1000)
  await settle()
  assert.equal(section('1000').querySelector('.bt-tchain-items').hidden, true)
  assert.equal(chevron1000.getAttribute('aria-expanded'), 'false')
  await clickEl(chevron1000)
  await settle()
  assert.equal(section('1000').querySelector('.bt-tchain-items').hidden, false)
  assert.equal(chevron1000.getAttribute('aria-expanded'), 'true')

  // Polling to completed leaves no live status and still no reply/status-dot chrome.
  board = {
    tasks: board.tasks.map(row => (row.message.id === '1000' || row.message.id === '1001'
      ? { ...row, message: { ...row.message, task: { ...row.message.task, state: 'completed' } } }
      : row)),
    cursor: null,
  }
  await React.act(async () => { intervals[0].fn() })
  await settle(10)
  assert.equal(document.querySelectorAll('.bt-tchain-live').length, 0)
  assert.equal(document.querySelectorAll('.bt-live-spin').length, 0, 'completed rows render no live indicator')
  assert.equal(rowOf('1000').getAttribute('data-state'), 'completed')
  assert.equal(rowOf('1000').querySelector('.bt-tchain-id').getAttribute('data-state'), 'completed')
  assert.equal(linesOf('1001').length, 2)
  const doneRootAssignee = rowOf('1000').querySelector('.bt-tchain-meta').querySelector('.bt-tchain-assignee')
  assert.equal(assigneeText(doneRootAssignee), '@Chief', 'completed root keeps @assignee text')
  assert.deepEqual(nodeOrder(doneRootAssignee), ['check', 'text:@Chief'], 'completed root shows the check icon before its name')
  assert.ok(doneRootAssignee.querySelector('.bt-name-check'), 'completed root renders the check icon')
  assert.equal(doneRootAssignee.querySelector('.bt-mark'), null, 'completed root renders no avatar mark')
  assert.equal(assigneeText(assigneeOf('1001')), '@Coder UI', 'completed subtask keeps @assignee text')
  assert.deepEqual(nodeOrder(assigneeOf('1001')), ['check', 'text:@Coder UI'], 'completed subtask shows the check icon before its name')
  assert.ok(assigneeOf('1001').querySelector('.bt-name-check'), 'completed subtask renders the check icon')
  assert.equal(assigneeOf('1001').querySelector('.bt-mark'), null, 'completed subtask renders no avatar mark')
  assert.ok(assigneeOf('1003').querySelector('.bt-name-check'), 'completed subtask 1003 shows the check badge')

  // Only the completed root shows the icon-only acknowledge button; completed subtasks keep none.
  assert.equal(rowOf('1001').querySelector('.bt-tchain-ack'), null, 'completed subtask renders no acknowledge button')
  assert.equal(rowOf('1001').querySelector('.bt-tchain-row-actions'), null, 'completed subtask leaves no actions placeholder')
  assert.equal(rowOf('1003').querySelector('.bt-tchain-ack'), null)
  assert.equal(rowOf('1006').querySelector('.bt-tchain-ack'), null, 'deep completed subtask renders no acknowledge button')
  assert.equal(rowOf('1006').querySelector('.bt-tchain-row-actions'), null)
  const doneTrail1000 = Array.from(trailOf('1000').children)
  assert.equal(doneTrail1000.length, 2, 'completed root trail holds actions then the task id')
  assert.equal(doneTrail1000[0].classList.contains('bt-tchain-row-actions'), true, 'acknowledge actions come before the id in DOM order')
  assert.equal(doneTrail1000[1].classList.contains('bt-tchain-id'), true, 'completed root id stays the rightmost item')
  assert.equal(doneTrail1000[1].textContent, '#1000')
  assert.equal(doneTrail1000[1].getAttribute('data-state'), 'completed')
  const ack1000 = rowOf('1000').querySelector('.bt-tchain-ack')
  assert.ok(ack1000, 'completed root renders the acknowledge button')
  assert.ok(doneTrail1000[0].querySelector('.bt-tchain-ack'), 'the acknowledge button sits inside the trail before the id')
  assert.equal(ack1000.textContent, '', 'row Acknowledge button shows no visible text')
  assert.equal(ack1000.getAttribute('aria-label'), 'Acknowledge')
  assert.equal(ack1000.getAttribute('title'), 'Acknowledge')
  assert.ok(ack1000.querySelector('svg'))
  assert.equal(ack1000.classList.contains('bt-icon-btn'), true)
  assert.equal(ack1000.classList.contains('bt-soft'), false)
  assert.equal(document.querySelectorAll('.bt-tchain-ack').length, 1, 'only the completed root shows acknowledge')
  await clickEl(ack1000)
  await settle(20)
  assert.deepEqual(plain(archiveCalls), [{ id: '1000' }], 'completed root icon-only Acknowledge archives the root task')
  await view.unmount()
})

test('task chain flattens every deeper level into the root list and deep locate only expands the root', async () => {
  for (const host of Array.from(document.body.children)) host.remove()
  resetTaskChainFocusForTests()
  fetchCalls = []
  intervals.length = 0
  nextIntervalId = 1
  document.hidden = false
  storage.clear()
  const board = {
    tasks: [
      boardRow('2000', { state: 'claimed', title: 'Big task', for: 'local:user:k+Chief' }),
      boardRow('2001', { state: 'ready', title: 'Level one', parent: '2000' }),
      boardRow('2002', { state: 'completed', title: 'Level two', parent: '2001', for: 'local:user:k+Writer' }),
      boardRow('2003', { state: 'claimed', title: 'Level three', parent: '2002', for: 'local:user:k+Coder UI' }),
      boardRow('2004', { state: 'waiting', title: 'Sibling', parent: '2000' }),
      boardRow('2005', { state: 'completed', title: 'Done unmatched', parent: '2000', for: 'local:user:k+Ghost' }),
    ],
    cursor: null,
  }
  fetchImpl = routeBoardFetch(() => board)
  const timelineCalls = []
  const view = await mountBoard({
    visible: true,
    sessionId: 'sess-flat',
    roster: { bots: [{ id: 'writer', name: 'Writer' }, { id: 'coder', name: 'Coder UI' }] },
    actions: { openTaskTimeline: (taskId, sessionId) => timelineCalls.push([taskId, sessionId]) },
  })
  const section = rootId => Array.from(document.body.querySelectorAll('.bt-tchain-chain')).find(el => el.getAttribute('data-root-id') === rootId)
  const items = () => section('2000').querySelector('.bt-tchain-items')
  const childIds = () => Array.from(items().children).map(el => el.getAttribute('data-node-id'))
  const rowOf = id => Array.from(document.body.querySelectorAll('.bt-tchain-row')).find(row => row.getAttribute('data-task-id') === id)
  const hitOf = id => rowOf(id).querySelector('.bt-tchain-row-hit')
  const trailOf = id => rowOf(id).querySelector('.bt-tchain-row-trail')

  // Every depth renders as a flat listitem under the root's single list, in pre-order.
  assert.equal(section('2000').querySelectorAll('.bt-tchain-items').length, 1, 'one flat descendant list per root')
  assert.deepEqual(childIds(), ['2001', '2002', '2003', '2004', '2005'], 'pre-order flattening keeps tree order')
  for (const el of Array.from(items().children)) {
    assert.equal(el.getAttribute('role'), 'listitem')
    assert.equal(el.querySelectorAll('.bt-tchain-items').length, 0, 'flattened nodes never nest their own list')
    assert.equal(el.querySelectorAll('.bt-tchain-chevron').length, 0, 'flattened nodes have no fold chevron')
  }
  assert.equal(document.body.querySelectorAll('.bt-tchain-chevron').length, 1, 'only the root keeps a fold chevron')
  assert.ok(rowOf('2000').querySelector('.bt-tchain-chevron'))
  assert.deepEqual(
    ['2001', '2002', '2003', '2004', '2005'].map(id => [
      rowOf(id).getAttribute('data-depth'),
      rowOf(id).getAttribute('data-parent-task'),
      rowOf(id).getAttribute('data-flattened'),
    ]),
    [
      ['1', '2000', null],
      ['2', '2001', 'true'],
      ['3', '2002', 'true'],
      ['1', '2000', null],
      ['1', '2000', null],
    ],
  )

  // Flattened rows keep the two-line subtask layout, state-colored ids and row clicks; subtasks render no acknowledge.
  assert.equal(hitOf('2003').children.length, 2, 'flattened subtask keeps its two lines')
  const head2003 = hitOf('2003').querySelector('.bt-tchain-row-head')
  assert.equal(head2003.children.length, 1, 'flattened subtask title line carries the title alone')
  assert.equal(head2003.children[0].classList.contains('bt-tchain-title'), true, 'flattened subtask title stays left')
  assert.equal(hitOf('2003').querySelector('.bt-tchain-id'), null, 'flattened subtask id lives outside the row button')
  assert.equal(rowOf('2003').querySelector('.bt-tchain-id').textContent, '#2003')
  assert.equal(hitOf('2003').querySelector('.bt-tchain-title').textContent, 'Level three')
  const assigneeText = el => Array.from(el.childNodes).filter(node => node.nodeType === 3).map(node => node.textContent).join('')
  const nodeOrder = el => Array.from(el.childNodes)
    .filter(node => node.nodeType === 3 || node.classList?.contains('bt-name-ava') || node.classList?.contains('bt-name-check'))
    .map(node => (node.nodeType === 3 ? `text:${node.textContent}` : node.classList.contains('bt-name-check') ? 'check' : 'avatar'))
  const flattenedAssignee = hitOf('2003').querySelector('.bt-tchain-sub').querySelector('.bt-tchain-assignee')
  assert.equal(Array.from(flattenedAssignee.childNodes).filter(node => node.nodeType === 3).map(node => node.textContent).join(''), '@Coder UI')
  assert.ok(flattenedAssignee.querySelector('.bt-name-ava'), 'flattened subtask assignee carries the inline avatar')
  assert.deepEqual(nodeOrder(flattenedAssignee), ['avatar', 'text:@Coder UI'], 'flattened subtask renders the avatar before the name')
  const flattenedDoneAssignee = rowOf('2002').querySelector('.bt-tchain-sub').querySelector('.bt-tchain-assignee')
  assert.equal(assigneeText(flattenedDoneAssignee), '@Writer', 'flattened completed subtask keeps @assignee text')
  assert.ok(flattenedDoneAssignee.querySelector('.bt-name-check'), 'flattened completed subtask shows the check badge')
  assert.equal(flattenedDoneAssignee.querySelector('.bt-mark'), null, 'flattened completed subtask renders no avatar mark')
  assert.deepEqual(nodeOrder(flattenedDoneAssignee), ['check', 'text:@Writer'], 'flattened completed subtask shows a check icon before its name')
  const flattenedUnmatchedDone = rowOf('2005').querySelector('.bt-tchain-sub').querySelector('.bt-tchain-assignee')
  assert.equal(assigneeText(flattenedUnmatchedDone), '@Ghost', 'unmatched completed subtask keeps @assignee text')
  assert.deepEqual(nodeOrder(flattenedUnmatchedDone), ['check', 'text:@Ghost'], 'completed check icon shows even when roster does not match')
  const unmatchedCheck = flattenedUnmatchedDone.querySelector('.bt-name-check')
  assert.ok(unmatchedCheck)
  assert.equal(unmatchedCheck.getAttribute('aria-hidden'), 'true')
  assert.equal(unmatchedCheck.getAttribute('title'), 'Completed')
  assert.ok(unmatchedCheck.querySelector('svg'))
  assert.equal(flattenedUnmatchedDone.querySelector('.bt-mark'), null, 'unmatched completed subtask renders no avatar mark')
  assert.equal(rowOf('2003').querySelector('.bt-tchain-id').getAttribute('data-state'), 'claimed')
  assert.equal(rowOf('2002').querySelector('.bt-tchain-id').getAttribute('data-state'), 'completed')
  assert.equal(rowOf('2002').querySelector('.bt-tchain-ack'), null, 'flattened completed subtask renders no acknowledge icon')
  assert.equal(rowOf('2002').querySelector('.bt-tchain-row-actions'), null, 'flattened completed subtask leaves no actions placeholder')
  for (const id of ['2002', '2003']) {
    const trailChildren = Array.from(trailOf(id).children)
    assert.equal(trailChildren.length, 1, `flattened subtask ${id} trail carries only the task id`)
    assert.equal(trailChildren[0].classList.contains('bt-tchain-id'), true, `flattened subtask ${id} id stays rightmost`)
  }
  assert.equal(rowOf('2000').querySelector('.bt-tchain-ack'), null, 'claimed root renders no acknowledge icon')
  await clickEl(hitOf('2003'))
  await settle()
  assert.deepEqual(plain(timelineCalls), [['2003', 'sess-flat']])

  // The root chevron folds and expands every flattened descendant.
  const chevron = rowOf('2000').querySelector('.bt-tchain-chevron')
  await clickEl(chevron)
  await settle()
  assert.equal(items().hidden, true, 'root folding hides every flattened depth')
  assert.equal(chevron.getAttribute('aria-expanded'), 'false')
  await clickEl(chevron)
  await settle()
  assert.equal(items().hidden, false)
  assert.equal(chevron.getAttribute('aria-expanded'), 'true')

  // Locating a deep task while folded expands only the root and selects its flat row.
  await clickEl(chevron)
  await settle()
  assert.equal(items().hidden, true)
  await React.act(async () => { requestTaskChainFocus('2003') })
  await settle(10)
  assert.equal(items().hidden, false, 'deep locate expands the root list')
  assert.equal(chevron.getAttribute('aria-expanded'), 'true')
  assert.equal(hitOf('2003').getAttribute('aria-current'), 'true', 'deep locate selects the flattened row')
  assert.equal(rowOf('2003').classList.contains('is-selected'), true)
  assert.equal(peekTaskChainFocus(), null, 'locate request is consumed')
  await view.unmount()
  resetTaskChainFocusForTests()
})
