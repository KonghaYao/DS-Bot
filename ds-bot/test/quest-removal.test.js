import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('the Quest host plugin is removed from the package and bundle patch', () => {
  const pkg = JSON.parse(read('../package.json'))
  const patch = read('../cordis.patch.yml')
  assert.equal(existsSync(new URL('../src/quest', import.meta.url)), false)
  assert.equal(Object.hasOwn(pkg.exports, './quest'), false)
  assert.equal(pkg.files.includes('src/quest/'), false)
  assert.doesNotMatch(patch, /ds-bot\/quest|id:\s*quest\b/)
})

test('host steer, store and prompt rules carry no Quest protocol integration', () => {
  for (const path of ['../src/host/steer.js', '../src/host/store.js', '../src/host/prompt.js', '../src/host/team-templates.js']) {
    assert.doesNotMatch(read(path), /\bQuest\b|Quest 模式|dsBotQuestMode|questOn|promoteQuest|isMainChat/, path)
  }
})

test('the Quest documentation and attributions are removed', () => {
  assert.equal(existsSync(new URL('../../docs/quest.md', import.meta.url)), false)
  assert.doesNotMatch(read('../../README.md'), /Quest/)
  assert.doesNotMatch(read('../../README.zh.md'), /Quest/)
  assert.doesNotMatch(read('../../ds-bot/README.md'), /Quest/)
  assert.doesNotMatch(read('../../app/README.md'), /Quest/)
  assert.doesNotMatch(read('../../NOTICE'), /dsh-quest|Quest mode/)
})
