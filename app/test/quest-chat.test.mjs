import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { installLocale } from '../../ds-bot/src/client/i18n.js'
import { installMiniDom } from './mini-dom.mjs'
import { QuestTranscript } from '../ui/src/quest-chat.js'
import { buildQuestAnalysis } from '../ui/src/quest-model.js'

const renderRows = rows => rows.map(row => h('div', { key: row.key, 'data-test-row': row.key },
  row.text ?? (Array.isArray(row.texts) ? row.texts.join(' ') : '')))

function mountQuest(rows, props = {}) {
  return renderToStaticMarkup(h(QuestTranscript, {
    sessionId: 'quest-session',
    analysis: buildQuestAnalysis(rows),
    renderRows,
    running: false,
    readOnly: false,
    insertQuoteRef: { current: () => true },
    ...props,
  }))
}

test('QuestTranscript opens only the latest quest and renders its native rows', () => {
  const html = mountQuest([
    { kind: 'user', key: 'u1', turn: 1, text: '[q_aaaaaaaa] First question' },
    { kind: 'assistant', key: 'a1', turn: 1, texts: ['[reply:q_aaaaaaaa] First answer'], reasoning: '', activity: [], images: [] },
    { kind: 'user', key: 'u2', turn: 2, text: '[q_bbbbbbbb] Second question' },
    { kind: 'assistant', key: 'a2', turn: 2, texts: ['[reply:q_bbbbbbbb] Second answer'], reasoning: '', activity: [], images: [] },
  ])
  assert.match(html, /data-quest-id="q_aaaaaaaa" data-open="false"/)
  assert.match(html, /data-quest-id="q_bbbbbbbb" data-open="true"/)
  assert.match(html, /First question/)
  assert.match(html, /Second question/)
  assert.match(html, /data-test-row="u2"/)
  assert.match(html, /data-test-row="a2"/)
  assert.doesNotMatch(html, /data-test-row="u1"/)
  assert.match(html, /Quote the latest message in this quest/)
  assert.match(html, /Archive this quest/)
})

test('QuestTranscript can group raw Session rows itself for the lazy SessionTranscript path', () => {
  const html = renderToStaticMarkup(h(QuestTranscript, {
    sessionId: 'quest-session',
    rows: [
      { kind: 'user', key: 'u1', turn: 1, text: '[q_abababab] Raw row quest' },
      { kind: 'assistant', key: 'a1', turn: 1, texts: ['[reply:q_abababab] Raw row reply'], reasoning: '', activity: [], images: [] },
    ],
    renderRows,
    running: false,
    readOnly: false,
    insertQuoteRef: { current: () => true },
  }))
  assert.match(html, /data-quest-id="q_abababab" data-open="true"/)
  assert.match(html, /Raw row quest/)
  assert.match(html, /data-test-row="u1"/)
  assert.match(html, /data-test-row="a1"/)
})

test('QuestTranscript shows working, error and archive states from analysis', () => {
  const failed = mountQuest([
    { kind: 'user', key: 'u1', turn: 1, text: '[q_cccccccc] Broken quest' },
    { kind: 'assistant', key: 'a1', turn: 1, texts: ['[reply:q_cccccccc] Partial'], reasoning: '', activity: [], images: [] },
    { kind: 'turn-error', key: 'e1', turn: 1, error: { message: 'boom' } },
  ])
  assert.match(failed, /data-tone="error"/)
  assert.match(failed, /Error/)

  const working = mountQuest([
    { kind: 'user', key: 'u1', turn: 1, text: '[q_dddddddd] Running quest' },
    { kind: 'assistant', key: 'live', turn: 1, streaming: true, texts: ['[reply:q_dddddddd] Partial'], reasoning: '', activity: [], images: [] },
  ], { running: true })
  assert.match(working, /data-running="true"/)
  assert.match(working, /Working…/)
  assert.match(working, /disabled="" title="Finish this quest before archiving it"/)
})

