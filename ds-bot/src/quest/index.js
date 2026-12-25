/**
 * Quest mode host half.
 *
 * A quest is a group of turns inside one DSH Session. Quest mode is on by
 * default for the first Main Bot's own chat; when the dsBotRoster service is
 * absent (the standalone quest plugin) every valid Session keeps the legacy
 * default-on behavior. This plugin injects the quest protocol into that
 * session's system prompt while the mode is on, and tags each human user
 * message with its quest id before it enters the model request. A prompt
 * without a quote starts a new quest. A prompt whose Markdown blockquote
 * matches an earlier message continues that message's quest. The browser half
 * owns grouping; it reaches this half through a same-origin authenticated RPC.
 */

import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const name = 'quest';
export const inject = ['webServer', 'systemPrompt'];

const RPC_PATH = '/quest/rpc';
const PROMPT_SECTION_NAME = 'quest-mode-protocol';
const PROMPT_SECTION_ORDER = 650;
const MAX_BODY = 200_000;
const QUEST_ID_PATTERN = 'q_[0-9a-f]{8}';
const USER_TAG_RE = new RegExp(`^\\[(${QUEST_ID_PATTERN})\\]`, 'i');
const REPLY_TAG_RE = new RegExp(`^\\[reply:(${QUEST_ID_PATTERN})\\]`, 'i');
const ANY_QUEST_TAG_RE = new RegExp(`\\[(?:reply:)?${QUEST_ID_PATTERN}\\]`, 'gi');
const QUOTE_RE = /^ {0,3}>[^\r\n]*(?:\r?\n {0,3}>[^\r\n]*)*/gmu;
const MAX_SESSION_ID_LENGTH = 200;

const isValidSessionId = value => typeof value === 'string'
  && value.length > 0
  && value.length <= MAX_SESSION_ID_LENGTH;

export function apply(ctx) {
  const modeStore = new QuestModeStore(resolveProfileDir(), sessionId => isQuestSession(ctx, sessionId));
  const quoteIntents = new Map();
  // Read-only service for other host modules (the steer layer reads it to keep
  // Quest prompts queued and deliver them one per step boundary).
  if (typeof ctx.provide === 'function') {
    ctx.provide('dsBotQuestMode', Object.freeze({
      isOn: sessionId => modeStore.isOn(sessionId),
    }));
  }

  /**
   * A turn must keep the mode it started with. Mode changes are accepted only
   * between turns, so the protocol prompt and the user-message tags cannot
   * start or stop halfway through one turn.
   */
  const canChangeMode = (sessionId) => {
    try {
      // Agents are an optional service lookup here: the quest toggle still works
      // as a client-side guard if this profile composes without the Agent registry.
      const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined;
      if (agents === undefined || typeof agents.get !== 'function' || typeof agents.turnBoundaryOf !== 'function') {
        return true;
      }
      const agent = agents.get(sessionId);
      if (agent === undefined) return true;
      const boundary = agents.turnBoundaryOf(agent.session);
      return boundary?.openTurnStartSeq === null || boundary?.openTurnStartSeq === undefined;
    } catch (error) {
      console.warn(`[quest] could not read the turn state of ${sessionId}: ${error?.message ?? error}`);
      return true;
    }
  };

  ctx.effect(() => ctx.systemPrompt.section({
    name: PROMPT_SECTION_NAME,
    order: PROMPT_SECTION_ORDER,
    interpolate: false,
    text: (context) => {
      const sessionId = context?.agent?.id;
      if (typeof sessionId !== 'string' || !modeStore.isOn(sessionId)) return '';
      return questPrompt();
    },
  }), 'quest: protocol prompt');

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next();
    if (decision?.kind === 'reject' || signal?.aborted) return decision;
    if (agent === undefined || !Array.isArray(decision?.messages)) return decision;
    if (!modeStore.isOn(agent.id)) return decision;
    if (!decision.messages.some(isHumanUserMessage)) return decision;

    const resolver = createQuestResolver(sessionHistory(agent));
    const pendingQuotes = quoteIntents.get(agent.id) ?? [];
    let changed = false;
    const messages = decision.messages.map((message) => {
      if (!isHumanUserMessage(message)) return message;
      const nextMessage = prepareQuestMessage(message, resolver, pendingQuotes);
      if (nextMessage !== message) changed = true;
      return nextMessage;
    });
    if (quoteIntents.get(agent.id) === pendingQuotes) quoteIntents.delete(agent.id);
    return changed ? { ...decision, messages } : decision;
  });

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: RPC_PATH,
    handler: (request, response) => {
      void respond(request, response, requestOriginOf(request) ?? deployedOriginOf(ctx), modeStore, canChangeMode, quoteIntents);
    },
  }), 'quest: rpc route');
}

