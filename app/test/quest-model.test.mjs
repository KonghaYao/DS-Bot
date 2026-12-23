import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildQuestAnalysis,
  cleanAssistantRow,
  cleanUserText,
  parseReplyQuestTag,
  parseUserQuestTag,
  quoteTextsOf,
  stripQuestTags,
  textWithoutQuotes,
} from '../ui/src/quest-model.js'

test('Quest protocol helpers parse tags and hide quotes', () => {
  assert.deepEqual(parseUserQuestTag('[q_1a2b3c4d] Hello'), { state: 'marked', questId: 'q_1a2b3c4d', body: 'Hello' })
  assert.deepEqual(parseUserQuestTag('plain prompt'), { state: 'unmarked', questId: null, body: 'plain prompt' })
  assert.deepEqual(parseReplyQuestTag('[reply:q_1A2B3C4D]\nReply'), { state: 'marked', questId: 'q_1a2b3c4d', body: 'Reply' })
  assert.equal(stripQuestTags('[q_1a2b3c4d] hi [reply:q_1a2b3c4d] there'), 'hi there')

  const quoted = '[q_1a2b3c4d] > earlier line\n\nFollow up'
  assert.equal(cleanUserText(quoted).text, 'Follow up')
  assert.equal(textWithoutQuotes('before\n> quoted\n\nafter'), 'before\nafter')

  const source = '> quoted\n\n```\n> code stays\n```'
  assert.deepEqual(quoteTextsOf(source), ['quoted'])
  assert.equal(cleanUserText('[q_1a2b3c4d] ' + source).text, '```\n> code stays\n```')

  const streaming = cleanAssistantRow({ kind: 'assistant', streaming: true, texts: ['[reply:q_1a2b3c4d] Hello', '', 'World'] })
  assert.deepEqual(streaming.texts, ['Hello', 'World'])
  assert.deepEqual(cleanAssistantRow({ kind: 'assistant', streaming: true, texts: ['[reply:q_'] }).texts, [])
})

test('buildQuestAnalysis groups tagged prompts, continuations and native rows', () => {
  const rows = [
    { kind: 'user', key: 'h1', text: 'Old hello' },
    { kind: 'assistant', key: 'h2', texts: ['Old reply'], reasoning: '', activity: [], images: [] },
    { kind: 'user', key: 'u1', turn: 1, text: '[q_aaaaaaaa] First question' },
    { kind: 'assistant', key: 'a1', turn: 1, texts: ['[reply:q_aaaaaaaa] Hello there'], reasoning: '', activity: [], images: [] },
    { kind: 'tool', key: 't1', turn: 1, block: { name: 'show_view' } },
    { kind: 'user', key: 'u2', turn: 2, text: '[q_aaaaaaaa] > First question\n\nFollow up' },
    { kind: 'assistant', key: 'a2', turn: 2, texts: ['[reply:q_aaaaaaaa] Second reply'], reasoning: '', activity: [], images: [] },
    { kind: 'user', key: 'u3', turn: 3, text: '[q_bbbbbbbb] Next quest' },
    { kind: 'assistant', key: 'a3', turn: 3, texts: ['[reply:q_bbbbbbbb] Done'], reasoning: '', activity: [], images: [] },
    { kind: 'turn-error', key: 'e1', turn: 3, error: { message: 'failed' } },
  ]
  const analysis = buildQuestAnalysis(rows)
  assert.deepEqual(analysis.history.map(row => row.key), ['h1', 'h2'])
  assert.deepEqual(analysis.quests.map(quest => quest.id), ['q_aaaaaaaa', 'q_bbbbbbbb'])

  const first = analysis.quests[0]
  assert.equal(first.title, 'First question')
  assert.equal(first.hostId, 'q_aaaaaaaa')
  assert.deepEqual(first.rows.map(row => row.key), ['u1', 'a1', 't1', 'u2', 'a2'])
  assert.equal(first.rows[0].text, 'First question')
  assert.equal(first.rows[3].text, 'Follow up')
  assert.deepEqual(first.rows[1].texts, ['Hello there'])
  assert.equal(first.rows[2].block.name, 'show_view')
  assert.equal(first.quote.text, 'Second reply')
  assert.equal(first.quote.hostId, 'q_aaaaaaaa')
  assert.equal(first.tone, null)
  assert.equal(first.live, false)

  const second = analysis.quests[1]
  assert.equal(second.title, 'Next quest')
  assert.deepEqual(second.rows.map(row => row.key), ['u3', 'a3', 'e1'])
  assert.equal(second.tone, 'error')
})

test('Quest analysis handles streaming, unmarked replies and legacy untagged prompts', () => {
  const streaming = buildQuestAnalysis([
    { kind: 'user', key: 'u1', text: '[q_cccccccc] Streaming' },
    { kind: 'assistant', key: 'live', streaming: true, texts: ['[reply:q_'], reasoning: '', activity: [], images: [] },
  ])
  assert.equal(streaming.quests.length, 1)
  assert.equal(streaming.quests[0].live, true)
  assert.deepEqual(streaming.quests[0].rows[1].texts, [])

  const untagged = buildQuestAnalysis([
    { kind: 'user', key: 'u0', text: '[q_dddddddd] Start' },
    { kind: 'assistant', key: 'a0', texts: ['Reply without tag'], reasoning: '', activity: [], images: [] },
    { kind: 'user', key: 'u1', text: 'Legacy prompt without tag' },
    { kind: 'assistant', key: 'a1', texts: ['Legacy reply'], reasoning: '', activity: [], images: [] },
  ])
  assert.equal(untagged.quests.length, 2)
  assert.equal(untagged.quests[0].rows[1].texts[0], 'Reply without tag')
  const synthetic = untagged.quests[1]
  assert.match(synthetic.id, /^q_[0-9a-f]{8}$/)
  assert.notEqual(synthetic.id, 'q_dddddddd')
  assert.equal(synthetic.hostId, null)
  assert.equal(synthetic.title, 'Legacy prompt without tag')
  assert.deepEqual(synthetic.rows.map(row => row.key), ['u1', 'a1'])
})

test('Quest analysis puts pre-quest messages in history and strips quote tags from titles', () => {
  const quotedOnly = buildQuestAnalysis([
    { kind: 'user', key: 'u1', text: '[q_eeeeeeee] > The quoted source text' },
    { kind: 'assistant', key: 'a1', texts: ['[reply:q_eeeeeeee] Answer'], reasoning: '', activity: [], images: [] },
  ])
  assert.equal(quotedOnly.quests.length, 1)
  assert.equal(quotedOnly.quests[0].rows[0].text, '')
  assert.equal(quotedOnly.quests[0].title, 'The quoted source text')

  const historyOnly = buildQuestAnalysis([
    { kind: 'user', key: 'u1', text: 'Plain old prompt' },
    { kind: 'assistant', key: 'a1', texts: ['Plain old reply'], reasoning: '', activity: [], images: [] },
  ])
  assert.equal(historyOnly.quests.length, 0)
  assert.deepEqual(historyOnly.history.map(row => row.key), ['u1', 'a1'])
})