test('QuestTranscript renders pre-quest history before quests and shows the empty state only with no rows', () => {
  const history = mountQuest([
    { kind: 'user', key: 'h1', text: 'Old prompt' },
    { kind: 'assistant', key: 'h2', texts: ['Old answer'], reasoning: '', activity: [], images: [] },
  ])
  assert.match(history, /data-quest-history=""/)
  assert.match(history, /data-test-row="h1"/)
  assert.match(history, /data-test-row="h2"/)
  assert.doesNotMatch(history, /No quests yet/)

  const mixed = mountQuest([
    { kind: 'user', key: 'h1', text: 'Old prompt' },
    { kind: 'assistant', key: 'h2', texts: ['Old answer'], reasoning: '', activity: [], images: [] },
    { kind: 'user', key: 'u1', turn: 1, text: '[q_aaaaaaaa] First question' },
    { kind: 'assistant', key: 'a1', turn: 1, texts: ['[reply:q_aaaaaaaa] First answer'], reasoning: '', activity: [], images: [] },
  ])
  assert.match(mixed, /data-quest-history=""[\s\S]*data-test-row="h1"[\s\S]*data-quest-id="q_aaaaaaaa"/)

  const empty = mountQuest([])
  assert.doesNotMatch(empty, /data-quest-history=""/)
  assert.match(empty, /No quests yet/)
  assert.match(empty, /Send a message without a quote to start a new quest\./)
})

