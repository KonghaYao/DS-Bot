import assert from 'node:assert/strict'
import { test } from 'node:test'
import { panelHasStrip, stripMenuKeys } from '../src/client/side-model.js'
import { teamActions } from '../src/client/team-actions.js'

function fakeSource(initial) {
  let state = initial
  return {
    getSnapshot: () => state,
    set: (updater) => { state = typeof updater === 'function' ? updater(state) : updater },
  }
}

test('teamActions task deck, right-panel read-only task viewer, stopTask, sendTask, readTask, and panelHasStrip', async () => {
  const calls = []
  const ui = fakeSource({ details: null, view: 'details', task: null, taskDeck: null, approvalOpen: 'a', goalOpen: 'r1', goalCompose: null, menu: null, palette: null })
  const roster = fakeSource({ byId: { a: { id: 'a' } }, roomsById: {}, sideChats: {} })
  const actions = teamActions({
    call: async (name, body) => { calls.push([name, body]); return { ok: true } },
    after: p => p,
    partFor: id => id,
    roster,
    ui,
    live: fakeSource({}),
    cards: fakeSource({}),
    heldCards: fakeSource({}),
    turnClock: fakeSource({}),
  })

  assert.equal(panelHasStrip(false, 0, 0, true), true)
  assert.equal(panelHasStrip(false, 0, 0, false), false)
  assert.deepEqual(stripMenuKeys({ canBrowse: false, canSide: false, canTerminal: true, canFiles: false }), ['terminal'])
  assert.deepEqual(stripMenuKeys({ canBrowse: false, canSide: false, canTerminal: false, canFiles: false }), [])
  assert.deepEqual(stripMenuKeys({ canBrowse: true, canSide: true, canTerminal: true, canFiles: false }), ['new-tab', 'side', 'sep', 'terminal'])

  actions.openTaskDeck('a', 'k_1')
  assert.equal(ui.getSnapshot().taskDeck.targetId, 'a')
  assert.equal(ui.getSnapshot().taskDeck.taskId, 'k_1')
  assert.equal(ui.getSnapshot().approvalOpen, null)
  actions.openApproval('r1')
  assert.equal(ui.getSnapshot().approvalOpen, 'r1')
  assert.equal(ui.getSnapshot().taskDeck, null)
  actions.openTaskDeck('a', 'k_1')
  actions.toggleTaskDeck('a')
  assert.equal(ui.getSnapshot().taskDeck, null)
  actions.toggleTaskDeck('a')
  assert.equal(ui.getSnapshot().taskDeck.targetId, 'a')
  actions.toggleGoal('r1')
  assert.equal(ui.getSnapshot().taskDeck, null)
  assert.equal(ui.getSnapshot().goalOpen, 'r1')
  actions.closeTaskDeck()
  assert.equal(ui.getSnapshot().taskDeck, null)

  actions.openTask('dm-a', 'a', 'k_1')
  assert.equal(ui.getSnapshot().details, 'dm-a')
  assert.equal(ui.getSnapshot().view, 'task')
  assert.deepEqual(ui.getSnapshot().task, { botId: 'a', taskId: 'k_1' })

  // Returning to details tab without closing task, then switching chat via followPanel must clear task.
  actions.setPanelView('details')
  assert.equal(ui.getSnapshot().view, 'details')
  assert.deepEqual(ui.getSnapshot().task, { botId: 'a', taskId: 'k_1' })
  actions.followPanel('dm-b')
  assert.equal(ui.getSnapshot().details, 'dm-b')
  assert.equal(ui.getSnapshot().task, null)

  actions.openTask('dm-a', 'a', 'k_1')
  actions.closeTask()
  assert.equal(ui.getSnapshot().view, 'details')
  assert.equal(ui.getSnapshot().task, null)
  assert.equal(ui.getSnapshot().tab, null)

  // The chat's claimed-task dock opens the right-hand Task chain (or keeps it open).
  actions.openTaskChain('159', 'dm-a')
  assert.equal(ui.getSnapshot().details, 'dm-a')
  assert.equal(ui.getSnapshot().view, 'task-chain')
  assert.equal(ui.getSnapshot().tab, null)
  assert.equal(ui.getSnapshot().renaming, false)
  actions.openTaskChain('160', 'dm-b')
  assert.equal(ui.getSnapshot().details, 'dm-a', 'an open panel keeps its current subject')
  assert.equal(ui.getSnapshot().view, 'task-chain', 'already on Task chain keeps the view')
  actions.setPanelView('details')
  actions.openTaskChain('160', 'dm-a')
  assert.equal(ui.getSnapshot().view, 'task-chain', 'another view switches to Task chain')
  ui.set(state => ({ ...state, details: null, view: 'details' }))
  actions.openTaskChain('', 'dm-a')
  actions.openTaskChain('159')
  assert.equal(ui.getSnapshot().details, null, 'no task id or no panel subject leaves the panel closed')
  assert.equal(ui.getSnapshot().view, 'details')

  await actions.stopTask('a', 'k_1')
  await actions.sendTask('a', 'k_1', 'Focus on API tests')
  await actions.readTask('a', 'k_1', null, true)
  assert.deepEqual(calls, [
    ['bot-stop-task', { botId: 'a', taskId: 'k_1' }],
    ['bot-task-send', { botId: 'a', taskId: 'k_1', text: 'Focus on API tests' }],
    ['bot-task-read', { botId: 'a', taskId: 'k_1', steps: true }],
  ])
})