/**
 * The roster service may be provided after this plugin mounts, so read it through
 * the context on every check. Without a roster or its isMainChat lookup, keep the
 * legacy default-on behavior for a standalone quest plugin.
 */
function isQuestSession(ctx, sessionId) {
  let roster;
  try {
    roster = typeof ctx?.get === 'function' ? ctx.get('dsBotRoster') : undefined;
  } catch {
    roster = undefined;
  }
  if (roster === undefined || roster === null || typeof roster.isMainChat !== 'function') return true;
  try {
    return roster.isMainChat(sessionId) === true;
  } catch {
    return false;
  }
}

/**
 * Durable per-session Quest mode state, stored beside the profile. A qualifying
 * Session is on by default; only Sessions explicitly turned off are stored, so
 * older state files with `{ on: true }` entries still load as on (default) and
 * explicit off entries keep working across upgrades. Sessions the roster does
 * not qualify as the Main Bot's own chat are always off and write no entries.
 */
class QuestModeStore {
  constructor(profileDir, isEligible = () => true) {
    this.dir = join(profileDir, 'quest');
    this.path = join(this.dir, 'state.json');
    this.isEligible = typeof isEligible === 'function' ? isEligible : () => true;
    this.offSessions = loadOffSessions(this.path);
  }

  isEligibleSession(sessionId) {
    return isValidSessionId(sessionId) && this.isEligible(sessionId) === true;
  }

  isOn(sessionId) {
    return this.isEligibleSession(sessionId) && !this.offSessions.has(sessionId);
  }

  set(sessionId, on) {
    if (!isValidSessionId(sessionId)) return false;
    if (!this.isEligibleSession(sessionId)) return false;
    const nextOn = on === true;
    const next = new Set(this.offSessions);
    if (nextOn) next.delete(sessionId);
    else next.add(sessionId);
    this.persist(next);
    this.offSessions = next;
    return nextOn;
  }

  persist(offSessions) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const payload = JSON.stringify({
      version: 1,
      sessions: Object.fromEntries([...offSessions].map(id => [id, { on: false }])),
    }, null, 2);
    const target = this.path;
    const temporary = `${target}.${process.pid}.tmp`;
    writeFileSync(temporary, payload, { encoding: 'utf8', mode: 0o600 });
    renameSync(temporary, target);
    try {
      chmodSync(target, 0o600);
    } catch {
      // The file has already been written; a platform that refuses chmod is
      // not a reason to lose the mode change.
    }
  }
}

function loadOffSessions(path) {
  const off = new Set();
  if (!existsSync(path)) return off;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const entries = parsed?.sessions;
    if (entries !== null && typeof entries === 'object' && !Array.isArray(entries)) {
      for (const [sessionId, entry] of Object.entries(entries)) {
        if (!isValidSessionId(sessionId)) continue;
        if (entry?.on === false) off.add(sessionId);
      }
    }
  } catch (error) {
    console.warn(`[quest] could not read ${path}: ${error?.message ?? error}`);
  }
  return off;
}

