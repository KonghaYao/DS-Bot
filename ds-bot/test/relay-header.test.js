import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

test('relay previews keep only a short opening for the inline line and leave the full summary to the tooltip', () => {
  const full = relaySummary(`[Reply from Chief]\n${'word '.repeat(60)}end`)
  assert.ok(full.length > 120)
  assert.ok(full.endsWith('end'))
  const preview = relayPreview(`[Reply from Chief]\n${'word '.repeat(60)}end`)
  assert.equal(preview, `${full.slice(0, 24).trimEnd()}…`)
  assert.ok(preview.length <= 25)
  assert.ok(preview.length >= 20)
  assert.ok(preview.endsWith('…'))
  assert.equal(relayPreview(full, 10), `${full.slice(0, 10).trimEnd()}…`)
  assert.equal(relayPreview('x'.repeat(24)), 'x'.repeat(24))
  assert.equal(relayPreview('x'.repeat(24)).length, 24)
  assert.equal(relayPreview(`${'x'.repeat(24)}y`), `${'x'.repeat(24)}…`)
})

test('event previews render as one inline ellipsis line inside the left-aligned event row', () => {
  const css = readFileSync(new URL('../src/client/styles.js', import.meta.url), 'utf8')
  const rowRule = /\.bt-event:not\(\.dsb-tool\)\{[^}]*\}/.exec(css)?.[0] ?? ''
  assert.ok(rowRule, 'event row rule exists')
  assert.match(rowRule, /display:flex/)
  assert.match(rowRule, /justify-content:flex-start/)
  assert.doesNotMatch(rowRule, /justify-content:center/)
  const rule = /\.bt-event:not\(\.dsb-tool\)>span\.bt-event-preview\{[^}]*\}/.exec(css)?.[0] ?? ''
  assert.ok(rule, 'event preview rule exists')
  assert.match(rule, /white-space:nowrap/)
  assert.match(rule, /text-overflow:ellipsis/)
  assert.match(rule, /overflow:hidden/)
  assert.match(rule, /flex:0 1 auto/)
  assert.doesNotMatch(rule, /flex:1 1 100%|-webkit-line-clamp|-webkit-box|display:block/)
  assert.match(css, /\.bt-event:not\(\.dsb-tool\):has\(>\.bt-event-preview\)\{flex-wrap:nowrap/)
  assert.match(css, /\.bt-event:not\(\.dsb-tool\)>span\.bt-event-preview::before\{content:'·'/)
  assert.match(css, /\.bt-event button\.bt-event-whole\{min-width:0;max-width:100%;padding:4px 6px\}/, 'the event line button has no avatar-induced left indent')
  assert.doesNotMatch(css, /\.bt-event-whole>span:first-child:not\(\.bt-mark\)/, 'the old avatar spacing rule is gone')
  assert.match(css, /\.bt-event-whole>\.bt-event-name\{[^}]*min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap/)
  const failCss = readFileSync(new URL('../src/client/turn-error.js', import.meta.url), 'utf8')
  assert.match(failCss, /\.bt-event\.bt-fail-row\{margin:6px auto;max-width:min\(580px,92%\);text-align:left/)
})