test('teamActions openAgentChat switches to Agent chat, keeps an open panel subject, and opens a closed panel on the current session', () => {
  const ui = fakeSource({ details: 'dm-a', view: 'details', renaming: false, tab: null, agentChat: null })
  const roster = fakeSource({ byId: { a: { id: 'a' }, b: { id: 'b' } }, roomsById: {}, sideChats: {} })
  const actions = teamActions({
    call: async () => true,
    after: p => p,
    partFor: id => id,
    roster,
    ui,
    live: fakeSource({}),
    cards: fakeSource({}),
    heldCards: fakeSource({}),
    turnClock: fakeSource({}),
  })
  actions.openAgentChat('b', 'dm-other')
  assert.equal(ui.getSnapshot().details, 'dm-a', 'an open panel keeps its current subject')
  assert.equal(ui.getSnapshot().view, 'agent-chat')
  assert.equal(ui.getSnapshot().agentChat, 'b')
  assert.equal(ui.getSnapshot().tab, null)
  assert.equal(ui.getSnapshot().renaming, false)

  actions.openAgentChat('a', 'dm-other')
  assert.equal(ui.getSnapshot().details, 'dm-a')
  assert.equal(ui.getSnapshot().view, 'agent-chat')
  assert.equal(ui.getSnapshot().agentChat, 'a', 'clicking another assignee switches the target Bot')

  actions.setPanelView('details')
  assert.equal(ui.getSnapshot().view, 'details')
  actions.openAgentChat('b', 'dm-other')
  assert.equal(ui.getSnapshot().view, 'agent-chat')

  ui.set(state => ({ ...state, details: null, view: 'details', agentChat: null }))
  actions.openAgentChat('b', 'dm-b')
  assert.equal(ui.getSnapshot().details, 'dm-b', 'a closed panel opens on the current conversation')
  assert.equal(ui.getSnapshot().view, 'agent-chat')
  assert.equal(ui.getSnapshot().agentChat, 'b')

  ui.set(state => ({ ...state, details: null, view: 'details', agentChat: null }))
  actions.openAgentChat('b')
  assert.equal(ui.getSnapshot().details, null, 'no panel subject leaves the panel closed')
  assert.equal(ui.getSnapshot().view, 'details')

  ui.set(state => ({ ...state, details: 'dm-a', view: 'details' }))
  actions.openAgentChat('', 'dm-a')
  actions.openAgentChat(null, 'dm-a')
  actions.openAgentChat('   ', 'dm-a')
  assert.equal(ui.getSnapshot().details, 'dm-a')
  assert.equal(ui.getSnapshot().view, 'details', 'empty Bot ids are ignored')
})

test('teamActions openTaskTimeline opens the task timeline, keeps an open panel subject, and opens a closed panel on the current session', () => {
  const ui = fakeSource({ details: 'dm-a', view: 'details', renaming: false, tab: null, agentChat: null, taskTimeline: null })
  const roster = fakeSource({ byId: { a: { id: 'a' }, b: { id: 'b' } }, roomsById: {}, sideChats: {} })
  const actions = teamActions({
    call: async () => true,
    after: p => p,
    partFor: id => id,
    roster,
    ui,
    live: fakeSource({}),
    cards: fakeSource({}),
    heldCards: fakeSource({}),
    turnClock: fakeSource({}),
  })
  actions.openTaskTimeline('159', 'dm-other')
  assert.equal(ui.getSnapshot().details, 'dm-a', 'an open panel keeps its current subject')
  assert.equal(ui.getSnapshot().view, 'task-timeline')
  assert.equal(ui.getSnapshot().taskTimeline, '159')
  assert.equal(ui.getSnapshot().tab, null)
  assert.equal(ui.getSnapshot().renaming, false)

  actions.openTaskTimeline('160', 'dm-other')
  assert.equal(ui.getSnapshot().details, 'dm-a')
  assert.equal(ui.getSnapshot().view, 'task-timeline')
  assert.equal(ui.getSnapshot().taskTimeline, '160', 'clicking another task switches the timeline target')

  actions.setPanelView('details')
  assert.equal(ui.getSnapshot().view, 'details')
  actions.openTaskTimeline('159', 'dm-other')
  assert.equal(ui.getSnapshot().view, 'task-timeline')
  assert.equal(ui.getSnapshot().taskTimeline, '159')

  ui.set(state => ({ ...state, details: null, view: 'details', taskTimeline: null, panelYield: true }))
  actions.openTaskTimeline('161', 'dm-b')
  assert.equal(ui.getSnapshot().details, 'dm-b', 'a closed panel opens on the current conversation')
  assert.equal(ui.getSnapshot().view, 'task-timeline')
  assert.equal(ui.getSnapshot().taskTimeline, '161')
  assert.equal(ui.getSnapshot().panelYield, true, 'a yielded panel stays yielded')

  ui.set(state => ({ ...state, details: null, view: 'details', taskTimeline: null }))
  actions.openTaskTimeline('162')
  assert.equal(ui.getSnapshot().details, null, 'no panel subject leaves the panel closed')
  assert.equal(ui.getSnapshot().view, 'details')
  assert.equal(ui.getSnapshot().taskTimeline, null)

  ui.set(state => ({ ...state, details: 'dm-a', view: 'details', taskTimeline: 'keep' }))
  actions.openTaskTimeline('', 'dm-a')
  actions.openTaskTimeline(null, 'dm-a')
  actions.openTaskTimeline('   ', 'dm-a')
  assert.equal(ui.getSnapshot().details, 'dm-a')
  assert.equal(ui.getSnapshot().view, 'details', 'empty task ids are ignored')
  assert.equal(ui.getSnapshot().taskTimeline, 'keep')
})