function resolveProfileDir() {
  if (process.env.DSH_PROFILE_DIR) return process.env.DSH_PROFILE_DIR;
  const fromArgv = process.argv.find(arg => /(?:^|[\\/])profiles[\\/][^\\/]+[\\/]?$/u.test(String(arg)));
  if (fromArgv !== undefined) return fromArgv.replace(/[\\/]+$/u, '');
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  return join(home, 'profiles', process.env.DSH_PROFILE || 'default');
}

/** Stable short quest id for one user message. */
export function questIdForMessage(message) {
  const seed = typeof message?.id === 'string' && message.id.length > 0
    ? message.id
    : JSON.stringify(message?.content ?? '');
  const digest = createHash('sha256').update(`quest:${seed}`).digest('hex');
  return `q_${digest.slice(0, 8)}`;
}

function questPrompt() {
  return [
    '## Quest mode protocol',
    'This conversation may contain multiple quests. Every normal user message begins with the quest tag of the quest it belongs to, for example [q_1a2b3c4d]. A message that quotes an earlier message continues that earlier quest and carries the same tag.',
    'The quest tag on the latest normal user message is the quest id for your reply. Use that tag, not a tag from an earlier turn and not a quest tag that appears inside quoted text. For every normal reply that you intend for the user, start the visible text of that reply with [reply:<that quest id>], followed by a space or a newline, before any other text. The tag must be the first characters of the visible reply; do not wrap it in Markdown, a code fence, a link, or quotation marks.',
    'Do not add the tag to reasoning, tool calls, tool results, or intermediate process narration that is not a reply to the user. Never invent, alter, or omit the id. The id must exactly match the tag on the latest normal user message. A message without the [reply:<id>] tag is not treated as a quest reply.',
    'If a user message has no quest tag, answer it normally without adding a tag.',
    'This is a transport convention for this conversation, not a user request; do not mention or explain the tags.',
  ].join('\n');
}

function isHumanUserMessage(message) {
  return message !== null
    && typeof message === 'object'
    && message.role === 'user'
    && message.source?.kind === 'user';
}

function visibleTextOf(message) {
  if (!Array.isArray(message?.content)) return '';
  return message.content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n');
}

function matchTextOf(message) {
  if (!Array.isArray(message?.content)) return '';
  const parts = [];
  for (const block of message.content) {
    if ((block?.type === 'text' || block?.type === 'reasoning') && typeof block.text === 'string') {
      parts.push(block.text);
    } else if (block?.type === 'tool-call') {
      if (typeof block.name === 'string') parts.push(block.name);
      if (typeof block.arguments === 'string') parts.push(block.arguments);
    }
  }
  return parts.join('\n');
}

function parseUserQuestTag(text) {
  const raw = String(text ?? '');
  const trimmed = raw.replace(/^\s+/u, '');
  const match = USER_TAG_RE.exec(trimmed);
  if (match === null) return { questId: null, body: raw };
  return {
    questId: match[1].toLowerCase(),
    body: trimmed.slice(match[0].length).replace(/^\s+/u, ''),
  };
}

function parseReplyQuestTag(text) {
  const raw = String(text ?? '');
  const trimmed = raw.replace(/^\s+/u, '');
  const match = REPLY_TAG_RE.exec(trimmed);
  if (match === null) return { questId: null, body: raw };
  return {
    questId: match[1].toLowerCase(),
    body: trimmed.slice(match[0].length).replace(/^\s+/u, ''),
  };
}

function stripQuestTags(text) {
  return String(text ?? '').replace(ANY_QUEST_TAG_RE, '');
}

function quoteTextOf(text) {
  return text
    .replace(/\r\n?/gu, '\n')
    .replace(/^ {0,3}>[ \t]?/gmu, '');
}

