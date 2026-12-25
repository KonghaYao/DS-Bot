import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { TASK_CHAIN_DOCK_CSS } from '../src/client/task-chain-dock-styles.js'

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

test('the plugin conversation face hides the Task chain dock while keeping its reusable source files', () => {
  const index = source('../src/client/index.js')
  assert.doesNotMatch(index, /TaskChainDock|TASK_CHAIN_DOCK_CSS|task-chain-dock\.js/, 'the plugin no longer imports the Task chain dock')
  assert.doesNotMatch(index, /task-chain-dock|bot-task-chain/, 'the plugin no longer installs the dock CSS or registers bot-task-chain')
  assert.match(index, /shadow\('conversation\.input\.dock', \{ id: 'bot-tail', order: -100, priority: BOT_PRIORITY, inject: face \}, PluginTail\)/)
  assert.match(index, /shadow\('conversation\.input\.dock', \{ id: 'queue', order: 20, priority: BOT_PRIORITY, inject: queueFace \}, SessionQueueDock\)/)
  const dock = source('../src/client/task-chain-dock.js')
  assert.match(dock, /export \{ TASK_CHAIN_DOCK_CSS \} from '\.\/task-chain-dock-styles\.js'/)
  assert.match(dock, /roster = null, useRoster/)
  assert.match(dock, /const resolvedRoster = roster \?\? \(useRoster \?\? useNoRoster\)/)
  assert.match(dock, /export function TaskChainDock\(\{ pollMs = TASK_CHAIN_DOCK_POLL_MS, actions = null/)
  assert.match(dock, /className: root \? 'bt-tcd-item bt-tcd-item-root' : 'bt-tcd-item'/)
  assert.match(dock, /'data-root-task': root \? 'true' : undefined/)
  assert.match(dock, /'data-parent-task': node\.parent \? node\.parent : undefined/)
  assert.match(dock, /className: 'bt-tcd-ack'/)
  assert.doesNotMatch(dock, /bt-tcd-details|t\('Details'\)/, 'the dock no longer renders a Details button')
})

test('the shared Task chain dock stylesheet keeps tree, state and More rules on DS Bot tokens', () => {
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd\{[^}]*--bt-composer-side,0px[^}]*--bt-composer-max-w,992px[^}]*flex:none/)
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-chevron\{/)
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-children\{[^}]*border-left:\.5px solid var\(--bt-line\)/)
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-children>\.bt-tcd-item::before\{/)
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-state\[data-state=claimed\]\{[^}]*var\(--bt-star\)/)
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-state\[data-state=completed\]\{[^}]*var\(--bt-green\)/)
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-more-menu\{min-width:180px\}/)
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-item-root\{min-width:0\}/)
  assert.doesNotMatch(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-item-root\{[^}]*(?:border|background|border-radius|box-shadow|overflow)/, 'root items have no card frame or tinted background')
  assert.doesNotMatch(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-item-root\[data-has-children=true\]\{/, 'no accent frame rule on root items')
  assert.doesNotMatch(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-list>\.bt-tcd-item-root\[data-has-children=true\]/, 'no root inner separator')
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-item-root>\.bt-tcd-row \.bt-tcd-row-title\{font-weight:600\}/)
  assert.doesNotMatch(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-details/, 'unused Details button styles are gone')
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-ack\{[^}]*box-sizing:border-box;[^}]*flex:none;[^}]*height:22px;[^}]*padding:0 6px;[^}]*border-radius:6px;[^}]*background:var\(--bt-accent\)[^}]*font-size:10\.5px;[^}]*font-weight:500/)
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-ack:hover\{[^}]*background:var\(--bt-accent\)[^}]*opacity:\.88/)
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-ack:focus-visible\{[^}]*outline:2px solid var\(--bt-accent\)/)
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-ack:disabled\{[^}]*opacity:\.5/)
  assert.match(TASK_CHAIN_DOCK_CSS, /\.bt-tcd-state\[data-state=canceled\]\{[^}]*var\(--bt-ink-3\)/)
  assert.match(TASK_CHAIN_DOCK_CSS, /@media \(max-width:520px\)\{\.bt-tcd-lead\{display:none\}/)
  assert.doesNotMatch(TASK_CHAIN_DOCK_CSS, /\[class\*="_/, 'shared dock CSS does not depend on DSH private class names')
})

test('the built plugin client bundle drops the hidden Task chain dock registration and styles', () => {
  const client = source('../client.js')
  assert.doesNotMatch(client, /data-task-chain-dock|bot-task-chain|TASK_CHAIN_DOCK_CSS/)
  assert.doesNotMatch(client, /bt-tcd-/)
  assert.match(source('../src/client/task-chain-dock.js'), /export function TaskChainDock\(/)
  assert.match(source('../src/client/task-chain-dock-styles.js'), /export const TASK_CHAIN_DOCK_CSS/)
})
