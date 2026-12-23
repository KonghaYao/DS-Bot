// Quest mode's display layer inside the desktop Bot chat. `SessionTranscript`
// groups the real Chat rows with `quest-model.js`, then hands them to this view;
// each expanded quest renders those rows through the same `renderTranscriptRows`
// path as normal Chat, so bubbles, Markdown, tool cards, widgets and attachments
// all stay native.
import { createElement as h, useEffect, useMemo, useRef, useState } from 'react'
import { t } from '../../../ds-bot/src/client/i18n.js'
import { buildQuestAnalysis } from './quest-model.js'
import { readArchivedQuests, reportQuestQuote, writeArchivedQuests } from './quest-mode.js'

function QuestMark({ size = 11 }) {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    'aria-hidden': 'true',
    focusable: 'false',
    style: { flex: '0 0 auto', display: 'block' },
  },
  h('path', {
    d: 'M8 1.35 14.65 8 8 14.65 1.35 8Z',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.35',
    strokeLinejoin: 'round',
  }),
  h('path', { d: 'M8 4.55 11.45 8 8 11.45 4.55 8Z', fill: 'currentColor' }))
}

function QuoteGlyph({ size = 12 }) {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    'aria-hidden': 'true',
    focusable: 'false',
    style: { flex: '0 0 auto', display: 'block' },
  },
  h('path', {
    d: 'M5.9 3.2H2.6v4.1h2c0 1.1-.5 1.9-1.5 2.5l.7 1.3c2-.9 3.1-2.4 3.1-4.7V3.2Zm7.5 0H10.1v4.1h2c0 1.1-.5 1.9-1.5 2.5l.7 1.3c2-.9 3.1-2.4 3.1-4.7V3.2Z',
    fill: 'currentColor',
  }))
}

function ArchiveGlyph({ size = 14 }) {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    'aria-hidden': 'true',
    focusable: 'false',
    style: { flex: '0 0 auto', display: 'block' },
  },
  h('path', {
    d: 'M2.3 5.1h11.4v7.4a1.2 1.2 0 0 1-1.2 1.2H3.5a1.2 1.2 0 0 1-1.2-1.2V5.1Zm0 0V2.7h11.4v2.4M2.3 5.1h11.4M6.2 8h3.6',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: '1.25',
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  }))
}

function questTitleText(quest) {
  return quest.title !== '' ? quest.title : t('Untitled quest')
}

function QuestSection({ quest, open, isLatest, running, readOnly, entering, onToggle, onQuote, onArchive, renderRows }) {
  const working = quest.live || (isLatest && running === true)
  let stateText = null
  let stateTone = null
  if (working) {
    stateText = t('Working…')
  } else if (quest.tone === 'error') {
    stateTone = 'error'
    stateText = t('Error')
  } else if (quest.tone === 'warning') {
    stateTone = 'warning'
    stateText = t('Warning')
  } else if (isLatest) {
    stateText = t('Ready')
  }
  const title = questTitleText(quest)
  const quotable = !readOnly && typeof quest.quote?.text === 'string' && quest.quote.text.trim() !== ''
  return h('section', {
    className: `dsq-quest${entering === true ? ' dsq-quest-entering' : ''}`,
    'data-quest-id': quest.id,
    'data-open': open ? 'true' : 'false',
  },
  h('div', { className: 'dsq-head' },
    h('button', {
      type: 'button',
      className: 'dsq-toggle',
      'aria-expanded': open,
      onClick: () => onToggle(!open),
    },
    h('span', { className: 'dsq-chevron', 'aria-hidden': 'true' }),
    h('span', { className: 'dsq-heading' },
      h('span', { className: 'dsq-title', title }, title),
      h('span', { className: 'dsq-meta' },
        h('span', {
          className: 'dsq-kicker',
          'data-running': working ? 'true' : undefined,
          'data-tone': stateTone ?? undefined,
        }, h(QuestMark, { size: 11 }), t('Quest')),
        h('span', { className: 'dsq-sep', 'aria-hidden': 'true' }, '·'),
        h('span', { className: 'dsq-id', title: t('Quest ID') }, quest.id))),
    stateText !== null
      ? h('span', {
        className: 'dsq-state',
        'data-running': working ? 'true' : undefined,
        'data-tone': stateTone ?? undefined,
        role: stateTone === 'error' ? 'alert' : 'status',
      }, working ? h('span', { className: 'dsq-spinner', 'aria-hidden': 'true' }) : null, stateText)
      : null),
    h('button', {
      type: 'button',
      className: 'dsq-action dsq-quote',
      disabled: !quotable,
      title: quotable ? t('Quote the latest message in this quest') : t('No completed message to quote yet'),
      'aria-label': `${t('Quote the latest message in this quest')} · ${title}`,
      onClick: () => onQuote(quest),
    }, h(QuoteGlyph, { size: 12 })),
    h('button', {
      type: 'button',
      className: 'dsq-action dsq-archive',
      disabled: working || readOnly,
      title: working ? t('Finish this quest before archiving it') : t('Archive this quest'),
      'aria-label': working
        ? t('Finish this quest before archiving it')
        : `${t('Archive this quest')} · ${title}`,
      onClick: () => onArchive(quest.id),
    }, h(ArchiveGlyph, { size: 14 }))),
  open ? h('div', { className: 'dsq-body' }, renderRows(quest.rows)) : null)
}

