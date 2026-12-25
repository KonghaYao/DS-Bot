// Agent Chat Side App: one Bot's own chat inside the right-hand BotPanel. It reads
// the existing history through `chat`, polls while visible, loads earlier pages,
// and sends through the shared team action to the Bot's current part.
import { createElement as h, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { call } from './api.js'
import { keepDraftText, readDraftText } from './draft-keep.js'
import { MarkdownText } from './dsh-primitives.js'
import { hostText, mdLabels, t } from './i18n.js'
import { ArrowUpIcon } from './icons.js'
import { BotMark } from './mark.js'
import { isImeComposing, runningEnterMode, sendsOnEnter, submitModeForKey } from './enter-key.js'

export const AGENT_CHAT_POLL_MS = 3000
const INPUT_MAX_HEIGHT = 160
const NO_STATUS = () => false
const EMPTY_ITEMS = []

function errorMessageOf(error) {
  if (error && typeof error.message === 'string' && error.message.trim() !== '') return error.message.trim()
  return String(error ?? 'Request failed')
}

function sendErrorText(failure) {
  const message = hostText(errorMessageOf(failure))
  return message === '' ? t('Failed to send') : `${t('Failed to send')}: ${message}`
}

function itemField(value) {
  return typeof value === 'string' ? value : ''
}

function itemBaseKey(item) {
  if (Number.isFinite(item?.seq)) return `s:${item.seq}:${item.time ?? ''}:${item.kind ?? ''}`
  if (item?.kind === 'view') return `v:${item.callId ?? item.id ?? item.time ?? ''}`
  if (item?.kind === 'divider') return `d:${item.time ?? ''}`
  return `${item?.kind ?? 'x'}:${item?.time ?? ''}:${itemField(item?.text).length}:${itemField(item?.text).slice(0, 24)}`
}

/** Merge two chronological pages, replacing items that share a key and keeping page order. */
export function mergeChatItems(older, newer) {
  const merged = new Map()
  const append = (list) => {
    const counts = new Map()
    for (const item of Array.isArray(list) ? list : []) {
      if (!item || typeof item !== 'object') continue
      const base = itemBaseKey(item)
      const occurrence = counts.get(base) ?? 0
      counts.set(base, occurrence + 1)
      const key = `${base}#${occurrence}`
      if (merged.has(key)) merged.delete(key)
      merged.set(key, item)
    }
  }
  append(older)
  append(newer)
  return [...merged.values()]
}

function AgentChatRow({ item, bot, labels }) {
  if (item?.kind === 'divider') return h('div', { className: 'bt-agentchat-divider', role: 'separator' })
  const text = itemField(item?.text)
  if (text === '') return null
  if (item.kind === 'user') {
    return h('div', { className: 'bt-agentchat-row', 'data-role': 'user' },
      h('div', { className: 'bt-agentchat-md bt-agentchat-user' },
        h(MarkdownText, { text, labels, variant: 'compact' })))
  }
  if (item.kind === 'bot') {
    return h('div', { className: 'bt-agentchat-row', 'data-role': 'bot' },
      h('span', { className: 'bt-agentchat-face', 'aria-hidden': true }, h(BotMark, { bot: bot ?? { id: 'agent' }, size: 20 })),
      h('div', { className: 'bt-agentchat-md bt-agentchat-bot' },
        h(MarkdownText, { text, labels, variant: 'compact' })))
  }
  return null
}

export function AgentChatView({
  botId,
  roster,
  actions,
  visible = true,
  useSessionStatus = NO_STATUS,
  pollMs = AGENT_CHAT_POLL_MS,
}) {
  const listedBot = botId ? (roster?.byId?.[botId] ?? (roster?.bots ?? []).find(item => item?.id === botId)) : undefined
  const targetId = listedBot?.id ?? (typeof botId === 'string' ? botId : '')
  const bot = listedBot ?? (targetId ? { id: targetId, name: targetId } : undefined)
  const readOnly = Boolean(roster?.readOnly)
  const activePart = bot?.sessionId ?? bot?.id ?? targetId
  const running = useSessionStatus(map => map?.get?.(activePart)?.running === true)
  const draftKey = targetId ? `agent-chat:${targetId}` : ''

  const [draft, setDraft] = useState(() => (draftKey ? readDraftText(draftKey) : ''))
  const [items, setItems] = useState(EMPTY_ITEMS)
  const [cursor, setCursor] = useState(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [earlierBusy, setEarlierBusy] = useState(false)
  const [earlierError, setEarlierError] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')

  const aliveRef = useRef(true)
  const targetRef = useRef(targetId)
  targetRef.current = targetId
  const draftRef = useRef(draft)
  const cursorRef = useRef(null)
  const loadedEarlierRef = useRef(false)
  const loadedRef = useRef(false)
  loadedRef.current = loaded
  const latestSeqRef = useRef(0)
  const latestRunningRef = useRef(false)
  const latestControllerRef = useRef(null)
  const earlierBusyRef = useRef(false)
  const earlierControllerRef = useRef(null)
  const sendingRef = useRef(false)
  const inputRef = useRef(null)
  const scrollRef = useRef(null)
  const earlierAnchorRef = useRef(null)
  const followBottomRef = useRef(true)
  const nearBottomRef = useRef(true)
  const loadLatestRef = useRef(null)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      latestSeqRef.current += 1
      latestControllerRef.current?.abort?.()
      earlierControllerRef.current?.abort?.()
      latestControllerRef.current = null
      earlierControllerRef.current = null
    }
  }, [])

  const setDraftText = useCallback((next) => {
    draftRef.current = next
    setDraft(next)
    setSendError('')
    if (draftKey) keepDraftText({ chatId: draftKey, part: draftKey, text: next })
  }, [draftKey])

  const loadLatest = useCallback(async ({ quiet = false, force = false } = {}) => {
    if (!targetId || !aliveRef.current) return
    if (latestRunningRef.current && !force) return
    latestControllerRef.current?.abort?.()
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    latestControllerRef.current = controller
    latestRunningRef.current = true
    const seq = latestSeqRef.current + 1
    latestSeqRef.current = seq
    const signal = controller?.signal
    if (!quiet) setError('')
    try {
      const page = await call('chat', { botId: targetId }, signal)
      if (!aliveRef.current || seq !== latestSeqRef.current || signal?.aborted) return
      const pageItems = Array.isArray(page?.items) ? page.items : []
      if (!loadedRef.current || nearBottomRef.current) followBottomRef.current = true
      setItems(previous => mergeChatItems(previous, pageItems))
      if (!loadedEarlierRef.current) {
        const nextCursor = page?.cursor ?? null
        cursorRef.current = nextCursor
        setCursor(nextCursor)
      }
      setLoaded(true)
      setError('')
    } catch (failure) {
      if (signal?.aborted || failure?.name === 'AbortError') return
      if (!aliveRef.current || seq !== latestSeqRef.current) return
      setError(errorMessageOf(failure))
      setLoaded(true)
    } finally {
      if (latestSeqRef.current === seq) {
        latestRunningRef.current = false
        if (latestControllerRef.current === controller) latestControllerRef.current = null
      }
    }
  }, [targetId])
  loadLatestRef.current = loadLatest

  useEffect(() => {
    setItems(EMPTY_ITEMS)
    setCursor(null)
    setLoaded(false)
    setError('')
    setEarlierError('')
    setSendError('')
    setSending(false)
    sendingRef.current = false
    earlierBusyRef.current = false
    setEarlierBusy(false)
    earlierControllerRef.current?.abort?.()
    earlierControllerRef.current = null
    cursorRef.current = null
    loadedEarlierRef.current = false
    followBottomRef.current = true
    nearBottomRef.current = true
    draftRef.current = draftKey ? readDraftText(draftKey) : ''
    setDraft(draftRef.current)
    if (!targetId) return undefined
    void loadLatestRef.current?.({ quiet: false, force: true })
    return undefined
  }, [targetId, draftKey])

  useEffect(() => {
    if (!targetId || !visible) return undefined
    let disposed = false
    const poll = () => {
      if (disposed || !aliveRef.current) return
      if (typeof document !== 'undefined' && document.hidden) return
      void loadLatestRef.current?.({ quiet: true })
    }
    const timer = typeof setInterval === 'function' ? setInterval(poll, pollMs) : null
    const onVisibility = () => {
      if (typeof document === 'undefined' || disposed || !aliveRef.current) return
      if (document.hidden) {
        latestSeqRef.current += 1
        latestControllerRef.current?.abort?.()
        latestControllerRef.current = null
        latestRunningRef.current = false
        return
      }
      poll()
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    void loadLatestRef.current?.({ quiet: true })
    return () => {
      disposed = true
      if (timer !== null) clearInterval(timer)
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
      latestSeqRef.current += 1
      latestControllerRef.current?.abort?.()
      latestControllerRef.current = null
      latestRunningRef.current = false
    }
  }, [targetId, visible, pollMs])

  const loadEarlier = useCallback(async () => {
    if (!targetId || earlierBusyRef.current) return
    const target = targetId
    const nextCursor = cursorRef.current
    if (nextCursor === null || nextCursor === undefined) return
    earlierBusyRef.current = true
    setEarlierBusy(true)
    setEarlierError('')
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    earlierControllerRef.current = controller
    const signal = controller?.signal
    const box = scrollRef.current
    earlierAnchorRef.current = box && typeof box.scrollHeight === 'number'
      ? { height: box.scrollHeight, top: box.scrollTop ?? 0 }
      : null
    try {
      const page = await call('chat', { botId: target, cursor: nextCursor }, signal)
      if (!aliveRef.current || signal?.aborted || targetRef.current !== target) return
      const pageItems = Array.isArray(page?.items) ? page.items : []
      setItems(previous => mergeChatItems(pageItems, previous))
      loadedEarlierRef.current = true
      const next = page?.cursor ?? null
      cursorRef.current = next
      setCursor(next)
    } catch (failure) {
      if (signal?.aborted || failure?.name === 'AbortError') return
      if (aliveRef.current) setEarlierError(errorMessageOf(failure))
    } finally {
      earlierBusyRef.current = false
      if (aliveRef.current) setEarlierBusy(false)
      if (earlierControllerRef.current === controller) earlierControllerRef.current = null
    }
  }, [targetId])

  useLayoutEffect(() => {
    const node = inputRef.current
    if (!node || !node.style) return
    node.style.height = 'auto'
    const next = Math.min(node.scrollHeight || 0, INPUT_MAX_HEIGHT)
    if (next > 0) node.style.height = `${next}px`
  }, [draft, targetId])

  useLayoutEffect(() => {
    const box = scrollRef.current
    if (!box) return
    if (earlierAnchorRef.current !== null) {
      const anchor = earlierAnchorRef.current
      earlierAnchorRef.current = null
      box.scrollTop = Math.max(0, (box.scrollHeight ?? 0) - anchor.height + anchor.top)
      return
    }
    if (followBottomRef.current) {
      followBottomRef.current = false
      box.scrollTop = box.scrollHeight ?? 0
    }
  }, [items])

  const send = useCallback((mode) => {
    const raw = draftRef.current ?? ''
    const text = raw.trim()
    if (text === '' || sendingRef.current || readOnly || typeof actions?.send !== 'function') return
    const target = targetId
    if (!target) return
    sendingRef.current = true
    setSending(true)
    setSendError('')
    const steer = running && mode === 'steer'
    let request
    try {
      request = steer ? actions.send(target, text, { mode: 'steer' }) : actions.send(target, text)
    } catch (failure) {
      sendingRef.current = false
      setSending(false)
      setSendError(sendErrorText(failure))
      return
    }
    Promise.resolve(request).then(() => {
      if (!aliveRef.current || targetRef.current !== target) return undefined
      if (draftRef.current === raw) setDraftText('')
      followBottomRef.current = true
      nearBottomRef.current = true
      return loadLatestRef.current?.({ quiet: true, force: true })
    }).catch((failure) => {
      if (!aliveRef.current || targetRef.current !== target) return
      setSendError(sendErrorText(failure))
    }).finally(() => {
      sendingRef.current = false
      if (aliveRef.current && targetRef.current === target) setSending(false)
    })
  }, [targetId, readOnly, running, actions, setDraftText])

  const onScroll = (event) => {
    const box = event?.currentTarget ?? scrollRef.current
    if (!box) return
    const scrollHeight = box.scrollHeight ?? 0
    const scrollTop = box.scrollTop ?? 0
    const clientHeight = box.clientHeight ?? 0
    nearBottomRef.current = scrollHeight - scrollTop - clientHeight < 48
  }

  if (!targetId) {
    return h('div', { className: 'bt-agentchat', 'data-app': 'agent-chat', 'aria-label': t('Agent chat') },
      h('div', { className: 'bt-sapp-empty' }, h('div', { className: 'bt-sapp-empty-title' }, t('Agent chat'))))
  }

  const readOnlyLabel = readOnly ? t('Read-only') : ''
  const placeholder = t('Message {name}', { name: bot?.name ?? targetId })
  const sendDisabled = sending || readOnly || draft.trim() === '' || typeof actions?.send !== 'function'
  const labels = mdLabels()

  const seen = new Map()
  const rows = []
  for (const item of items) {
    const base = itemBaseKey(item)
    const occurrence = seen.get(base) ?? 0
    seen.set(base, occurrence + 1)
    const key = `${base}#${occurrence}`
    if (item?.kind === 'user' || item?.kind === 'bot' || item?.kind === 'divider') {
      rows.push(h(AgentChatRow, { key, item, bot, labels }))
    }
  }

  let body
  if (!loaded && error === '') {
    body = h('div', { className: 'bt-sapp-empty', role: 'status' },
      h('span', { className: 'bt-shimmer' }, t('Loading…')))
  } else if (error !== '' && items.length === 0) {
    body = h('div', { className: 'bt-sapp-empty', role: 'alert' },
      h('div', { className: 'bt-sapp-empty-title' }, t('Could not load chat')),
      h('div', { className: 'bt-sapp-empty-note' }, hostText(error)),
      h('button', {
        type: 'button',
        className: 'bt-soft bt-soft-sm',
        onClick: () => { void loadLatestRef.current?.({ quiet: false, force: true }) },
      }, t('Retry')))
  } else if (items.length === 0) {
    body = h('div', { className: 'bt-sapp-empty' },
      h('div', { className: 'bt-sapp-empty-title' }, t('No messages yet')))
  } else {
    const hasCursor = cursor !== null && cursor !== undefined
    body = h('div', { className: 'bt-side-scroll bt-agentchat-scroll', ref: scrollRef, role: 'log', onScroll },
      hasCursor
        ? h('button', {
            type: 'button',
            className: 'bt-soft bt-soft-sm bt-agentchat-more',
            disabled: earlierBusy,
            title: earlierError !== '' ? hostText(earlierError) : undefined,
            onClick: () => { void loadEarlier() },
          }, earlierBusy
            ? t('Loading earlier messages…')
            : earlierError !== '' ? t('Couldn’t load earlier messages · Retry') : t('Load earlier'))
        : null,
      rows)
  }

  return h('div', { className: 'bt-agentchat', 'data-app': 'agent-chat', 'data-bot': targetId, 'aria-label': t('Agent chat') },
    h('div', { className: 'bt-sapp-bar bt-agentchat-bar' },
      h('span', { className: 'bt-agentchat-who' },
        h(BotMark, { bot, size: 24 }),
        h('span', { className: 'bt-agentchat-name', title: bot?.name ?? targetId }, bot?.name ?? targetId)),
      readOnlyLabel !== '' ? h('span', { className: 'bt-agentchat-tag' }, readOnlyLabel) : null),
    error !== '' && items.length > 0
      ? h('div', { className: 'bt-sapp-status', 'data-status': 'error', role: 'status' },
          h('span', { className: 'bt-sapp-status-path' }, hostText(error)),
          h('button', {
            type: 'button',
            className: 'bt-sapp-retry',
            onClick: () => { void loadLatestRef.current?.({ quiet: false, force: true }) },
          }, t('Retry')))
      : null,
    body,
    h('div', { className: 'bt-side-form bt-agentchat-form' },
      h('textarea', {
        ref: inputRef,
        className: 'bt-side-input',
        rows: 1,
        value: draft,
        disabled: readOnly,
        placeholder,
        'aria-label': placeholder,
        onChange: (event) => setDraftText(event.target.value),
        onKeyDown: (event) => {
          if (readOnly || sendingRef.current || isImeComposing(event)) return
          const plainEnter = event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
          const modEnter = event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey
          const mode = submitModeForKey({
            running,
            enterToSend: sendsOnEnter(roster?.prefs),
            runningEnter: runningEnterMode(roster?.prefs),
            plainEnter,
            modEnter,
          })
          if (mode === null) return
          event.preventDefault?.()
          send(mode)
        },
      }),
      h('button', {
        type: 'button',
        className: 'bt-side-send',
        'aria-label': t('Send message'),
        title: t('Send message'),
        disabled: sendDisabled,
        onClick: () => send(running ? runningEnterMode(roster?.prefs) : undefined),
      }, h(ArrowUpIcon)),
      sendError !== '' ? h('p', { className: 'bt-side-fail', role: 'alert' }, sendError) : null))
}
