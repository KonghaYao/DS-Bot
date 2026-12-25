// Task chain Side App agent grouping: the desktop build bundles the same client module,
// buckets roster Bots (including idle ones), unmatched assignees and unassigned tasks,
// derives each agent's progress state, and keeps the new view in the lazy panel chunk.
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
    contents: "export { BoardTasksView, groupTasksByAgent } from '../ds-bot/src/client/board-tasks-app.js'\n",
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
document.hidden = false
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
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  fetch: async () => { throw new Error('fetch not configured') },
  setTimeout, clearTimeout,
  setInterval: () => 1,
  clearInterval: () => {},
  AbortController, URL, URLSearchParams, console,
  Element: window.Element, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
}
runInNewContext(outputFiles[0].text, sandbox)
const { groupTasksByAgent } = sandbox.module.exports

const task = (id, state, assignee = '', createdAt = 0) => ({ id, title: `Task ${id}`, state, assignee, createdAt })

test('groupTasksByAgent groups roster agents, unmatched assignees and unassigned tasks with progress states', () => {
  const roster = {
    bots: [
      { id: 'chief', name: 'Chief', role: 'CEO', handle: 'chief' },
      { id: 'coder', name: 'Coder UI', role: 'Frontend' },
      { id: 'blocked', name: 'Blocked Bot', role: 'Ops', blocked: { reason: 'model' } },
      { id: 'idle', name: 'Idle Bot', role: '' },
    ],
  }
  const groups = groupTasksByAgent([
    task('1', 'claimed', 'Chief', 100),
    task('2', 'completed', 'chief', 200),
    task('3', 'waiting', 'Coder UI', 100),
    task('4', 'failed', 'Ghost', 100),
    task('5', 'ready', '', 100),
    task('6', 'completed', '', 200),
    task('7', 'claimed', 'Coder UI', 300),
  ], roster)
  assert.deepEqual(Array.from(groups, group => group.key), [
    'bot:chief', 'bot:coder', 'bot:blocked', 'bot:idle', 'assignee:ghost', 'unassigned',
  ])
  const byKey = key => groups.find(group => group.key === key)
  assert.deepEqual(Array.from(byKey('bot:chief').tasks, item => item.id), ['1', '2'])
  assert.equal(byKey('bot:chief').progress.key, 'working')
  assert.equal(byKey('bot:chief').currentTask.id, '1')
  assert.equal(byKey('bot:coder').progress.key, 'working')
  assert.equal(byKey('bot:coder').currentTask.id, '7')
  assert.equal(byKey('bot:blocked').progress.key, 'blocked')
  assert.equal(byKey('bot:blocked').tasks.length, 0)
  assert.equal(byKey('bot:idle').progress.key, 'idle')
  assert.equal(byKey('assignee:ghost').progress.key, 'failed')
  assert.equal(byKey('assignee:ghost').name, 'Ghost')
  assert.equal(byKey('unassigned').progress.key, 'waiting')
  assert.deepEqual(Array.from(byKey('unassigned').tasks, item => item.id), ['5', '6'])
  assert.deepEqual(Array.from(groupTasksByAgent([], null)), [])
})

test('agent grouping uses a canonical Segmented switch and flat token-driven styles', () => {
  const boardApp = readFileSync(join(APP, '../ds-bot/src/client/board-tasks-app.js'), 'utf8')
  assert.match(boardApp, /import \{ Segmented \} from '\.\/ui\/controls\.js'/)
  assert.match(boardApp, /export function groupTasksByAgent\(/)
  assert.match(boardApp, /t\('Group tasks by'\)/)
  assert.match(boardApp, /t\('By status'\)/)
  assert.match(boardApp, /t\('By agent'\)/)
  assert.match(boardApp, /t\('Unassigned'\)/)
  assert.match(boardApp, /t\('Big task #\{id\}'/)
  assert.match(boardApp, /t\('Parent #\{id\}'/)
  assert.match(boardApp, /className: 'bt-tchain-agent-head'/)
  assert.match(boardApp, /'aria-expanded': expanded/)
  assert.match(boardApp, /'aria-controls': bodyId/)
  assert.match(boardApp, /'data-progress': progress\.key/)
  assert.match(boardApp, /className: 'bt-tchain-agent-body'/)
  assert.match(boardApp, /'data-agent-group': group\.key/)

  const css = readFileSync(join(APP, '../ds-bot/src/client/side-app-styles.js'), 'utf8')
  const start = css.indexOf('.bt-tchain-seg{')
  const end = css.indexOf('.bt-tchain-dialog .bt-ui-dialog-head', start)
  assert.ok(start > 0 && end > start)
  const agentCss = css.slice(start, end)
  assert.ok(agentCss.includes('.bt-tchain-agent-group{'))
  assert.ok(agentCss.includes('.bt-tchain-agent-head{'))
  assert.ok(agentCss.includes('.bt-tchain-agent-body[hidden]{display:none}'))
  for (const token of ['--bt-star', '--bt-accent', '--bt-warn', '--bt-danger', '--bt-green', '--bt-ink-3']) {
    assert.ok(agentCss.includes(token), `agent CSS uses ${token}`)
  }
  assert.doesNotMatch(agentCss, /#[0-9a-f]{3,8}\b|rgba?\(|!important/iu, 'agent CSS uses theme tokens only')
})

test('the desktop build keeps agent grouping in a lazy chunk and within the eager JS budget', () => {
  const distIndex = join(APP, 'ui/dist/index.html')
  if (!existsSync(distIndex)) return
  const html = readFileSync(distIndex, 'utf8')
  const eagerJs = [...html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+\.js)"/g)].map(match => match[1])
  let total = 0
  for (const file of eagerJs) {
    total += statSync(join(APP, 'ui/dist', file)).size
    const source = readFileSync(join(APP, 'ui/dist', file), 'utf8')
    assert.doesNotMatch(source, /bt-tchain-agent|groupTasksByAgent/, `${file} must not bundle agent grouping eagerly`)
  }
  assert.ok(total < 1_382_400, `eager JS budget regression: ${total} B`)
  const assetDir = join(APP, 'ui/dist/assets')
  const jsAssets = readdirSync(assetDir).filter(file => file.endsWith('.js'))
  const boardChunk = jsAssets.find(file => file.startsWith('board-tasks-app-'))
  assert.ok(boardChunk, 'board-tasks-app lazy chunk must exist')
  const boardSource = readFileSync(join(assetDir, boardChunk), 'utf8')
  assert.match(boardSource, /bt-tchain-agent-head/)
  assert.match(boardSource, /bt-tchain-agent-group/)
  assert.match(boardSource, /Group tasks by/)
  assert.equal(eagerJs.includes(`assets/${boardChunk}`), false, 'agent grouping chunk is not eager')
})
