import assert from 'node:assert/strict'
import { test } from 'node:test'
import { relayPreview, relaySummary, stripHeader } from '../src/client/text.js'

test('relay headers with brackets in a Bot or group name leave the body intact', () => {
  const body = 'Hello [team]\n[notes](https://example.test)\n[Keep this line]'
  for (const name of ['Writer', 'R]2', 'A]B]C', 'A[B]C', '[Ops]', '普通[助理]']) {
    for (const header of [
      `[Message from ${name}]`,
      `[Reply from ${name}]`,
      `[Group post from ${name}]`,
      `[Group chat "${name}" · replies to your post]`,
      `[Reply from Writer · for the work ${name} asked you for; your answer goes to ${name} once everything you handed on is back]`,
    ]) {
      assert.equal(stripHeader(`${header}\n${body}`), body, header)
      assert.equal(stripHeader(`${header}\r\n${body}`), body, header)
    }
  }
})

test('a single-line relay keeps its inline body, including later brackets', () => {
  for (const header of ['[Message from Writer]', '[Group post from Writer]', '[Bot team setup]']) {
    assert.equal(stripHeader(`${header} Hello [team]`), ' Hello [team]')
    assert.equal(stripHeader(header), '')
  }
})

test('a header strip never reaches into a later body line or unrelated bracketed text', () => {
  for (const text of ['[Message from Writer\n[Keep this line]', '[Someone else]\nHello', 'Hello\n[Message from Writer]']) {
    assert.equal(stripHeader(text), text)
  }
})

test('relay summaries drop generated headers and fold whitespace into one line', () => {
  for (const header of [
    '[Message from R]2]',
    '[Reply from Writer · for the work Chief asked you for]',
    '[Work #W97 from Chief · reply closes work; call ask_back if blocked]',
    '[Work #W12 completed by Writer · closed]',
    '[Stopped by Chief · no reply needed]',
    '[Question from Chief · wait q1]',
    '[Note from Chief · FYI only, no reply needed]',
  ]) {
    assert.equal(relaySummary(`${header}\nline one\n\n  line two\tline three  `), 'line one line two line three', header)
  }
  assert.equal(relaySummary('  single line  '), 'single line')
  assert.equal(relaySummary('[Message from Writer]'), '')
  assert.equal(relaySummary('[Reply from Writer] body [note]'), 'body [note]')
  assert.equal(relaySummary(''), '')
  assert.equal(relaySummary(undefined), '')
  assert.equal(relayPreview(42), '')
})

test('relay previews cut long summaries with an ellipsis and keep the full summary', () => {
  const full = relaySummary(`[Reply from Chief]\n${'word '.repeat(60)}end`)
  assert.ok(full.length > 120)
  assert.ok(full.endsWith('end'))
  const preview = relayPreview(`[Reply from Chief]\n${'word '.repeat(60)}end`)
  assert.equal(preview, `${full.slice(0, 120).trimEnd()}…`)
  assert.ok(preview.length <= 121)
  assert.ok(preview.endsWith('…'))
  assert.equal(relayPreview(full, 10), `${full.slice(0, 10).trimEnd()}…`)
  assert.equal(relayPreview('x'.repeat(120)), 'x'.repeat(120))
  assert.equal(relayPreview(`${'x'.repeat(120)}y`), `${'x'.repeat(120)}…`)
})