test('QuestTranscript archives a quest in browser-local storage', () => {
  const previousWindow = globalThis.window
  const map = new Map()
  const localStorage = {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) },
  }
  globalThis.window = { localStorage }
  try {
    localStorage.setItem('dsh-quest:archived-quests:v1', JSON.stringify({ 'quest-session': ['q_aaaaaaaa'] }))
    const html = mountQuest([
      { kind: 'user', key: 'u1', turn: 1, text: '[q_aaaaaaaa] First question' },
      { kind: 'assistant', key: 'a1', turn: 1, texts: ['[reply:q_aaaaaaaa] First answer'], reasoning: '', activity: [], images: [] },
      { kind: 'user', key: 'u2', turn: 2, text: '[q_bbbbbbbb] Second question' },
      { kind: 'assistant', key: 'a2', turn: 2, texts: ['[reply:q_bbbbbbbb] Second answer'], reasoning: '', activity: [], images: [] },
    ])
    assert.doesNotMatch(html, /data-quest-id="q_aaaaaaaa"/)
    assert.match(html, /data-quest-id="q_bbbbbbbb"/)
    assert.match(html, /Archived quests/)
    assert.match(html, /First question/)
    assert.match(html, /Unarchive/)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('Quest bodies animate the content layer only, and reduced motion turns it off', () => {
  const css = readFileSync(fileURLToPath(new URL('../ui/src/app.css', import.meta.url)), 'utf8')
  assert.doesNotMatch(css, /grid-template-rows:0fr/)
  assert.match(css, /\.dsq-body\[data-open=true\]>\.dsq-body-in\{animation:dsq-body-enter \.16s ease-out\}/)
  assert.match(css, /@keyframes dsq-body-enter\{from\{opacity:0;transform:translateY\(-4px\)\}to\{opacity:1;transform:none\}\}/)
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{[^\n]*\.dsq-chevron\{transition:none\}/)
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{[^\n]*\.dsq-body\[data-open=true\]>\.dsq-body-in\{animation:none\}/)
  assert.match(css, /body\[data-bt-effects=off\] \.dsq-chevron\{transition:none\}/)
  assert.match(css, /body\[data-bt-effects=off\] \.dsq-body\[data-open=true\]>\.dsq-body-in\{animation:none\}/)
  assert.doesNotMatch(css, /\.dsq-body\{[^}]*transition:/)
  // Quest mode lays the real header (including any goal/island height) into the
  // flex column and clears the scrollport padding, so sticky Quest headers align
  // with the header/island bottom at every state without hardcoded island heights.
  assert.match(css, /\.dsb-main:has\(\.dsq-view\) \.dsb-head\{position:relative;inset:auto;flex:none\}/)
  assert.match(css, /\.dsb-main:has\(\.dsq-view\) \.dsb-head::before\{content:none\}/)
  assert.match(css, /\.dsb-main:has\(\.dsq-view\) \.bt-head\{height:auto;min-height:40px;align-items:flex-start\}/)
  assert.match(css, /\.dsb-main:has\(\.dsq-view\) \.bt-head>:not\(\.bt-island\):not\(\.bt-pill\)\{margin-top:6px\}/)
  assert.match(css, /body \.dsb-main:has\(\.dsq-view\):not\(\[data-classic\]\) \.dsb-scroll\{padding-top:0\}/)
  assert.match(css, /body \.dsb-main:has\(\.dsq-view\):not\(\[data-classic\]\) \.dsb-column\{padding-top:20px\}/)
  assert.match(css, /\.dsq-view\{[^}]*--dsq-sticky-top:0px\}/)
  assert.doesNotMatch(css, /--dsq-sticky-top:calc\((?:102|132)px/)
  // Three stacked --bt-main fills stay opaque even when background mode's --bt-main is 94% alpha.
  assert.match(css, /\.dsq-quest\[data-open=true\]>\.dsq-head\{[^}]*top:var\(--dsq-sticky-top\);z-index:4;background:linear-gradient\(var\(--bt-main\),var\(--bt-main\)\),linear-gradient\(var\(--bt-main\),var\(--bt-main\)\),var\(--bt-main\)/)
  assert.match(css, /\.dsq-quest\[data-open=true\]>\.dsq-head:hover\{background:[^}]*linear-gradient\(var\(--bt-main\),var\(--bt-main\)\),linear-gradient\(var\(--bt-main\),var\(--bt-main\)\),var\(--bt-main\)/)
})

test('QuestTranscript expands and collapses immediately while keeping collapsed rows unmounted', async () => {
  installMiniDom()
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const rows = [
    { kind: 'user', key: 'u1', turn: 1, text: '[q_aaaaaaaa] First question' },
    { kind: 'assistant', key: 'a1', turn: 1, texts: ['[reply:q_aaaaaaaa] First answer'], reasoning: '', activity: [], images: [] },
    { kind: 'user', key: 'u2', turn: 2, text: '[q_bbbbbbbb] Second question' },
    { kind: 'assistant', key: 'a2', turn: 2, texts: ['[reply:q_bbbbbbbb] Second answer'], reasoning: '', activity: [], images: [] },
  ]
  const rendered = []
  const renderRows = (questRows) => {
    rendered.push(questRows.map(row => row.key))
    return questRows.map(row => h('div', { key: row.key, 'data-test-row': row.key }, row.text ?? (row.texts ?? []).join(' ')))
  }
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const click = (el) => {
    const key = Object.keys(el).find(name => name.startsWith('__reactProps$'))
    const props = key ? el[key] : {}
    assert.equal(typeof props.onClick, 'function')
    props.onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: el, target: el })
  }
  try {
    await act(async () => {
      root.render(h(QuestTranscript, {
        sessionId: 'quest-session',
        analysis: buildQuestAnalysis(rows),
        renderRows,
        running: false,
        readOnly: false,
        insertQuoteRef: { current: () => true },
      }))
    })
    // Closed quests never pay for rendering their rows.
    assert.deepEqual(rendered, [['u2', 'a2']])
    const earlier = container.querySelector('[data-quest-id="q_aaaaaaaa"]')
    assert.ok(earlier)
    let body = earlier.querySelector('.dsq-body')
    assert.equal(body.getAttribute('data-open'), 'false')
    assert.equal(body.hasAttribute('aria-hidden'), true)
    assert.equal(body.querySelector('.dsq-body-in'), null)
    assert.equal(body.querySelector('[data-test-row="u1"]'), null)

    await act(async () => { click(earlier.querySelector('.dsq-toggle')) })
    body = earlier.querySelector('.dsq-body')
    assert.equal(body.getAttribute('data-open'), 'true')
    assert.equal(body.hasAttribute('aria-hidden'), false)
    assert.ok(body.querySelector('.dsq-body-in'))
    assert.ok(body.querySelector('[data-test-row="u1"]'))
    assert.deepEqual(rendered, [['u2', 'a2'], ['u1', 'a1']])

    await act(async () => { click(earlier.querySelector('.dsq-toggle')) })
    body = earlier.querySelector('.dsq-body')
    assert.equal(body.getAttribute('data-open'), 'false')
    assert.equal(body.querySelector('.dsq-body-in'), null)
    assert.equal(body.querySelector('[data-test-row="u1"]'), null)
    assert.deepEqual(rendered, [['u2', 'a2'], ['u1', 'a1']])
  } finally {
    await act(async () => { root.unmount() })
    container.remove()
  }
})

