// Pure Quest-mode grouping for the desktop Bot chat. The host half
// (ds-bot/src/quest/index.js) prepends `[q_xxxxxxxx]` to each human prompt and asks
// the model to start its reply with `[reply:q_xxxxxxxx]`; both tags live in the
// Session log rows that `SessionTranscript` already builds. This module strips the
// protocol tags for display and groups the original rows into quests, preserving
// the transcript row objects so the Chat renderer can draw them unchanged.

const QUEST_ID_PATTERN = 'q_[0-9a-f]{8}'
const USER_TAG_RE = new RegExp(`^\\[(${QUEST_ID_PATTERN})\\]`, 'i')
const REPLY_TAG_RE = new RegExp(`^\\[reply:(${QUEST_ID_PATTERN})\\]`, 'i')
const ANY_TAG_RE = /\[(?:reply:)?q_[0-9a-f]{8}\]\s?/giu
const QUOTE_RE = /^ {0,3}>[^\r\n]*(?:\r?\n {0,3}>[^\r\n]*)*/gmu

export function parseUserQuestTag(text) {
  const raw = String(text ?? '')
  const trimmed = raw.replace(/^\s+/u, '')
  if (trimmed === '') return { state: 'empty', questId: null, body: '' }
  const match = USER_TAG_RE.exec(trimmed)
  if (match === null) return { state: 'unmarked', questId: null, body: trimmed }
  return {
    state: 'marked',
    questId: match[1].toLowerCase(),
    body: trimmed.slice(match[0].length).replace(/^\s+/u, ''),
  }
}

export function parseReplyQuestTag(text) {
  const raw = String(text ?? '')
  const trimmed = raw.replace(/^\s+/u, '')
  if (trimmed === '') return { state: 'empty', questId: null, body: '' }
  const match = REPLY_TAG_RE.exec(trimmed)
  if (match === null) return { state: 'unmarked', questId: null, body: trimmed }
  return {
    state: 'marked',
    questId: match[1].toLowerCase(),
    body: trimmed.slice(match[0].length).replace(/^\s+/u, ''),
  }
}

export function stripQuestTags(text) {
  return String(text ?? '').replace(ANY_TAG_RE, '')
}

function stripReplyPrefix(text, streaming) {
  const raw = String(text ?? '')
  const complete = /^\s*\[reply:q_[0-9a-f]{8}\]\s*/iu.exec(raw)
  if (complete !== null) return raw.slice(complete[0].length)
  if (!streaming) return raw
  // While a reply streams, hold back a partial `[reply:q_...` marker instead of
  // flashing protocol text before the closing bracket arrives.
  const trimmed = raw.replace(/^\s+/u, '')
  const lower = trimmed.toLowerCase()
  if (lower.startsWith('[reply:q_') && !lower.includes(']')) return raw.slice(0, raw.length - trimmed.length)
  if (trimmed !== '' && '[reply:q_'.startsWith(lower)) return raw.slice(0, raw.length - trimmed.length)
  return raw
}