export function QuestTranscript({
  sessionId,
  analysis,
  rows,
  renderRows,
  running = false,
  readOnly = false,
  insertQuoteRef,
}) {
  const resolvedAnalysis = useMemo(
    () => analysis ?? buildQuestAnalysis(Array.isArray(rows) ? rows : []),
    [analysis, rows],
  )
  const quests = Array.isArray(resolvedAnalysis?.quests) ? resolvedAnalysis.quests : []
  const historyRows = Array.isArray(resolvedAnalysis?.history) ? resolvedAnalysis.history : []
  const [archived, setArchived] = useState(() => new Set(readArchivedQuests(sessionId)))
  const activeQuests = quests.filter(quest => !archived.has(quest.id))
  const archivedQuests = quests.filter(quest => archived.has(quest.id)).reverse()
  const activeKey = activeQuests.map(quest => quest.id).join('\n')
  const latestId = activeQuests.length > 0 ? activeQuests[activeQuests.length - 1].id : null

  const [collapsed, setCollapsed] = useState(() => {
    const next = new Set()
    for (const quest of quests) next.add(quest.id)
    if (latestId !== null) next.delete(latestId)
    return next
  })
  const [historyOpen, setHistoryOpen] = useState(null)
  const [enteringId, setEnteringId] = useState(null)
  const initializedRef = useRef(false)
  const latestRef = useRef(latestId)
  const seenQuestsRef = useRef(null)

  useEffect(() => {
    const ids = activeKey === '' ? [] : activeKey.split('\n')
    const latest = ids.length > 0 ? ids[ids.length - 1] : null
    if (!initializedRef.current) {
      initializedRef.current = true
      latestRef.current = latest
      const next = new Set(ids)
      if (latest !== null) next.delete(latest)
      setCollapsed(next)
      return
    }
    if (latestRef.current !== latest) {
      latestRef.current = latest
      const next = new Set(ids)
      if (latest !== null) next.delete(latest)
      setCollapsed(next)
      return
    }
    setCollapsed((previous) => {
      const keep = new Set(ids)
      const next = new Set()
      let changed = false
      for (const id of previous) {
        if (keep.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : previous
    })
  }, [activeKey])

  useEffect(() => {
    const ids = activeKey === '' ? [] : activeKey.split('\n')
    const latest = ids.length > 0 ? ids[ids.length - 1] : null
    if (seenQuestsRef.current === null) {
      seenQuestsRef.current = new Set(ids)
      return undefined
    }
    const seen = seenQuestsRef.current
    if (latest !== null && !seen.has(latest)) {
      for (const id of ids) seen.add(id)
      setEnteringId(latest)
      const timer = setTimeout(() => setEnteringId(previous => (previous === latest ? null : previous)), 860)
      return () => clearTimeout(timer)
    }
    for (const id of ids) seen.add(id)
    return undefined
  }, [activeKey])

  const toggleQuest = (questId, open) => {
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (open) next.delete(questId)
      else next.add(questId)
      return next
    })
  }

  const archiveQuest = (questId) => {
    setArchived((previous) => {
      const next = new Set(previous)
      next.add(questId)
      writeArchivedQuests(sessionId, next)
      return next
    })
  }

  const unarchiveQuest = (questId) => {
    setArchived((previous) => {
      const next = new Set(previous)
      next.delete(questId)
      writeArchivedQuests(sessionId, next)
      return next
    })
  }

  const quoteQuest = (quest) => {
    if (readOnly || typeof quest.quote?.text !== 'string' || quest.quote.text.trim() === '') return
    const insert = insertQuoteRef?.current
    if (typeof insert !== 'function') return
    if (insert(quest.quote.text) !== true) return
    const hostId = quest.quote.hostId ?? quest.hostId
    if (typeof hostId === 'string' && hostId !== '') void reportQuestQuote(sessionId, quest.quote.text, hostId)
  }

  const historyIsOpen = historyOpen ?? (activeQuests.length === 0 && historyRows.length > 0)
  const showEmpty = activeQuests.length === 0 && archivedQuests.length === 0

  return h('div', { className: 'dsq-view', 'data-quest-view': '' },
    h('div', { className: 'dsq-column' },
      activeQuests.map((quest, index) => h(QuestSection, {
        key: quest.id,
        quest,
        open: !collapsed.has(quest.id),
        isLatest: index === activeQuests.length - 1,
        running,
        readOnly,
        entering: enteringId === quest.id,
        onToggle: open => toggleQuest(quest.id, open),
        onQuote: quoteQuest,
        onArchive: archiveQuest,
        renderRows,
      })),
      showEmpty
        ? h('div', { className: 'dsq-empty' },
          h('div', { className: 'dsq-empty-title' }, h(QuestMark, { size: 14 }), t('No quests yet')),
          h('div', { className: 'dsq-empty-hint' }, t('Send a message without a quote to start a new quest.')))
        : null,
      historyRows.length > 0
        ? h('section', { className: 'dsq-history', 'data-open': historyIsOpen ? 'true' : 'false' },
          h('div', { className: 'dsq-head dsq-history-head' },
            h('button', {
              type: 'button',
              className: 'dsq-toggle',
              'aria-expanded': historyIsOpen,
              onClick: () => setHistoryOpen(!historyIsOpen),
            },
            h('span', { className: 'dsq-chevron', 'aria-hidden': 'true' }),
            h('span', { className: 'dsq-heading' },
              h('span', { className: 'dsq-title' }, t('Earlier history')),
              h('span', { className: 'dsq-meta' }, t('Messages before Quest mode'))),
            h('span', { className: 'dsq-count' }, String(historyRows.length)))),
          historyIsOpen ? h('div', { className: 'dsq-body dsq-history-body' }, renderRows(historyRows)) : null)
        : null,
      archivedQuests.length > 0
        ? h('details', { className: 'dsq-archived' },
          h('summary', { className: 'dsq-archived-summary', title: t('Archived quests') },
            h(ArchiveGlyph, { size: 11 }),
            h('span', null, t('{count} archived', { count: archivedQuests.length }))),
          h('div', { className: 'dsq-archived-body' },
            archivedQuests.map(quest => h('div', { key: quest.id, className: 'dsq-archived-item' },
              h('div', { className: 'dsq-archived-text' },
                h('span', { className: 'dsq-archived-title', title: questTitleText(quest) }, questTitleText(quest)),
                h('span', { className: 'dsq-archived-id', title: t('Quest ID') }, quest.id)),
              h('button', {
                type: 'button',
                className: 'dsq-soft',
                title: t('Restore this quest'),
                'aria-label': `${t('Restore this quest')} · ${questTitleText(quest)}`,
                onClick: () => unarchiveQuest(quest.id),
              }, t('Unarchive'))))))
        : null))
}