test('QuestTranscript refreshes expanded rows and header copy when renderRows or locale changes', async () => {
  installMiniDom()
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const rows = [
    { kind: 'user', key: 'u2', turn: 1, text: '[q_bbbbbbbb] Second question' },
    { kind: 'assistant', key: 'a2', turn: 1, texts: ['[reply:q_bbbbbbbb] Second answer'], reasoning: '', activity: [], images: [] },
  ]
  const analysis = buildQuestAnalysis(rows)
  const rendered = []
  const makeRenderRows = prefix => (questRows) => {
    rendered.push(prefix)
    return questRows.map(row => h('div', { key: row.key, 'data-test-row': row.key }, `${prefix}:${row.text ?? (row.texts ?? []).join(' ')}`))
  }
  let activeLocale = 'en'
  const locale = {
    dicts: new Map(),
    getLocale: () => ({ active: activeLocale, locales: [{ id: 'en' }, { id: 'zh' }] }),
    register: () => () => {},
    bind: () => (key, params) => {
      const text = activeLocale === 'zh' ? `zh:${key}` : key
      return params ? text.replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match)) : text
    },
  }
  const offLocale = installLocale(locale)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () => {
      root.render(h(QuestTranscript, {
        sessionId: 'quest-session',
        analysis,
        renderRows: makeRenderRows('v1'),
        running: false,
        readOnly: false,
        insertQuoteRef: { current: () => true },
      }))
    })
    assert.deepEqual(rendered, ['v1'])
    const quest = () => container.querySelector('[data-quest-id="q_bbbbbbbb"]')
    const rowText = () => quest().querySelector('[data-test-row="a2"]').textContent
    assert.equal(rowText(), 'v1:Second answer')
    assert.equal(quest().querySelector('.dsq-state').textContent, 'Ready')
    assert.equal(quest().querySelector('.dsq-quote').getAttribute('title'), 'Quote the latest message in this quest')

    activeLocale = 'zh'
    await act(async () => {
      root.render(h(QuestTranscript, {
        sessionId: 'quest-session',
        analysis,
        renderRows: makeRenderRows('v2'),
        running: false,
        readOnly: false,
        insertQuoteRef: { current: () => true },
      }))
    })
    assert.deepEqual(rendered, ['v1', 'v2'])
    assert.equal(rowText(), 'v2:Second answer')
    assert.equal(quest().querySelector('.dsq-state').textContent, 'zh:Ready')
    assert.equal(quest().querySelector('.dsq-quote').getAttribute('title'), 'zh:Quote the latest message in this quest')
  } finally {
    await act(async () => { root.unmount() })
    container.remove()
    offLocale()
  }
})