function maskFencedCode(source) {
  const chars = source.split('')
  let fenceChar = ''
  let fenceLength = 0
  let lineStart = 0
  for (let index = 0; index <= source.length; index += 1) {
    if (index !== source.length && source[index] !== '\n') continue
    const line = source.slice(lineStart, index).replace(/\r$/u, '')
    if (fenceChar !== '') {
      maskLine(chars, lineStart, index)
      const trimmed = line.replace(/^ {0,3}/u, '')
      let count = 0
      while (count < trimmed.length && trimmed[count] === fenceChar) count += 1
      if (count >= fenceLength && trimmed.slice(count).trim() === '') {
        fenceChar = ''
        fenceLength = 0
      }
    } else {
      const opening = /^ {0,3}(`{3,}|~{3,})/u.exec(line)
      if (opening !== null) {
        fenceChar = opening[1][0]
        fenceLength = opening[1].length
        maskLine(chars, lineStart, index)
      }
    }
    lineStart = index + 1
  }
  return chars.join('')
}

function maskLine(chars, start, end) {
  for (let index = start; index < end; index += 1) {
    if (chars[index] !== '\n') chars[index] = ' '
  }
}

export function quoteRangesOf(text) {
  const source = String(text ?? '')
  const masked = maskFencedCode(source)
  const ranges = []
  for (const match of masked.matchAll(QUOTE_RE)) {
    const start = match.index
    const end = start + match[0].length
    const quote = source.slice(start, end).replace(/^ {0,3}>[ \t]?/gmu, '')
    if (quote.trim() !== '') ranges.push({ start, end, text: quote })
  }
  return ranges
}

export function quoteTextsOf(text) {
  return quoteRangesOf(text).map(range => range.text)
}

export function textWithoutQuotes(text) {
  const source = String(text ?? '')
  const ranges = quoteRangesOf(source)
  if (ranges.length === 0) return source
  const parts = []
  let cursor = 0
  for (const range of ranges) {
    parts.push(source.slice(cursor, range.start))
    cursor = range.end
  }
  parts.push(source.slice(cursor))
  return parts.map(part => part.trim()).filter(Boolean).join('\n').trim()
}

export function cleanUserText(text) {
  const parsed = parseUserQuestTag(text)
  const body = textWithoutQuotes(parsed.body)
  return { questId: parsed.questId, state: parsed.state, text: body }
}

function attachmentTitle(row) {
  const names = (Array.isArray(row.attachments) ? row.attachments : [])
    .map(block => (typeof block?.attachment?.name === 'string' ? block.attachment.name.trim() : ''))
    .filter(Boolean)
  return names.join(' ')
}

function syntheticQuestId(key, used) {
  for (let salt = 0; salt < 1000; salt += 1) {
    const seed = salt === 0 ? String(key) : `${key}:${salt}`
    let hash = 0x811c9dc5
    for (let index = 0; index < seed.length; index += 1) {
      hash ^= seed.charCodeAt(index)
      hash = Math.imul(hash, 0x01000193)
    }
    const id = `q_${(hash >>> 0).toString(16).padStart(8, '0')}`
    if (!used.has(id)) {
      used.add(id)
      return id
    }
  }
  throw new Error('quest: could not allocate a display quest id')
}

function trimTitle(text) {
  const line = String(text ?? '').trim().split('\n').map(part => part.trim()).find(Boolean) ?? ''
  if (line.length <= 72) return line
  return `${line.slice(0, 72).trimEnd()}…`
}

function questTone(rows) {
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]
    if (row.kind === 'turn-error') return 'error'
    if (row.kind === 'turn-tail') {
      const info = row.turnInfo
      if (info?.failed === true || info?.error !== undefined) return 'error'
      if (info?.aborted === true) return 'warning'
      continue
    }
    if (row.kind === 'assistant') {
      if ((row.texts?.length ?? 0) > 0 || (row.images?.length ?? 0) > 0 || row.streaming === true) return null
      continue
    }
    if (row.kind === 'user' || row.kind === 'tool' || row.kind === 'answer' || row.kind === 'deliverables' || row.kind === 'changes' || row.kind === 'event') return null
  }
  return null
}

export function cleanAssistantRow(row) {
  const rawTexts = Array.isArray(row.texts) ? row.texts : []
  const texts = []
  for (let index = 0; index < rawTexts.length; index += 1) {
    const raw = String(rawTexts[index] ?? '')
    const withoutPrefix = index === 0 ? stripReplyPrefix(raw, row.streaming === true) : raw
    const clean = stripQuestTags(withoutPrefix)
    if (clean.trim() !== '') texts.push(clean)
  }
  return { ...row, texts }
}

/**
 * Group transcript rows into quests.
 * @param {object[]} rows - ordered committed + live Session rows (not pending inbox rows)
 * @returns {{ quests: object[], history: object[] }}
 */
export function buildQuestAnalysis(rows) {
  const quests = new Map()
  const history = []
  let current = null
  let foundQuest = false
  let position = 0
  const usedIds = new Set()

  const getQuest = (id) => {
    let quest = quests.get(id)
    if (quest === undefined) {
      quest = {
        id,
        hostId: /^q_[0-9a-f]{8}$/iu.test(id) ? id.toLowerCase() : null,
        rows: [],
        rawPositions: [],
        firstUserText: '',
        firstQuoteText: '',
        titleFallback: '',
        quote: null,
        lastPosition: 0,
        live: false,
      }
      quests.set(id, quest)
      usedIds.add(id)
    }
    return quest
  }

  for (const raw of Array.isArray(rows) ? rows : []) {
    if (raw === null || typeof raw !== 'object') continue
    position += 1
    const kind = raw.kind
    // Bot mode hides compaction/context rows; part markers are replaced by the
    // transcript's EarlierParts header, so they never belong to a quest body.
    if (kind === 'compaction' || kind === 'context' || kind === 'turn-trigger' || kind === 'part-start') continue

    if (kind === 'user') {
      const rawText = String(raw.text ?? '')
      const parsed = parseUserQuestTag(rawText)
      let questId = parsed.questId
      let quest
      if (questId !== null) {
        foundQuest = true
        quest = getQuest(questId)
      } else if (!foundQuest) {
        const clean = cleanUserText(rawText)
        history.push({ ...raw, text: clean.text })
        continue
      } else {
        questId = syntheticQuestId(raw.key ?? `row:${position}`, usedIds)
        quest = getQuest(questId)
        quest.hostId = null
      }
      current = quest
      const quotes = quoteTextsOf(parsed.body)
      const clean = cleanUserText(rawText).text
      const displayRow = { ...raw, text: clean }
      quest.rows.push(displayRow)
      quest.rawPositions.push(position)
      quest.lastPosition = position
      if (quest.firstUserText === '' && quest.firstQuoteText === '') {
        if (clean.trim() !== '') quest.firstUserText = clean
        else if (quotes.length > 0) quest.firstQuoteText = stripQuestTags(quotes[0]).trim()
        else {
          const attachment = attachmentTitle(raw)
          if (attachment !== '') quest.firstUserText = attachment
        }
      }
      if (clean.trim() !== '') quest.quote = { text: clean.trim(), hostId: parsed.questId }
      continue
    }

    if (kind === 'assistant') {
      const rawTexts = Array.isArray(raw.texts) ? raw.texts : []
      const parsed = parseReplyQuestTag(rawTexts[0] ?? '')
      let quest = null
      if (parsed.questId !== null) {
        quest = getQuest(parsed.questId)
        if (quest.hostId === null) quest.hostId = parsed.questId
      } else if (current !== null) {
        quest = current
      }
      const displayRow = cleanAssistantRow(raw)
      if (quest === null) {
        if ((displayRow.texts?.length ?? 0) > 0 || (displayRow.images?.length ?? 0) > 0 || displayRow.streaming === true) history.push(displayRow)
        continue
      }
      quest.rows.push(displayRow)
      quest.rawPositions.push(position)
      quest.lastPosition = position
      if (displayRow.streaming === true) quest.live = true
      if (quest.titleFallback === '' && (displayRow.texts?.length ?? 0) > 0) quest.titleFallback = displayRow.texts.join(' ')
      if (displayRow.streaming !== true) {
        const quoteText = (displayRow.texts ?? []).join('\n\n').trim()
        if (quoteText !== '') quest.quote = { text: quoteText, hostId: parsed.questId ?? quest.hostId }
      }
      continue
    }

    if (current === null) {
      history.push({ ...raw })
      continue
    }
    current.rows.push({ ...raw })
    current.rawPositions.push(position)
    current.lastPosition = position
  }

  const list = [...quests.values()]
    .filter(quest => quest.rows.length > 0)
    .sort((left, right) => left.lastPosition - right.lastPosition)
    .map((quest) => {
      const title = trimTitle(quest.firstUserText || quest.firstQuoteText || quest.titleFallback)
      return {
        ...quest,
        title,
        live: quest.live || quest.rows.some(row => row.kind === 'assistant' && row.streaming === true),
        tone: questTone(quest.rows),
      }
    })
  return { quests: list, history }
}
