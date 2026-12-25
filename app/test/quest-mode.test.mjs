import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  ensureQuestMode,
  getQuestModeState,
  questRpc,
  readArchivedQuests,
  refreshQuestMode,
  reportQuestQuote,
  resetQuestModeStore,
  setQuestMode,
  writeArchivedQuests,
} from '../ui/src/quest-mode.js'

function mockFetch(handler) {
  const previous = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body)
    calls.push({ url, options, body })
    return handler(body, calls)
  }
  return {
    calls,
    restore() {
      if (previous === undefined) delete globalThis.fetch
      else globalThis.fetch = previous
    },
  }
}

const ok = value => ({ ok: true, status: 200, json: async () => ({ ok: true, value }) })

test('questRpc posts to the host route and returns its value', async () => {
  resetQuestModeStore()
  const fetch = mockFetch(body => ok({ method: body.method, args: body.args }))
  try {
    const value = await questRpc('state', { sessionId: 's1' })
    assert.deepEqual(value, { method: 'state', args: { sessionId: 's1' } })
    assert.equal(fetch.calls.length, 1)
    assert.equal(fetch.calls[0].url, 'quest/rpc')
    assert.equal(fetch.calls[0].options.method, 'POST')
    assert.equal(fetch.calls[0].options.credentials, 'same-origin')
    assert.equal(fetch.calls[0].options.headers['content-type'], 'application/json')
  } finally {
    fetch.restore()
  }
})

test('the quest mode store loads and toggles through the host RPC', async () => {
  resetQuestModeStore()
  let serverOn = false
  const fetch = mockFetch((body) => {
    if (body.method === 'state') return ok({ on: serverOn })
    if (body.method === 'setMode') {
      serverOn = body.args.on === true
      return ok({ on: serverOn })
    }
    throw new Error(`unexpected ${body.method}`)
  })
  try {
    ensureQuestMode('s1')
    assert.equal(getQuestModeState('s1').status, 'loading')
    await refreshQuestMode('s1')
    assert.deepEqual(getQuestModeState('s1'), { status: 'ready', on: false, busy: false, error: null })
    await setQuestMode('s1', true)
    assert.deepEqual(getQuestModeState('s1'), { status: 'ready', on: true, busy: false, error: null })
    assert.deepEqual(fetch.calls.map(call => call.body.method), ['state', 'setMode'])
    assert.deepEqual(fetch.calls[1].body.args, { sessionId: 's1', on: true })
  } finally {
    fetch.restore()
    resetQuestModeStore()
  }
})

test('a failed setMode restores the previous state with the host error', async () => {
  resetQuestModeStore()
  const fetch = mockFetch((body) => {
    if (body.method === 'state') return ok({ on: false })
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: false, error: { code: 'TURN_RUNNING', message: 'Finish the current turn before changing Quest mode.' } }),
    }
  })
  try {
    await refreshQuestMode('s2')
    await assert.rejects(() => setQuestMode('s2', true), /Finish the current turn/)
    const state = getQuestModeState('s2')
    assert.equal(state.status, 'ready')
    assert.equal(state.on, false)
    assert.equal(state.busy, false)
    assert.match(state.error, /Finish the current turn/)
  } finally {
    fetch.restore()
    resetQuestModeStore()
  }
})

test('reportQuestQuote only sends valid quest ids', async () => {
  const fetch = mockFetch(body => ok(null))
  try {
    await reportQuestQuote('s1', 'quoted text', 'not-a-quest')
    assert.equal(fetch.calls.length, 0)
    await reportQuestQuote('s1', 'quoted text', 'q_1a2b3c4d')
    assert.equal(fetch.calls.length, 1)
    assert.deepEqual(fetch.calls[0].body, {
      method: 'quoteInserted',
      args: { sessionId: 's1', text: 'quoted text', questId: 'q_1a2b3c4d' },
    })
  } finally {
    fetch.restore()
  }
})

test('Quest mode button and toggle sources are gone, and ordinary Bot chats default to Quest', () => {
  assert.equal(existsSync(new URL('../ui/src/quest-mode-button.js', import.meta.url)), false)
  const appJs = readFileSync(new URL('../ui/src/app.js', import.meta.url), 'utf8')
  assert.doesNotMatch(appJs, /quest-mode-button|LazyQuestModeButton|data-quest-toggle/)
  const appCss = readFileSync(new URL('../ui/src/app.css', import.meta.url), 'utf8')
  assert.doesNotMatch(appCss, /\.bt-quest-toggle|data-quest-toggle/)
  const chatJs = readFileSync(new URL('../ui/src/chat.js', import.meta.url), 'utf8')
  assert.doesNotMatch(chatJs, /quest-mode-state|useQuestModeState|questState/)
  assert.match(chatJs, /const mainBotId = hooks\.useRoster\(value => value\.mainBotId\)/)
  assert.match(chatJs, /const questActive = !isRoom && !isClassic && !isViewingSubagent && bot !== undefined && mainBotId === bot\.id/)
  const questJs = readFileSync(fileURLToPath(new URL('../../ds-bot/src/client/quest.js', import.meta.url)), 'utf8')
  assert.doesNotMatch(questJs, /\.dq-mode-toggle|dq-mode-state|QuestModeToggle|installModeToggles|mode\.exit|mode\.enter/)
  // Quest header title and kicker use normal weight, not bold.
  assert.match(appCss, /\.dsq-title\{[^}]*font-weight:400[^}]*\}/)
  assert.match(appCss, /\.dsq-kicker\{[^}]*font-weight:400[^}]*\}/)
  assert.doesNotMatch(appCss, /\.dsq-head[^{]*\{[^}]*font-weight:(?:500|600|650|700)/)
})

test('archived quest ids stay per session', () => {
  const previousWindow = globalThis.window
  const map = new Map()
  globalThis.window = {
    localStorage: {
      getItem: key => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => { map.set(key, String(value)) },
    },
  }
  try {
    assert.deepEqual(readArchivedQuests('s1'), [])
    writeArchivedQuests('s1', new Set(['q_aaaaaaaa', 'q_bbbbbbbb']))
    writeArchivedQuests('s2', new Set(['q_cccccccc']))
    assert.deepEqual(readArchivedQuests('s1'), ['q_aaaaaaaa', 'q_bbbbbbbb'])
    assert.deepEqual(readArchivedQuests('s2'), ['q_cccccccc'])
    writeArchivedQuests('s1', new Set())
    assert.deepEqual(readArchivedQuests('s1'), [])
    assert.deepEqual(readArchivedQuests('s2'), ['q_cccccccc'])
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})
