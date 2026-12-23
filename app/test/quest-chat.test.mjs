import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { test } from 'node:test'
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

test('QuestTranscript omits earlier history and shows the empty state', () => {
  const history = mountQuest([
    { kind: 'user', key: 'h1', text: 'Old prompt' },
    { kind: 'assistant', key: 'h2', texts: ['Old answer'], reasoning: '', activity: [], images: [] },
  ])
  assert.doesNotMatch(history, /Earlier history/)
  assert.doesNotMatch(history, /data-test-row="h1"/)
  assert.match(history, /No quests yet/)

  const empty = mountQuest([])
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