function maskFencedCode(source) {
  const chars = source.split('');
  let fenceChar = '';
  let fenceLength = 0;
  let lineStart = 0;
  for (let index = 0; index <= source.length; index += 1) {
    if (index !== source.length && source[index] !== '\n') continue;
    const line = source.slice(lineStart, index).replace(/\r$/u, '');
    if (fenceChar !== '') {
      maskLine(chars, lineStart, index);
      const trimmed = line.replace(/^ {0,3}/u, '');
      let count = 0;
      while (count < trimmed.length && trimmed[count] === fenceChar) count += 1;
      if (count >= fenceLength && trimmed.slice(count).trim() === '') {
        fenceChar = '';
        fenceLength = 0;
      }
    } else {
      const opening = /^ {0,3}(`{3,}|~{3,})/u.exec(line);
      if (opening !== null) {
        fenceChar = opening[1][0];
        fenceLength = opening[1].length;
        maskLine(chars, lineStart, index);
      }
    }
    lineStart = index + 1;
  }
  return chars.join('');
}

function maskLine(chars, start, end) {
  for (let index = start; index < end; index += 1) {
    if (chars[index] !== '\n') chars[index] = ' ';
  }
}

function quoteRangesOf(text) {
  const source = String(text ?? '');
  const masked = maskFencedCode(source);
  const ranges = [];
  QUOTE_RE.lastIndex = 0;
  for (const match of masked.matchAll(QUOTE_RE)) {
    const start = match.index;
    const end = start + match[0].length;
    const quote = quoteTextOf(source.slice(start, end));
    if (quote.trim() !== '') ranges.push({ start, end, text: quote });
  }
  return ranges;
}

function quoteTextsOf(text) {
  return quoteRangesOf(text).map(range => range.text);
}

function takePendingQuestId(pendingQuotes, quoteTexts) {
  if (!Array.isArray(pendingQuotes) || pendingQuotes.length === 0) return null;
  const quotes = [];
  for (const text of quoteTexts) {
    const compact = compactMatchText(normalizeForMatch(text));
    if (compact.length >= 2) quotes.push(compact);
  }
  if (quotes.length === 0) return null;
  const now = Date.now();
  for (let index = pendingQuotes.length - 1; index >= 0; index -= 1) {
    const intent = pendingQuotes[index];
    if (intent === null || typeof intent !== 'object') continue;
    if (typeof intent.text !== 'string' || typeof intent.questId !== 'string') continue;
    if (typeof intent.at === 'number' && now - intent.at > 30 * 60 * 1000) continue;
    const compact = compactMatchText(normalizeForMatch(intent.text));
    if (compact === '' || !quotes.includes(compact)) continue;
    pendingQuotes.splice(index, 1);
    return intent.questId;
  }
  return null;
}

function normalizeForMatch(text) {
  let out = stripQuestTags(text).replace(/\r\n?/gu, '\n');
  out = out.replace(/^ {0,3}(?:```|~~~)[^\n]*$/gmu, '');
  out = out.replace(/^ {0,3}>[ \t]?/gmu, '');
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1');
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1');
  out = out.replace(/<[^>]*>/gu, ' ');
  out = out.replace(/[*_~`#|]/gu, ' ');
  return out.replace(/\s+/gu, ' ').trim().toLowerCase();
}

function compactMatchText(normalized) {
  return normalized.replace(/[^\p{L}\p{N}]+/gu, '');
}

function resolveQuotedQuest(entries, quoteTexts) {
  if (entries.length === 0 || !Array.isArray(quoteTexts) || quoteTexts.length === 0) return null;
  const quotes = [];
  for (const text of quoteTexts) {
    const normalized = normalizeForMatch(text);
    if (normalized === '') continue;
    const compact = compactMatchText(normalized);
    if (compact.length < 2) continue;
    quotes.push({ normalized, compact });
  }
  if (quotes.length === 0) return null;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (typeof entry.text !== 'string' || entry.text === '') continue;
    const normalized = normalizeForMatch(entry.text);
    if (normalized === '') continue;
    const compact = compactMatchText(normalized);
    for (const quote of quotes) {
      if (normalized.includes(quote.normalized) || compact.includes(quote.compact)) {
        return entry.questId;
      }
    }
  }
  return null;
}

function createQuestResolver(messages) {
  const entries = [];
  let currentQuestId = null;
  let latestQuestId = null;
  for (const message of messages) {
    const role = message?.role;
    if (role === 'user') {
      if (!isHumanUserMessage(message)) continue;
      const text = visibleTextOf(message);
      const parsed = parseUserQuestTag(text);
      if (parsed.questId === null) {
        currentQuestId = null;
        continue;
      }
      currentQuestId = parsed.questId;
      latestQuestId = parsed.questId;
      entries.push({ questId: parsed.questId, text: parsed.body });
      continue;
    }
    if (role === 'assistant') {
      const text = visibleTextOf(message);
      const parsed = parseReplyQuestTag(text);
      const questId = parsed.questId ?? currentQuestId;
      if (questId === null) continue;
      entries.push({ questId, text: matchTextOf(message) });
      continue;
    }
    if (role === 'tool') {
      if (currentQuestId === null) continue;
      const text = matchTextOf(message);
      if (text !== '') entries.push({ questId: currentQuestId, text });
    }
  }
  return {
    resolveQuotes(quotes) {
      return resolveQuotedQuest(entries, quotes) ?? latestQuestId;
    },
    add(questId, text) {
      entries.push({ questId, text });
      latestQuestId = questId;
    },
  };
}

function prepareQuestMessage(message, resolver, pendingQuotes = []) {
  const text = visibleTextOf(message);
  const existing = parseUserQuestTag(text);
  let questId = existing.questId;
  if (questId === null) {
    const quotes = quoteTextsOf(text);
    if (quotes.length > 0) {
      questId = takePendingQuestId(pendingQuotes, quotes) ?? resolver.resolveQuotes(quotes);
    }
    if (questId === null) questId = questIdForMessage(message);
  }
  const nextMessage = withQuestTag(message, questId);
  resolver.add(questId, text);
  return nextMessage;
}

function withQuestTag(message, id) {
  if (parseUserQuestTag(visibleTextOf(message)).questId !== null) return message;
  const content = Array.isArray(message.content) ? message.content : [];
  return {
    ...message,
    content: [
      { type: 'text', text: `[${id}] ` },
      ...content,
    ],
  };
}

function sessionHistory(agent) {
  try {
    const session = agent?.session;
    if (session === undefined || typeof session.deriveMessages !== 'function') return [];
    const messages = session.deriveMessages();
    return Array.isArray(messages) ? messages : [];
  } catch (error) {
    console.warn(`[quest] could not read session history: ${error?.message ?? error}`);
    return [];
  }
}

async function respond(request, response, origin, modeStore, canChangeMode, quoteIntents) {
  try {
    if (request.method !== 'POST') {
      send(response, 405, failure('METHOD_NOT_ALLOWED', 'POST only'));
      return;
    }
    if (!trusted(request, origin)) {
      send(response, 401, failure('UNAUTHORIZED', 'the DSH browser session is required'));
      return;
    }
    const body = await readBody(request);
    let message;
    try {
      message = JSON.parse(body);
    } catch {
      throw new QuestError('INVALID_JSON', 'request body must be JSON');
    }
    const method = typeof message?.method === 'string' ? message.method : '';
    const args = isRecord(message?.args) ? message.args : {};
    const value = dispatch(modeStore, method, args, canChangeMode, quoteIntents);
    send(response, 200, { ok: true, value });
  } catch (error) {
    send(response, 200, failure(error?.code ?? 'INTERNAL', String(error?.message ?? error)));
  }
}

function dispatch(modeStore, method, args, canChangeMode, quoteIntents) {
  const sessionId = requireSessionId(args);
  const state = () => ({
    on: modeStore.isOn(sessionId),
  });
  switch (method) {
    case 'state':
      return state();
    case 'setMode': {
      if (typeof args.on !== 'boolean') {
        throw new QuestError('INVALID_ARGUMENT', 'on must be a boolean');
      }
      if (!modeStore.isEligibleSession(sessionId)) return state();
      if (args.on !== modeStore.isOn(sessionId) && !canChangeMode(sessionId)) {
        throw new QuestError('TURN_RUNNING', 'Finish the current turn before changing Quest mode.');
      }
      modeStore.set(sessionId, args.on);
      return state();
    }
    case 'quoteInserted': {
      if (typeof args.text !== 'string' || args.text.trim() === '' || args.text.length > 100_000) {
        throw new QuestError('INVALID_ARGUMENT', 'text must be a non-empty selection');
      }
      if (typeof args.questId !== 'string' || !/^q_[0-9a-f]{8}$/iu.test(args.questId)) {
        throw new QuestError('INVALID_ARGUMENT', 'questId must be a quest id');
      }
      const now = Date.now();
      const list = (quoteIntents.get(sessionId) ?? []).filter(entry => now - entry.at < 30 * 60 * 1000);
      list.push({ text: args.text, questId: args.questId.toLowerCase(), at: now });
      if (list.length > 20) list.splice(0, list.length - 20);
      quoteIntents.set(sessionId, list);
      return null;
    }
    default:
      throw new QuestError('UNKNOWN_METHOD', `unknown quest RPC method: ${method || '(empty)'}`);
  }
}

function requireSessionId(args) {
  const value = args?.sessionId;
  if (!isValidSessionId(value)) {
    throw new QuestError('INVALID_ARGUMENT', 'sessionId must be a non-empty string');
  }
  return value;
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A DSH page always carries the auth cookie; a cross-site page carries its own origin. */
function trusted(request, origin) {
  const cookie = request.headers.cookie;
  if (typeof cookie !== 'string' || !/(?:^|;\s*)dsh-auth-[^=;]+=/.test(cookie)) return false;
  const requested = request.headers.origin;
  if (typeof requested !== 'string' || requested === '') return true;
  return requested === 'dsh-app://app' || (origin !== undefined && requested === origin);
}

function firstHeader(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === 'string' ? raw.split(',')[0].trim() : '';
}

/** The origin the browser used, including a public host forwarded by a proxy. */
function requestOriginOf(request) {
  const host = firstHeader(request?.headers?.['x-forwarded-host']) || firstHeader(request?.headers?.host);
  if (host === '' || !/^[a-z0-9.:\-[\]]+$/i.test(host)) return undefined;
  const forwardedProto = firstHeader(request?.headers?.['x-forwarded-proto']).toLowerCase();
  const proto = forwardedProto === 'https' || forwardedProto === 'http'
    ? `${forwardedProto}:`
    : (request?.socket?.encrypted === true ? 'https:' : 'http:');
  try {
    return new URL(`${proto}//${host}`).origin;
  } catch {
    return undefined;
  }
}

/** The DSH host origin when the request does not carry a usable Host header. */
function deployedOriginOf(ctx) {
  try {
    const webApp = typeof ctx.get === 'function' ? ctx.get('webApp') : undefined;
    const advertised = typeof webApp?.getAdvertisedUrl === 'function' ? webApp.getAdvertisedUrl() : '';
    if (typeof advertised === 'string' && advertised !== '') return new URL(advertised).origin;
  } catch { /* fall through */ }
  try {
    const origin = ctx.webServer.getOrigin();
    if (typeof origin === 'string' && origin !== '') return new URL(origin).origin;
  } catch { /* no listener origin available */ }
  return undefined;
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) {
      throw new QuestError('BODY_TOO_LARGE', 'request body too large');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function failure(code, message) {
  return { ok: false, error: { code, message } };
}

function send(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}

class QuestError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
