/**
 * Quest mode browser half, merged into the ds-bot client bundle.
 *
 * Extracted from the dsh-quest 1.0.0 client.js bundle: the
 * window.__ModuleLoader__ factory wrapper is replaced by createQuestPlugin(),
 * so ds-bot's own client entry can apply it with its existing plugin context.
 * The behavior (slot registrations, view target, RPC client, styles, locale)
 * is unchanged from dsh-quest 1.0.0.
 */
import * as React from 'react'

export function createQuestPlugin() {
  const h = React.createElement;
  const {
    useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  } = React;


  const NS = 'quest';
  const RPC_PATH = '/quest/rpc';
  const SOURCE_VIEW = 'quest';
  const CHAT_VIEW = 'chat';
  const STYLE_ID = 'dsh-quest-styles';
  const ARCHIVE_STORAGE_KEY = 'dsh-quest:archived-quests:v1';
  const EMPTY_MODE = Object.freeze({
    status: 'loading', on: false, busy: false, error: null,
  });
  const EMPTY_VIEW_SNAPSHOT = Object.freeze({ quest: true });
  const EMPTY_ORDER = Object.freeze([]);
  const QUEST_ID_PATTERN = 'q_[0-9a-f]{8}';
  const USER_TAG_RE = new RegExp(`^\\[(${QUEST_ID_PATTERN})\\]`, 'i');
  const REPLY_TAG_RE = new RegExp(`^\\[reply:(${QUEST_ID_PATTERN})\\]`, 'i');
  const ANY_QUEST_TAG_RE = new RegExp(`\\[(?:reply:)?${QUEST_ID_PATTERN}\\]`, 'gi');
  const QUOTE_RE = /^ {0,3}>[^\r\n]*(?:\r?\n {0,3}>[^\r\n]*)*/gmu;
  const QUOTE_HINT_TTL_MS = 30 * 60 * 1000;

  const zh = {
    'view.quest': 'Quest',
    'view.questLabel': 'Quest',
    'view.questId': 'Quest id',
    'view.untitled': '未命名 Quest',
    'view.you': '你',
    'view.agent': 'Agent',
    'view.running': '正在处理',
    'view.idle': '就绪',
    'view.error': '错误',
    'view.warning': '警告',
    'view.loading': '正在加载 Quest…',
    'view.loadingThread': '正在加载会话…',
    'view.enabling': '正在进入 Quest 模式…',
    'view.off': '本会话尚未开启 Quest 模式。',
    'view.enter': '进入 Quest 模式',
    'view.modeError': 'Quest 模式不可用。',
    'view.retry': '重试',
    'view.empty': '在下方发送消息开始新的 Quest；引用一条消息会继续已有的 Quest。',
    'view.quote': '引用文本',
    'view.quoteSource': '引用自 Quest',
    'view.quoteSourceUnknown': '来源未确定',
    'view.quoteSourceUnknownNoTarget': '来源未确定',
    'view.quoteSourceUnknownHint': '未匹配到引用来源，发送后将归到最新 Quest。',
    'view.quoteQuest': '引用',
    'view.quoteQuestTitle': '引用此 Quest 的最新已完成消息',
    'view.quoteQuestEmpty': '暂无可引用的已完成消息',
    'view.archiveQuest': '归档',
    'view.archiveQuestTitle': '归档此 Quest（可在“已归档”中恢复）',
    'view.archiveQuestDisabled': '运行中的 Quest 不能归档',
    'view.archived': '已归档（{count}）',
    'view.unarchive': '取消归档',
    'view.unarchiveQuestTitle': '取消归档并恢复此 Quest',
    'view.unmarked': '未标记消息（{count}）',
    'view.unmarkedHint': '这里只列出没有 Quest 标记的可见回复。模型漏写标记的回复会出现在这里；thinking/reasoning、带工具调用的过程文字、system/runtime 上下文，以及用户回复完成后由系统上下文触发的未标记输出不计入。引用其中匹配的内容仍可继续对应的 Quest。',
    'view.modeChangeError': 'Quest 模式切换失败。',
    'view.offRunning': '当前 turn 结束后会进入 Quest 模式。',
    'view.tokenLimit': '已达到输出 token 上限。',
    'view.replying': '正在回复…',
    'view.loadOlder': '加载更早消息',
    'view.loadingOlder': '加载中…',
    'view.subagent': 'Quest 模式仅适用于普通会话。',
    'view.attachmentImage': '[图片]',
    'view.attachmentFile': '[文件]',
    'mode.label': 'Quest 模式',
    'mode.stateOn': '开',
    'mode.stateOff': '关',
    'mode.stateError': '错误',
    'mode.enter': '进入 Quest 模式',
    'mode.exit': '退出 Quest 模式',
    'mode.onTooltip': '本会话的 Quest 模式已开启。点击退出。',
    'mode.offTooltip': '为本会话开启 Quest 模式。',
    'mode.busy': '正在更新 Quest 模式…',
    'mode.loading': '正在检查 Quest 模式…',
    'mode.runningTooltip': '当前 turn 结束后才能切换 Quest 模式。',
  };

  const en = {
    'view.quest': 'Quest',
    'view.questLabel': 'Quest',
    'view.questId': 'Quest id',
    'view.untitled': 'Untitled quest',
    'view.you': 'You',
    'view.agent': 'Agent',
    'view.running': 'Working',
    'view.idle': 'Ready',
    'view.error': 'Error',
    'view.warning': 'Warning',
    'view.loading': 'Loading quest…',
    'view.loadingThread': 'Loading conversation…',
    'view.enabling': 'Entering Quest mode…',
    'view.off': 'Quest mode is off for this session.',
    'view.enter': 'Enter Quest mode',
    'view.modeError': 'Quest mode is unavailable.',
    'view.retry': 'Retry',
    'view.empty': 'Send a message to start a new quest. Quote a message to continue an existing quest.',
    'view.quote': 'Quote text',
    'view.quoteSource': 'Quote from quest',
    'view.quoteSourceUnknown': 'Source not found',
    'view.quoteSourceUnknownNoTarget': 'Source not found',
    'view.quoteSourceUnknownHint': 'No matching quote source; sending will continue the latest quest.',
    'view.quoteQuest': 'Quote',
    'view.quoteQuestTitle': 'Quote the latest completed message in this quest',
    'view.quoteQuestEmpty': 'No completed message to quote yet',
    'view.archiveQuest': 'Archive',
    'view.archiveQuestTitle': 'Archive this quest (restore it from Archived)',
    'view.archiveQuestDisabled': 'A running quest cannot be archived',
    'view.archived': 'Archived ({count})',
    'view.unarchive': 'Unarchive',
    'view.unarchiveQuestTitle': 'Unarchive and restore this quest',
    'view.unmarked': 'Unmarked messages ({count})',
    'view.unmarkedHint': 'Only visible replies without a quest tag appear here. Replies where the model forgot the tag land here; thinking/reasoning, process text in tool-call steps, system/runtime context, and untagged output triggered by system context after the human reply is complete are not counted. Quoting a matching message can still continue its quest.',
    'view.modeChangeError': 'Quest mode change failed.',
    'view.offRunning': 'Quest mode will turn on after the current turn finishes.',
    'view.tokenLimit': 'Output token limit reached.',
    'view.replying': 'Replying…',
    'view.loadOlder': 'Load earlier messages',
    'view.loadingOlder': 'Loading…',
    'view.subagent': 'Quest mode is only available for ordinary sessions.',
    'view.attachmentImage': '[image]',
    'view.attachmentFile': '[file]',
    'mode.label': 'Quest mode',
    'mode.stateOn': 'on',
    'mode.stateOff': 'off',
    'mode.stateError': 'error',
    'mode.enter': 'Enter Quest mode',
    'mode.exit': 'Exit Quest mode',
    'mode.onTooltip': 'Quest mode is on for this session. Click to leave it.',
    'mode.offTooltip': 'Turn on Quest mode for this session.',
    'mode.busy': 'Updating Quest mode…',
    'mode.loading': 'Checking Quest mode…',
    'mode.runningTooltip': 'Finish the current turn before changing Quest mode.',
  };

  const STYLES = `
  .dq-view {
    --dq-accent: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
    box-sizing: border-box;
    width: 100%;
    padding: 16px calc(var(--dsh-composer-side-clearance, 16px) + 16px) 24px;
    display: flex;
    justify-content: center;
    color: var(--dsw-alias-label-primary);
  }
  .dq-column {
    width: 100%;
    max-width: var(--dsh-chat-content-width, 748px);
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .dq-mode-toggle {
    --dq-accent: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    padding: 0 9px;
    border: 1px solid var(--dsw-alias-border-l2);
    border-radius: 999px;
    background: transparent;
    color: var(--dsw-alias-label-secondary);
    font: inherit;
    font-size: 12px;
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
  }
  .dq-mode-toggle:hover:not(:disabled) {
    background: color-mix(in srgb, currentColor 8%, transparent);
    color: var(--dsw-alias-label-primary);
  }
  .dq-mode-toggle[data-on='true'] {
    color: var(--dsw-alias-label-primary);
    border-color: color-mix(in srgb, var(--dq-accent) 45%, var(--dsw-alias-border-l2));
    background: color-mix(in srgb, var(--dq-accent) 10%, transparent);
  }
  .dq-mode-toggle[data-on='true'] svg,
  .dq-mode-toggle[data-on='true'] .dq-mode-dot {
    color: var(--dq-accent);
  }
  .dq-mode-toggle[data-error='true'] {
    color: var(--dsw-alias-state-error-primary);
    border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-border-l2));
  }
  .dq-mode-toggle:disabled {
    opacity: 0.55;
    cursor: default;
  }
  .dq-mode-toggle:focus-visible,
  .dq-button:focus-visible,
  .dq-quest-toggle:focus-visible,
  .dq-quest-quote:focus-visible,
  .dq-quest-archive:focus-visible,
  .dq-quote-action:focus-visible,
  .dq-unmarked summary:focus-visible,
  .dq-archived summary:focus-visible {
    outline: 2px solid var(--dq-accent);
    outline-offset: 2px;
  }
  .dq-mode-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    flex: none;
  }
  .dq-mode-state {
    color: var(--dsw-alias-label-secondary);
    font-size: 11px;
    line-height: 1;
    white-space: nowrap;
  }
  .dq-mode-toggle[data-on='true'] .dq-mode-state {
    color: var(--dsw-alias-label-primary);
  }
  .dq-mode-toggle[data-error='true'] .dq-mode-state {
    color: inherit;
  }
  .dq-mode-error {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 4px 10px;
  }
  .dq-mode-error-detail {
    flex-basis: 100%;
    color: var(--dsw-alias-label-tertiary);
    font-size: 11px;
    line-height: 1.5;
    overflow-wrap: anywhere;
  }
  .dq-quests {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .dq-quest {
    min-width: 0;
    border-top: 0.5px solid var(--dsw-alias-border-l1);
  }
  .dq-quest-entering {
    animation: dq-quest-enter 300ms ease-out;
  }
  .dq-quest-entering > .dq-quest-head .dq-quest-title {
    animation: dq-quest-title-enter 800ms ease-out;
  }
  @keyframes dq-quest-enter {
    from { opacity: 0; transform: translateY(12px); }
    to { opacity: 1; transform: translateY(0); }
  }
  @keyframes dq-quest-title-enter {
    from { color: var(--dq-accent); }
    to { color: var(--dsw-alias-label-primary); }
  }
  .dq-quest-head {
    --dq-quest-hover: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 6%, transparent));
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    margin: 0 -8px;
  }
  .dq-quest[data-open='true'] > .dq-quest-head {
    position: sticky;
    top: 0;
    z-index: 3;
    background: var(--dsw-alias-bg-base);
    box-shadow: 0 1px 0 var(--dsw-alias-border-l1);
  }
  .dq-quest-head:hover,
  .dq-quest[data-open='true'] > .dq-quest-head:hover {
    background:
  linear-gradient(var(--dq-quest-hover), var(--dq-quest-hover)),
  var(--dsw-alias-bg-base);
    border-radius: 8px;
  }
  .dq-quest-toggle {
    box-sizing: border-box;
    display: flex;
    align-items: center;
    flex: 1 1 auto;
    gap: 10px;
    min-width: 0;
    padding: 10px 8px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color 120ms ease;
  }
  .dq-quest-quote,
  .dq-quest-archive {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: none;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--dsw-alias-label-secondary);
    cursor: pointer;
    transition: background-color 120ms ease, color 120ms ease;
  }
  .dq-quest-quote:hover:not(:disabled),
  .dq-quest-archive:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 6%, transparent));
    color: var(--dsw-alias-label-primary);
  }
  .dq-quest-quote:disabled,
  .dq-quest-archive:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .dq-quest-chevron {
    flex: none;
    width: 6px;
    height: 6px;
    border-right: 1.5px solid currentColor;
    border-bottom: 1.5px solid currentColor;
    color: var(--dsw-alias-label-tertiary);
    transform: rotate(-45deg);
    transition: transform 200ms ease, color 120ms ease;
  }
  .dq-quest-toggle[aria-expanded='true'] .dq-quest-chevron {
    color: var(--dsw-alias-label-secondary);
    transform: rotate(45deg);
  }
  .dq-quest-heading {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .dq-quest-title {
    overflow: hidden;
    color: var(--dsw-alias-label-primary);
    font-size: 14px;
    font-weight: 500;
    line-height: 20px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dq-quest-body {
    display: grid;
    grid-template-rows: 0fr;
    min-width: 0;
    transition: grid-template-rows 200ms ease;
  }
  .dq-quest-body[data-open='true'] {
    grid-template-rows: 1fr;
  }
  .dq-quest-body-in {
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    padding: 4px 0 18px;
  }
  .dq-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    color: var(--dsw-alias-label-tertiary);
    font-size: 12px;
    line-height: 18px;
  }
  .dq-kicker {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--dsw-alias-label-tertiary);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.02em;
  }
  .dq-kicker[data-running='true'] {
    color: var(--dq-accent);
  }
  .dq-kicker[data-tone='error'] {
    color: var(--dsw-alias-state-error-primary);
  }
  .dq-kicker[data-tone='warning'] {
    color: var(--dsw-alias-state-warn-label);
  }
  .dq-sep {
    color: var(--dsw-alias-label-caption);
  }
  .dq-id {
    color: var(--dsw-alias-label-tertiary);
    font-family: var(--ds-font-family-code, ui-monospace, monospace);
    font-size: 11px;
    line-height: 18px;
  }
  .dq-state {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: none;
    padding-top: 2px;
    color: var(--dsw-alias-label-secondary);
    font-size: 12px;
    line-height: 18px;
    white-space: nowrap;
  }
  .dq-state-spinner {
    flex: none;
    width: 10px;
    height: 10px;
    border: 1.5px solid color-mix(in srgb, var(--dq-accent) 25%, transparent);
    border-top-color: var(--dq-accent);
    border-radius: 50%;
    animation: dq-spin 0.9s linear infinite;
  }
  @keyframes dq-spin {
    to { transform: rotate(360deg); }
  }
  .dq-state[data-tone='error'] {
    color: var(--dsw-alias-state-error-primary);
  }
  .dq-state[data-tone='warning'] {
    color: var(--dsw-alias-state-warn-label);
  }
  .dq-user {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;
    min-width: 0;
  }
  .dq-user-bubble {
    box-sizing: border-box;
    max-width: min(calc(var(--dsh-chat-content-width, 748px) * 0.702), 82%);
    padding: 10px 14px;
    border-radius: 16px;
    background: color-mix(in srgb, var(--dq-accent) 10%, var(--dsw-alias-bg-layer-2));
    color: var(--dsw-alias-label-primary);
    font-size: var(--dsh-content-font-size, 14px);
    line-height: calc(22px + var(--dsh-content-font-delta, 0px));
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  body[data-ds-dark-theme] .dq-user-bubble {
    background: color-mix(in srgb, var(--dq-accent) 14%, var(--dsw-alias-bg-layer-2));
  }
  .dq-user-text {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    font-size: inherit;
    line-height: inherit;
  }
  .dq-user-bubble > * + * { margin-top: 8px; }
  .dq-extras {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 5px;
    max-width: min(calc(var(--dsh-chat-content-width, 748px) * 0.702), 82%);
  }
  .dq-extra {
    display: inline-flex;
    padding: 1px 6px;
    border-radius: var(--dsw-radius-sm, 4px);
    background: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
    color: var(--dsw-alias-label-secondary);
    font-size: 11px;
    line-height: 18px;
  }
  .dq-reply {
    min-width: 0;
  }
  .dq-reply-body {
    min-width: 0;
    color: var(--dsw-alias-label-primary);
    font-size: var(--dsh-content-font-size, 14px);
    line-height: calc(24px + var(--dsh-content-font-delta, 0px));
    overflow-wrap: anywhere;
  }
  .dq-reply-body > :first-child { margin-top: 0; }
  .dq-reply-body > :last-child { margin-bottom: 0; }
  .dq-reply-body p { margin: 0 0 12px; white-space: pre-wrap; }
  .dq-reply-body h1,
  .dq-reply-body h2 {
    margin: 20px 0 10px;
    line-height: 1.35;
    font-weight: 650;
  }
  .dq-reply-body h3,
  .dq-reply-body h4 {
    margin: 16px 0 8px;
    line-height: 1.4;
    font-weight: 650;
  }
  .dq-reply-body h1 { font-size: 1.34em; font-weight: 700; }
  .dq-reply-body h2 { font-size: 1.2em; }
  .dq-reply-body h3 { font-size: 1.08em; }
  .dq-reply-body h4 { font-size: 1em; }
  .dq-reply-body ul,
  .dq-reply-body ol {
    margin: 0 0 12px;
    padding-left: 22px;
  }
  .dq-reply-body li { margin: 0; }
  .dq-reply-body li + li { margin-top: 6px; }
  .dq-reply-body blockquote {
    margin: 0 0 12px;
    padding: 8px 12px;
    border-left: 3px solid var(--dsw-alias-border-l2);
    border-radius: 0 8px 8px 0;
    background: color-mix(in srgb, var(--dsw-alias-label-primary) 3.5%, transparent);
    color: var(--dsw-alias-label-secondary);
  }
  .dq-reply-body code,
  .dq-inline-code {
    padding: 1px 5px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
    box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent);
    font-family: var(--ds-font-family-code, ui-monospace, monospace);
    font-size: 0.875em;
  }
  .dq-code {
    margin: 0 0 12px;
    padding: 12px 14px;
    overflow-x: auto;
    border: 0.5px solid var(--dsw-alias-border-l1);
    border-radius: 10px;
    background: var(--dsw-alias-markdown-code-block, var(--dsw-alias-bg-layer-2));
    white-space: pre;
    tab-size: 2;
    font-family: var(--ds-font-family-code, ui-monospace, monospace);
    font-size: 13px;
    line-height: 20px;
  }
  .dq-code code { padding: 0; background: transparent; box-shadow: none; font-size: inherit; }
  .dq-reply-body a { color: var(--dsw-alias-link, var(--dq-accent)); text-underline-offset: 2px; }
  .dq-reply-body hr {
    margin: 16px 0;
    border: 0;
    border-top: 1px solid var(--dsw-alias-border-l1);
  }
  .dq-pending {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--dsw-alias-label-tertiary);
    font-size: 12px;
    line-height: 18px;
  }
  .dq-pending .dq-mode-dot {
    animation: dq-pulse 1.2s ease-in-out infinite;
  }
  @keyframes dq-pulse {
    0%, 100% { opacity: 0.35; }
    50% { opacity: 1; }
  }
  .dq-reply > .dq-reply-body + .dq-pending { margin-top: 8px; }
  .dq-notice {
    padding: 2px 0;
    color: var(--dsw-alias-state-error-primary);
    font-size: 12px;
    line-height: 1.55;
    overflow-wrap: anywhere;
  }
  .dq-notice[data-tone='warning'] {
    color: var(--dsw-alias-state-warn-label);
  }
  .dq-unmarked {
    border: 0;
    border-top: 0.5px solid var(--dsw-alias-border-l1);
    color: var(--dsw-alias-label-secondary);
  }
  .dq-unmarked summary {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px 0;
    cursor: pointer;
    font-size: 12px;
    line-height: 1.5;
    list-style: none;
    user-select: none;
  }
  .dq-unmarked summary::-webkit-details-marker { display: none; }
  .dq-unmarked summary::before {
    content: '';
    flex: none;
    width: 5px;
    height: 5px;
    border-right: 1.5px solid currentColor;
    border-bottom: 1.5px solid currentColor;
    transform: rotate(-45deg);
    transition: transform 120ms ease;
  }
  .dq-unmarked[open] summary::before { transform: rotate(45deg); }
  .dq-unmarked summary:hover { color: var(--dsw-alias-label-primary); }
  .dq-unmarked-body {
    display: flex;
    flex-direction: column;
    gap: 16px;
    padding: 0 0 14px;
  }
  .dq-unmarked-hint {
    color: var(--dsw-alias-label-tertiary);
    font-size: 11px;
    line-height: 1.55;
    user-select: none;
  }
  .dq-archived {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    margin-top: 2px;
    color: var(--dsw-alias-label-tertiary);
  }
  .dq-archived > summary {
    display: inline-flex;
    align-items: center;
    align-self: flex-end;
    gap: 5px;
    padding: 4px 2px;
    color: inherit;
    font-size: 11px;
    line-height: 16px;
    list-style: none;
    cursor: pointer;
    user-select: none;
  }
  .dq-archived > summary::-webkit-details-marker { display: none; }
  .dq-archived > summary::before {
    content: '';
    flex: none;
    width: 4px;
    height: 4px;
    border-right: 1.4px solid currentColor;
    border-bottom: 1.4px solid currentColor;
    transform: rotate(-45deg);
    transition: transform 120ms ease;
  }
  .dq-archived[open] > summary::before { transform: rotate(45deg); }
  .dq-archived > summary:hover { color: var(--dsw-alias-label-secondary); }
  .dq-archived > summary svg {
    flex: none;
    color: var(--dsw-alias-label-tertiary);
  }
  .dq-archived-body {
    display: flex;
    flex-direction: column;
    gap: 0;
    margin-top: 4px;
    padding: 2px 8px;
    border: 0.5px solid var(--dsw-alias-border-l1);
    border-radius: 8px;
    background: color-mix(in srgb, var(--dsw-alias-label-primary) 3%, transparent);
  }
  .dq-archived-item {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    padding: 8px 0;
    border-top: 0.5px solid var(--dsw-alias-border-l1);
  }
  .dq-archived-item:first-child {
    border-top: 0;
  }
  .dq-archived-text {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .dq-archived-title {
    overflow: hidden;
    color: var(--dsw-alias-label-primary);
    font-size: 13px;
    font-weight: 500;
    line-height: 20px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dq-archived-id {
    color: var(--dsw-alias-label-tertiary);
    font-family: var(--ds-font-family-code, ui-monospace, monospace);
    font-size: 11px;
    line-height: 16px;
  }
  .dq-archived-restore {
    flex: none;
  }
  .dq-unmarked-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-top: 14px;
    border-top: 1px solid var(--dsw-alias-border-l1);
  }
  .dq-state-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    padding: 40px 18px;
    color: var(--dsw-alias-label-secondary);
    text-align: center;
    font-size: 13px;
    line-height: 1.6;
  }
  .dq-state-card[data-error='true'] { color: var(--dsw-alias-state-error-primary); }
  .dq-state-detail {
    max-width: 62ch;
    color: var(--dsw-alias-label-tertiary);
    font-size: 11px;
    overflow-wrap: anywhere;
  }
  .dq-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 28px;
    padding: 0 12px;
    border: 1px solid var(--dsw-alias-border-l2);
    border-radius: 999px;
    background: transparent;
    color: var(--dsw-alias-label-secondary);
    font: inherit;
    font-size: 12px;
    line-height: 1;
    cursor: pointer;
  }
  .dq-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 8%, transparent));
    color: var(--dsw-alias-label-primary);
  }
  .dq-button:disabled { opacity: 0.55; cursor: default; }
  .dq-state-card .dq-button {
    border-color: transparent;
    background: var(--dq-accent);
    color: var(--dsw-alias-label-on-color);
  }
  .dq-state-card .dq-button:hover:not(:disabled) {
    background: color-mix(in srgb, var(--dq-accent) 90%, transparent);
    color: var(--dsw-alias-label-on-color);
  }
  .dq-empty {
    padding: 32px 16px;
    color: var(--dsw-alias-label-secondary);
    text-align: center;
    font-size: 13px;
    line-height: 1.6;
  }
  .dq-older {
    display: flex;
    justify-content: center;
  }
  .dq-quote-action {
    box-sizing: border-box;
    position: fixed;
    z-index: 40;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 28px;
    padding: 0 12px;
    border: 0.5px solid var(--dsw-alias-border-l2);
    border-radius: 999px;
    background: var(--dsw-alias-bg-layer-2);
    color: var(--dsw-alias-label-primary);
    box-shadow: var(--dsw-shadow-lv3, 0 2px 8px rgba(0, 0, 0, 0.12));
    font: inherit;
    font-size: 12px;
    line-height: 1;
    cursor: pointer;
  }
  .dq-quote-action:hover {
    background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 6%, transparent));
  }
  .dq-quote-sources {
    --dq-accent: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
    display: flex;
    flex-direction: column;
    gap: 4px;
    box-sizing: border-box;
    width: 100%;
    max-width: var(--dsh-composer-card-max-width, 780px);
    min-width: 0;
    margin: 0 auto;
  }
  .dq-quote-source {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 4px 8px;
    border: 0.5px solid var(--dsw-alias-border-l1);
    border-radius: 8px;
    background: var(--dsw-alias-bg-layer-2);
    color: var(--dsw-alias-label-secondary);
    font-size: 12px;
    line-height: 18px;
  }
  .dq-quote-source[data-resolved='false'] {
    color: var(--dsw-alias-label-tertiary);
  }
  .dq-quote-source svg {
    flex: none;
    color: var(--dq-accent);
  }
  .dq-quote-source[data-resolved='false'] svg {
    color: var(--dsw-alias-state-warn-primary);
  }
  .dq-quote-source-label {
    flex: none;
    color: var(--dsw-alias-label-tertiary);
  }
  .dq-quote-source-title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    color: var(--dsw-alias-label-primary);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dq-quote-source[data-resolved='false'] .dq-quote-source-title {
    color: var(--dsw-alias-label-secondary);
  }
  .dq-quote-source-id {
    flex: none;
    color: var(--dsw-alias-label-tertiary);
    font-family: var(--ds-font-family-code, ui-monospace, monospace);
    font-size: 11px;
  }
  @media (prefers-reduced-motion: reduce) {
    .dq-pending .dq-mode-dot { animation: none; }
    .dq-state-spinner { animation: none; }
    .dq-unmarked summary::before { transition: none; }
    .dq-archived > summary::before { transition: none; }
    .dq-quest-chevron { transition: none; }
    .dq-quest-body { transition: none; }
    .dq-quest-toggle { transition: none; }
    .dq-quest-quote { transition: none; }
    .dq-quest-archive { transition: none; }
    .dq-quest-entering { animation: none; }
    .dq-quest-entering > .dq-quest-head .dq-quest-title { animation: none; }
  }
  `;

  // ---------------------------------------------------------------------
  // Mode state shared by the toggles and the Quest view.
  // ---------------------------------------------------------------------

  const modeStates = new Map();
  const modeListeners = new Set();
  const modeRequests = new Map();
  const modeRetryTimers = new Map();
  const modeRetryCounts = new Map();
  const collapsedQuestsBySession = new Map();
  const collapsedQuestsInitializedBySession = new Set();
  const questLastUserBySession = new Map();
  const questEntranceBaselineBySession = new Map();
  const quoteDisplayHintsBySession = new Map();

  function nextCollapsedQuests({
    questIds, latestQuestId, focusQuestId, hasActiveQuests, initialized,
    newlyLoadedQuestIds, currentCollapsed,
  }) {
    if (!initialized && hasActiveQuests) {
      const openId = focusQuestId ?? latestQuestId ?? null;
      const collapsed = new Set(questIds);
      if (openId !== null) collapsed.delete(openId);
      return { collapsed, initialized: true };
    }
    if (focusQuestId !== null) {
      const collapsed = new Set(questIds);
      collapsed.delete(focusQuestId);
      return { collapsed, initialized };
    }
    if (newlyLoadedQuestIds.length > 0) {
      const collapsed = new Set(currentCollapsed ?? []);
      for (const questId of newlyLoadedQuestIds) {
        if (questId !== latestQuestId) collapsed.add(questId);
      }
      return { collapsed, initialized };
    }
    return { collapsed: null, initialized };
  }

  function nextQuestEntrance(questIds, latestQuestId, baseline) {
    if (baseline === undefined) {
      // First observation of a Session in this tab: treat everything already
      // present as history so a reload does not animate the whole list.
      return { baseline: new Set(questIds), entering: null };
    }
    const entering = latestQuestId !== null && !baseline.has(latestQuestId)
      ? latestQuestId
      : null;
    for (const questId of questIds) baseline.add(questId);
    return { baseline, entering };
  }

  function collectNewSteerableQueueIds(queue, seen) {
    const ids = [];
    if (!Array.isArray(queue)) return ids;
    for (const item of queue) {
      if (item === null || typeof item !== 'object') continue;
      if (item.source?.kind !== 'user') continue;
      if (typeof item.id !== 'string' || seen.has(item.id)) continue;
      seen.add(item.id);
      ids.push(item.id);
    }
    return ids;
  }

  function readArchivedQuests(sessionId) {
    try {
      if (typeof window === 'undefined' || window.localStorage === null || window.localStorage === undefined) return [];
      const raw = window.localStorage.getItem(ARCHIVE_STORAGE_KEY);
      if (raw === null) return [];
      const parsed = JSON.parse(raw);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
      const value = parsed[sessionId];
      if (!Array.isArray(value)) return [];
      return [...new Set(value.filter(id => typeof id === 'string' && id !== ''))];
    } catch {
      return [];
    }
  }

  function writeArchivedQuests(sessionId, archived) {
    try {
      if (typeof window === 'undefined' || window.localStorage === null || window.localStorage === undefined) return;
      const raw = window.localStorage.getItem(ARCHIVE_STORAGE_KEY);
      let parsed = {};
      if (raw !== null) {
        const value = JSON.parse(raw);
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) parsed = value;
      }
      const list = [...archived].filter(id => typeof id === 'string' && id !== '');
      if (list.length === 0) delete parsed[sessionId];
      else parsed[sessionId] = list;
      window.localStorage.setItem(ARCHIVE_STORAGE_KEY, JSON.stringify(parsed));
    } catch {
      // Archive state remains in memory when localStorage is unavailable.
    }
  }

  function subscribeMode(listener) {
    modeListeners.add(listener);
    return () => { modeListeners.delete(listener); };
  }

  function emitMode() {
    for (const listener of [...modeListeners]) {
      try {
        listener();
      } catch (error) {
        console.error('[quest] mode listener failed:', error);
      }
    }
  }

  function getModeState(sessionId) {
    return modeStates.get(sessionId) ?? EMPTY_MODE;
  }

  function putModeState(sessionId, state) {
    modeStates.set(sessionId, state);
    emitMode();
  }

  function scheduleModeRetry(sessionId, delayMs = 1800) {
    if (modeRetryTimers.has(sessionId)) return;
    const attempt = (modeRetryCounts.get(sessionId) ?? 0) + 1;
    if (attempt > 3) return;
    modeRetryCounts.set(sessionId, attempt);
    const timer = setTimeout(() => {
      modeRetryTimers.delete(sessionId);
      const current = getModeState(sessionId);
      if (current.status === 'error') {
        void refreshQuestMode(sessionId).catch(() => undefined);
      }
    }, delayMs);
    modeRetryTimers.set(sessionId, timer);
  }

  function clearModeRetry(sessionId) {
    const timer = modeRetryTimers.get(sessionId);
    if (timer !== undefined) clearTimeout(timer);
    modeRetryTimers.delete(sessionId);
  }

  function ensureQuestMode(sessionId) {
    if (modeStates.has(sessionId) || modeRequests.has(sessionId)) return;
    putModeState(sessionId, { status: 'loading', on: false, busy: false, error: null });
    void refreshQuestMode(sessionId).catch(() => undefined);
  }

  function refreshQuestMode(sessionId) {
    const existing = modeRequests.get(sessionId);
    if (existing !== undefined) return existing;
    const previous = getModeState(sessionId);
    if (previous.status === 'ready') {
      // Keep the previous answer visible while revalidating; only a first
      // load needs the blocking loading state.
      putModeState(sessionId, { ...previous, busy: true, error: null });
    } else {
      putModeState(sessionId, { status: 'loading', on: previous.on, busy: false, error: null });
    }
    clearModeRetry(sessionId);
    const request = questRpc('state', { sessionId })
      .then((value) => {
        const next = {
          status: 'ready',
          on: value?.on === true,
          busy: false,
          error: null,
        };
        modeRetryCounts.delete(sessionId);
        putModeState(sessionId, next);
        return next;
      })
      .catch((error) => {
        const message = String(error?.message ?? error);
        const next = {
          status: 'error',
          on: previous.on,
          busy: false,
          error: message,
        };
        putModeState(sessionId, next);
        scheduleModeRetry(sessionId);
        throw error;
      })
      .finally(() => {
        modeRequests.delete(sessionId);
      });
    modeRequests.set(sessionId, request);
    return request;
  }

  function setQuestMode(sessionId, on) {
    const existing = modeRequests.get(sessionId);
    if (existing !== undefined) return existing;
    const previous = getModeState(sessionId);
    putModeState(sessionId, { ...previous, busy: true, error: null });
    clearModeRetry(sessionId);
    const request = questRpc('setMode', { sessionId, on })
      .then((value) => {
        const next = {
          status: 'ready',
          on: value?.on === true,
          busy: false,
          error: null,
        };
        modeRetryCounts.delete(sessionId);
        putModeState(sessionId, next);
        return next;
      })
      .catch((error) => {
        const message = String(error?.message ?? error);
        const next = {
          ...previous,
          busy: false,
          error: message,
        };
        putModeState(sessionId, next);
        throw error;
      })
      .finally(() => {
        modeRequests.delete(sessionId);
      });
    modeRequests.set(sessionId, request);
    return request;
  }

  function useQuestMode(sessionId) {
    const state = useStoreSubscription(
      subscribeMode,
      () => getModeState(sessionId),
    );
    useEffect(() => {
      ensureQuestMode(sessionId);
    }, [sessionId]);
    return state;
  }

  function clearModeResources() {
    for (const timer of modeRetryTimers.values()) clearTimeout(timer);
    modeRetryTimers.clear();
    modeRequests.clear();
  }

  const useStoreSubscription = typeof useSyncExternalStore === 'function'
    ? useSyncExternalStore
    : function useFallbackSyncExternalStore(subscribe, getSnapshot) {
      const [value, setValue] = useState(getSnapshot);
      useEffect(() => {
        const update = () => setValue(getSnapshot());
        update();
        return subscribe(update);
      }, [subscribe]);
      return value;
    };

  async function questRpc(method, args) {
    const response = await fetch(RPC_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method, args: args ?? {} }),
    });
    const payload = await response.json().catch(() => null);
    if (!payload || payload.ok !== true) {
      const error = new Error(payload?.error?.message || `Quest RPC failed (${response.status})`);
      error.code = payload?.error?.code;
      throw error;
    }
    return payload.value;
  }

  // ---------------------------------------------------------------------
  // Message protocol and Markdown rendering.
  // ---------------------------------------------------------------------

  function parseUserQuestTag(text) {
    const raw = String(text ?? '');
    const trimmed = raw.replace(/^\s+/u, '');
    if (trimmed === '') return { state: 'empty', questId: null, body: '' };
    const match = USER_TAG_RE.exec(trimmed);
    if (match === null) return { state: 'unmarked', questId: null, body: trimmed };
    return {
      state: 'marked',
      questId: match[1].toLowerCase(),
      body: trimmed.slice(match[0].length).replace(/^\s+/u, ''),
    };
  }

  function parseAgentReplyTag(text, streaming) {
    // A partial reply marker is held back while the reply is still streaming.
    const raw = String(text ?? '');
    const trimmed = raw.replace(/^\s+/u, '');
    if (trimmed === '') return { state: 'empty', questId: null, body: '' };
    const match = REPLY_TAG_RE.exec(trimmed);
    if (match !== null) {
      return {
        state: 'marked',
        questId: match[1].toLowerCase(),
        body: trimmed.slice(match[0].length).replace(/^\s+/u, ''),
      };
    }
    if (streaming) {
      const lower = trimmed.toLowerCase();
      const prefix = '[reply:q_';
      if (prefix.startsWith(lower)) return { state: 'pending', questId: null, body: '' };
      if (lower.startsWith(prefix) && !lower.includes(']')) {
        return { state: 'pending', questId: null, body: '' };
      }
    }
    return { state: 'unmarked', questId: null, body: trimmed };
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
      const cleaned = quoteTextOf(source.slice(start, end));
      if (cleaned.trim() !== '') ranges.push({ start, end, text: cleaned });
    }
    return ranges;
  }

  function quoteTextsOf(text) {
    return quoteRangesOf(text).map(range => range.text);
  }

  function textWithoutQuotes(text) {
    const source = String(text ?? '');
    const ranges = quoteRangesOf(source);
    if (ranges.length === 0) return source;
    let out = '';
    let cursor = 0;
    for (const range of ranges) {
      out += source.slice(cursor, range.start);
      cursor = range.end;
    }
    out += source.slice(cursor);
    return out;
  }

  function questTitle(text, qt) {
    const source = String(text ?? '');
    const body = textWithoutQuotes(source).replace(/\s+/gu, ' ').trim();
    const quote = quoteTextsOf(source)[0] ?? '';
    const titleSource = body !== ''
      ? body
      : stripQuestTags(quote).replace(/\s+/gu, ' ').trim();
    return titleSource === '' ? qt('view.untitled') : trimTitle(titleSource);
  }

  function isTextBlock(block) {
    return block !== null
      && typeof block === 'object'
      && block.type === 'text'
      && typeof block.text === 'string';
  }

  function textOfBlocks(blocks, kindKey) {
    if (!Array.isArray(blocks)) return '';
    const texts = [];
    for (const block of blocks) {
      if (kindKey === 'type') {
        if (isTextBlock(block)) texts.push(block.text);
      } else if (block?.kind === 'text' && typeof block.text === 'string') {
        texts.push(block.text);
      }
    }
    return texts.join('\n');
  }

  function extrasOfUserContent(content) {
    const extras = [];
    if (!Array.isArray(content)) return extras;
    for (const block of content) {
      if (block === null || typeof block !== 'object') continue;
      if (block.type === 'image') {
        extras.push({ kind: 'image', name: typeof block.attachment?.name === 'string' ? block.attachment.name : '' });
      } else if (block.type === 'file') {
        extras.push({ kind: 'file', name: typeof block.attachment?.name === 'string' ? block.attachment.name : '' });
      } else if (block.type !== undefined && block.type !== 'text') {
        extras.push({ kind: block.type, name: '' });
      }
    }
    return extras;
  }

  function assistantTextOf(data) {
    // Only visible text belongs to the quest protocol. Reasoning/thinking
    // blocks and other assistant protocol blocks are never replies.
    return textOfBlocks(data?.blocks, 'kind');
  }

  function assistantHasToolCall(data) {
    return Array.isArray(data?.blocks)
      && data.blocks.some(block => block?.kind === 'tool-call' || block?.type === 'tool-call');
  }

  function trimTitle(text) {
    const line = String(text ?? '').split('\n').find(part => part.trim().length > 0)?.trim() ?? '';
    if (line.length <= 72) return line;
    return `${line.slice(0, 72).trimEnd()}…`;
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

  function syntheticQuestId(key, used) {
    for (let salt = 0; salt < 1000; salt += 1) {
      const seed = salt === 0 ? String(key) : `${key}:${salt}`;
      let hash = 0x811c9dc5;
      for (let index = 0; index < seed.length; index += 1) {
        hash ^= seed.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
      }
      const id = `q_${(hash >>> 0).toString(16).padStart(8, '0')}`;
      if (!used.has(id)) {
        used.add(id);
        return id;
      }
    }
    throw new Error('quest: could not allocate a display quest id');
  }

  function rememberQuoteDisplayHint(sessionId, text, groupId) {
    if (typeof sessionId !== 'string' || typeof text !== 'string' || typeof groupId !== 'string') return;
    const now = Date.now();
    const list = (quoteDisplayHintsBySession.get(sessionId) ?? [])
      .filter(hint => hint !== null && typeof hint === 'object'
        && typeof hint.at === 'number' && now - hint.at < QUOTE_HINT_TTL_MS);
    list.push({ text, groupId, at: now });
    if (list.length > 20) list.splice(0, list.length - 20);
    quoteDisplayHintsBySession.set(sessionId, list);
  }

  function resolveQuotedGroup(quotes, hints, corpus, assignedGroupIds, fallbackGroupId) {
    const usable = [];
    for (const quote of quotes ?? []) {
      const normalized = normalizeForMatch(quote);
      if (normalized === '') continue;
      const compact = compactMatchText(normalized);
      if (compact.length < 2) continue;
      usable.push({ normalized, compact });
    }
    if (usable.length === 0) return fallbackGroupId ?? null;
    const now = Date.now();
    for (let index = hints.length - 1; index >= 0; index -= 1) {
      const hint = hints[index];
      if (hint === null || typeof hint !== 'object') continue;
      if (typeof hint.groupId !== 'string' || !assignedGroupIds.has(hint.groupId)) continue;
      if (typeof hint.at === 'number' && now - hint.at > QUOTE_HINT_TTL_MS) continue;
      const normalized = normalizeForMatch(hint.text);
      if (normalized === '') continue;
      const compact = compactMatchText(normalized);
      if (compact.length < 2) continue;
      if (usable.some(quote => quote.normalized === normalized || quote.compact === compact)) {
        return hint.groupId;
      }
    }
    for (let index = corpus.length - 1; index >= 0; index -= 1) {
      const entry = corpus[index];
      if (entry === null || typeof entry !== 'object'
        || typeof entry.text !== 'string' || entry.text === '') continue;
      const normalized = normalizeForMatch(entry.text);
      if (normalized === '') continue;
      const compact = compactMatchText(normalized);
      for (const quote of usable) {
        if (normalized.includes(quote.normalized) || compact.includes(quote.compact)) {
          return entry.groupId;
        }
      }
    }
    return fallbackGroupId ?? null;
  }

  function resolveDraftQuoteSources(quotes, analysis, sessionId) {
    const assignedGroupIds = new Set(analysis.quests.map(quest => quest.id));
    const corpus = [];
    for (const quest of analysis.quests) {
      for (const entry of quest.entries) {
        if (typeof entry.groupId !== 'string') continue;
        if ((entry.role === 'user' || entry.role === 'agent')
          && typeof entry.text === 'string' && entry.text !== '') {
          corpus.push({ groupId: entry.groupId, text: entry.text, position: entry.position });
        }
      }
    }
    corpus.sort((left, right) => left.position - right.position);
    const hints = quoteDisplayHintsBySession.get(sessionId) ?? [];
    const latest = analysis.quests.length > 0
      ? analysis.quests[analysis.quests.length - 1].id
      : null;
    const groups = [];
    const seen = new Set();
    for (const quote of quotes) {
      const groupId = resolveQuotedGroup([quote], hints, corpus, assignedGroupIds, null);
      const key = groupId ?? '\u0000unknown';
      if (seen.has(key)) continue;
      seen.add(key);
      groups.push({ groupId });
    }
    return { groups, latest };
  }

  function classifyNodes(snapshot, qt, sessionId) {
    const entries = [];
    const untagged = [];
    const notices = [];
    if (!snapshot || !snapshot.nodes) {
      return { quests: [], unmarked: [], history: [], notices };
    }

    let orderIndex = 0;
    let currentQuestId = null;
    let questStart = null;
    let humanTurn = true;
    let humanPromptPending = true;
    let systemContext = false;
    for (const key of snapshot.order ?? EMPTY_ORDER) {
      orderIndex += 1;
      const node = snapshot.nodes.get(key);
      if (node === undefined) continue;
      if (node.kind === 'turn-trigger') {
        const sourceKind = typeof node.data?.source?.kind === 'string' ? node.data.source.kind : null;
        if (sourceKind !== 'retry') {
          humanTurn = false;
          systemContext = true;
        }
        continue;
      }
      if (node.kind === 'context') {
        systemContext = true;
        continue;
      }
      if (node.kind === 'user' || node.kind === 'steering') {
        const data = node.data ?? {};
        const text = textOfBlocks(data.content, 'type');
        const extras = extrasOfUserContent(data.content);
        if (text === '' && extras.length === 0) continue;
        const sourceKind = typeof data.source?.kind === 'string' ? data.source.kind : null;
        if (sourceKind !== null && sourceKind !== 'user') {
          // Runtime/system context can arrive as a user node in some
          // snapshots. It is not a human prompt and never belongs in the
          // Quest view or in Unmarked messages.
          systemContext = true;
          if (data.waking === true) humanTurn = false;
          continue;
        }
        humanTurn = true;
        humanPromptPending = true;
        systemContext = false;
        const parsed = parseUserQuestTag(text);
        const entry = {
          key,
          role: 'user',
          text: parsed.body,
          extras,
          position: orderIndex,
          questId: parsed.questId,
        };
        if (parsed.questId === null) {
          currentQuestId = null;
          untagged.push(entry);
        } else {
          currentQuestId = parsed.questId;
          if (questStart === null) questStart = orderIndex;
          entries.push(entry);
        }
        continue;
      }
      if (node.kind === 'assistant-step') {
        const data = node.data ?? {};
        const text = assistantTextOf(data);
        if (text === '') continue;
        const streaming = data.status === 'running';
        const parsed = parseAgentReplyTag(text, streaming);
        if (parsed.state === 'empty') continue;
        if (parsed.state === 'marked') {
          entries.push({
            key,
            role: 'agent',
            text: parsed.body,
            streaming,
            pending: false,
            position: orderIndex,
            questId: parsed.questId,
          });
          if (humanPromptPending) {
            humanPromptPending = false;
            systemContext = false;
          }
        } else if (parsed.state === 'pending' && streaming) {
          if (!humanTurn || (!humanPromptPending && systemContext)) continue;
          const entry = {
            key,
            role: 'agent',
            text: '',
            streaming: true,
            pending: true,
            position: orderIndex,
            questId: currentQuestId,
          };
          if (currentQuestId === null) untagged.push(entry);
          else entries.push(entry);
        } else if (assistantHasToolCall(data)) {
          // Text that accompanies a tool call is process narration, not a
          // user-facing reply. It is not part of the quest protocol and must
          // not be counted as an unmarked reply.
        } else if (humanTurn && (humanPromptPending || !systemContext)) {
          // An untagged reply to an active human prompt is a genuine
          // Unmarked candidate. Untagged output after the human reply is
          // complete, or from a system-triggered turn, is runtime/system
          // output and must not be counted as an unmarked quest reply.
          const pendingHuman = humanPromptPending;
          if (pendingHuman) {
            humanPromptPending = false;
            systemContext = false;
          }
          untagged.push({
            key,
            role: 'agent',
            text: parsed.body,
            streaming,
            pending: false,
            position: orderIndex,
            questId: null,
          });
        }
        continue;
      }
      if (node.kind === 'turn-error' || node.kind === 'turn-max-tokens') {
        let message = '';
        if (node.kind === 'turn-error') {
          const data = node.data ?? {};
          message = typeof data.message === 'string' && data.message.length > 0
            ? data.message
            : (typeof data.code === 'string' ? data.code : '');
        } else {
          message = qt('view.tokenLimit');
        }
        if (message !== '') {
          const entry = {
            key,
            role: 'notice',
            text: message,
            tone: node.kind === 'turn-error' ? 'error' : 'warning',
            position: orderIndex,
          };
          if (currentQuestId === null) notices.push(entry);
          else entries.push({ ...entry, questId: currentQuestId });
        }
      }
    }

    const history = [];
    const unmarked = [];
    for (const entry of untagged) {
      if (questStart === null || entry.position < questStart) history.push(entry);
      else unmarked.push(entry);
    }

    // Compatibility: an older Host, or a session from before the Host
    // protocol reload, can put several unquoted prompts under one quest id.
    // The view still treats each unquoted prompt as its own quest; quoted
    // continuations are assigned by the local quote hint or by matching the
    // quote text against earlier entries. New Host tags are unaffected.
    const ordered = [...entries].sort((left, right) => left.position - right.position);
    const userByTag = new Map();
    for (const entry of ordered) {
      if (entry.role !== 'user') continue;
      const tag = entry.questId;
      if (typeof tag !== 'string' || tag === '') continue;
      const list = userByTag.get(tag) ?? [];
      list.push(entry);
      userByTag.set(tag, list);
    }
    const ambiguousTags = new Set();
    const quotesByKey = new Map();
    for (const [tag, list] of userByTag) {
      if (list.length <= 1) continue;
      let unquoted = 0;
      for (const entry of list) {
        const quotes = quoteTextsOf(entry.text);
        quotesByKey.set(entry.key, quotes);
        if (quotes.length === 0) unquoted += 1;
      }
      if (unquoted > 1) ambiguousTags.add(tag);
    }

    const usedGroupIds = new Set();
    for (const entry of ordered) {
      if (typeof entry.questId === 'string' && entry.questId !== '') usedGroupIds.add(entry.questId);
    }
    if (ambiguousTags.size === 0) {
      for (const entry of ordered) entry.groupId = entry.questId;
    } else {
      const hints = typeof sessionId === 'string' ? (quoteDisplayHintsBySession.get(sessionId) ?? []) : [];
      const currentGroupByTag = new Map();
      const assignedGroupIds = new Set();
      const corpus = [];
      let latestGroupId = null;
      for (const entry of ordered) {
        const tag = entry.questId;
        const ambiguous = typeof tag === 'string' && ambiguousTags.has(tag);
        let groupId;
        if (entry.role === 'user') {
          if (!ambiguous) {
            groupId = tag;
            currentGroupByTag.set(tag, groupId);
          } else {
            const quotes = quotesByKey.get(entry.key) ?? quoteTextsOf(entry.text);
            if (quotes.length === 0) {
              groupId = syntheticQuestId(entry.key, usedGroupIds);
            } else {
              groupId = resolveQuotedGroup(quotes, hints, corpus, assignedGroupIds, latestGroupId);
              if (groupId === null) groupId = syntheticQuestId(entry.key, usedGroupIds);
            }
            currentGroupByTag.set(tag, groupId);
          }
          entry.groupId = groupId;
          assignedGroupIds.add(groupId);
          latestGroupId = groupId;
          corpus.push({ groupId, text: entry.text });
        } else {
          if (ambiguous) {
            groupId = currentGroupByTag.get(tag);
            if (groupId === undefined) {
              groupId = syntheticQuestId(entry.key, usedGroupIds);
              currentGroupByTag.set(tag, groupId);
            }
          } else {
            groupId = tag;
          }
          entry.groupId = groupId;
          assignedGroupIds.add(groupId);
          if (entry.role === 'agent' && typeof entry.text === 'string' && entry.text !== '') {
            corpus.push({ groupId, text: entry.text });
          }
        }
      }
    }

    const groups = new Map();
    for (const entry of ordered) {
      const questId = entry.groupId;
      if (typeof questId !== 'string' || questId === '') continue;
      let group = groups.get(questId);
      if (group === undefined) {
        group = { id: questId, entries: [], lastPosition: entry.position, firstUserText: null };
        groups.set(questId, group);
      }
      group.entries.push(entry);
      if (entry.position > group.lastPosition) group.lastPosition = entry.position;
      if (entry.role === 'user' && group.firstUserText === null) {
        if (entry.text.trim() !== '') group.firstUserText = entry.text;
        else if (Array.isArray(entry.extras) && entry.extras.length > 0) {
          group.firstUserText = extrasTitleOf(entry.extras, qt);
        }
      }
    }
    const quests = [...groups.values()].sort((left, right) => left.lastPosition - right.lastPosition);

    return { quests, unmarked, history, notices };
  }

  function renderInline(text) {
    const source = String(text ?? '');
    if (source === '') return source;
    const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
    const nodes = [];
    let last = 0;
    let match;
    let index = 0;
    while ((match = pattern.exec(source)) !== null) {
      if (match.index > last) nodes.push(source.slice(last, match.index));
      const token = match[0];
      if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
        nodes.push(h('strong', { key: `i${index}` }, renderInline(token.slice(2, -2))));
      } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
        nodes.push(h('code', { key: `i${index}`, className: 'dq-inline-code' }, token.slice(1, -1)));
      } else {
        const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
        if (link !== null && /^https?:\/\//iu.test(link[2])) {
          nodes.push(h('a', {
            key: `i${index}`,
            href: link[2],
            target: '_blank',
            rel: 'noreferrer noopener',
          }, link[1]));
        } else {
          nodes.push(token);
        }
      }
      last = match.index + token.length;
      index += 1;
    }
    if (last < source.length) nodes.push(source.slice(last));
    return nodes;
  }

  function renderParagraphLines(lines, keyBase) {
    const nodes = [];
    lines.forEach((line, index) => {
      if (index > 0) nodes.push(h('br', { key: `br-${keyBase}-${index}` }));
      const inline = renderInline(line);
      if (Array.isArray(inline)) nodes.push(...inline.map((part, partIndex) => (
        typeof part === 'object' ? React.cloneElement(part, { key: `p-${keyBase}-${index}-${partIndex}` }) : part
      )));
      else nodes.push(inline);
    });
    return nodes;
  }

  function renderMarkdown(text) {
    const lines = String(text ?? '').replace(/\r\n?/gu, '\n').split('\n');
    const blocks = [];
    let paragraph = [];
    let listType = null;
    let listItems = [];
    let index = 0;

    const flushParagraph = () => {
      if (paragraph.length === 0) return;
      blocks.push(h('p', { key: `p${blocks.length}` }, renderParagraphLines(paragraph, `${blocks.length}`)));
      paragraph = [];
    };
    const flushList = () => {
      if (listItems.length === 0) { listType = null; return; }
      const tag = listType === 'ol' ? 'ol' : 'ul';
      blocks.push(h(tag, { key: `l${blocks.length}` }, listItems.map((item, itemIndex) => (
        h('li', { key: `li${itemIndex}` }, renderInline(item))
      ))));
      listItems = [];
      listType = null;
    };

    while (index < lines.length) {
      const line = lines[index];
      const fence = /^```([\w-]*)\s*$/u.exec(line);
      if (fence !== null) {
        flushParagraph();
        flushList();
        const code = [];
        index += 1;
        while (index < lines.length && !/^```\s*$/u.test(lines[index])) {
          code.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) index += 1;
        blocks.push(h('pre', { key: `c${blocks.length}`, className: 'dq-code' },
          h('code', null, code.join('\n'))));
        continue;
      }
      if (line.trim() === '') {
        flushParagraph();
        flushList();
        index += 1;
        continue;
      }
      const heading = /^(#{1,6})\s+(.+)$/u.exec(line);
      if (heading !== null) {
        flushParagraph();
        flushList();
        const level = Math.min(heading[1].length, 4);
        blocks.push(h(`h${level}`, { key: `h${blocks.length}` }, renderInline(heading[2])));
        index += 1;
        continue;
      }
      const bullet = /^\s*[-*+]\s+(.+)$/u.exec(line);
      const ordered = /^\s*\d+[.)]\s+(.+)$/u.exec(line);
      if (bullet !== null || ordered !== null) {
        flushParagraph();
        const type = ordered !== null ? 'ol' : 'ul';
        if (listType !== null && listType !== type) flushList();
        listType = type;
        listItems.push((ordered ?? bullet)[1]);
        index += 1;
        continue;
      }
      if (/^>\s?/u.test(line)) {
        flushParagraph();
        flushList();
        const quote = [];
        while (index < lines.length && /^>\s?/u.test(lines[index])) {
          quote.push(lines[index].replace(/^>\s?/u, ''));
          index += 1;
        }
        blocks.push(h('blockquote', { key: `q${blocks.length}` },
          renderParagraphLines(quote, `q${blocks.length}`)));
        continue;
      }
      if (/^\s*(?:---+|\*\*\*+|___+)\s*$/u.test(line)) {
        flushParagraph();
        flushList();
        blocks.push(h('hr', { key: `r${blocks.length}` }));
        index += 1;
        continue;
      }
      flushList();
      paragraph.push(line);
      index += 1;
    }
    flushParagraph();
    flushList();
    return blocks;
  }

  function QuestMark({ size = 12 }) {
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
    h('path', { d: 'M8 4.55 11.45 8 8 11.45 4.55 8Z', fill: 'currentColor' }));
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
    }));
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
    }));
  }

  function statusLabel(running, qt) {
    return running ? qt('view.running') : qt('view.idle');
  }

  function latestQuotableEntry(quest) {
    if (quest === null || quest === undefined || !Array.isArray(quest.entries)) return null;
    for (let index = quest.entries.length - 1; index >= 0; index -= 1) {
      const entry = quest.entries[index];
      if (entry === null || typeof entry !== 'object') continue;
      if (entry.role !== 'user' && entry.role !== 'agent') continue;
      if (entry.pending === true || entry.streaming === true) continue;
      if (typeof entry.text !== 'string' || entry.text.trim() === '') continue;
      return entry;
    }
    return null;
  }

  const QUEST_COLLAPSE_MS = 200;

  function useQuestCollapse(open) {
    const [shown, setShown] = useState(open);
    const [expanded, setExpanded] = useState(open);
    useEffect(() => {
      if (open) {
        setShown(true);
        return undefined;
      }
      setExpanded(false);
      const timer = setTimeout(() => setShown(false), QUEST_COLLAPSE_MS);
      return () => clearTimeout(timer);
    }, [open]);
    useEffect(() => {
      if (!open || !shown) return undefined;
      const frame = requestAnimationFrame(() => setExpanded(true));
      return () => cancelAnimationFrame(frame);
    }, [open, shown]);
    return { shown, expanded };
  }

  function QuestSection({ quest, open, onToggle, onQuote, onArchive, qt, isLatest, running, entering }) {
    const { shown, expanded } = useQuestCollapse(open);
    const live = quest.entries.some(entry => entry.role === 'agent' && entry.streaming === true);
    const working = live || (isLatest && running === true);
    const lastEntry = quest.entries.length > 0 ? quest.entries[quest.entries.length - 1] : null;
    const lastTone = lastEntry?.role === 'notice'
      && (lastEntry.tone === 'error' || lastEntry.tone === 'warning')
      ? lastEntry.tone
      : null;
    let stateText = null;
    let stateTone = null;
    if (working) {
      stateText = statusLabel(true, qt);
    } else if (lastTone !== null) {
      stateTone = lastTone;
      stateText = lastTone === 'error' ? qt('view.error') : qt('view.warning');
    } else if (isLatest) {
      stateText = statusLabel(false, qt);
    }
    const title = questTitle(quest.firstUserText, qt);
    const quotable = latestQuotableEntry(quest);
    return h('section', {
      className: entering === true ? 'dq-quest dq-quest-entering' : 'dq-quest',
      'data-quest-id': quest.id,
      'data-open': open ? 'true' : 'false',
    },
      h('div', { className: 'dq-quest-head' },
        h('button', {
          type: 'button',
          className: 'dq-quest-toggle',
          'aria-expanded': open,
          onClick: () => onToggle(!open),
        },
        h('span', { className: 'dq-quest-chevron', 'aria-hidden': 'true' }),
        h('span', { className: 'dq-quest-heading' },
          h('span', { className: 'dq-quest-title', title }, title),
          h('span', { className: 'dq-meta' },
            h('span', {
              className: 'dq-kicker',
              'data-running': working ? 'true' : undefined,
              'data-tone': stateTone ?? undefined,
            },
            h(QuestMark, { size: 11 }),
            qt('view.questLabel')),
            h('span', { className: 'dq-sep', 'aria-hidden': 'true' }, '·'),
            h('span', { className: 'dq-id', title: qt('view.questId') }, quest.id))),
        stateText !== null
          ? h('span', {
            className: 'dq-state',
            'data-running': working ? 'true' : undefined,
            'data-tone': stateTone ?? undefined,
            role: stateTone === 'error' ? 'alert' : 'status',
            title: stateTone !== null && lastEntry?.role === 'notice' ? lastEntry.text : undefined,
          },
          working ? h('span', { className: 'dq-state-spinner', 'aria-hidden': 'true' }) : null,
          stateText)
          : null),
        h('button', {
          type: 'button',
          className: 'dq-quest-archive',
          disabled: working,
          title: working ? qt('view.archiveQuestDisabled') : qt('view.archiveQuestTitle'),
          'aria-label': working
            ? qt('view.archiveQuestDisabled')
            : `${qt('view.archiveQuestTitle')} · ${title}`,
          onClick: () => {
            if (!working && typeof onArchive === 'function') onArchive();
          },
        }, h(ArchiveGlyph, { size: 14 })),
        h('button', {
          type: 'button',
          className: 'dq-quest-quote',
          disabled: quotable === null,
          title: quotable === null ? qt('view.quoteQuestEmpty') : qt('view.quoteQuestTitle'),
          'aria-label': quotable === null
            ? qt('view.quoteQuestEmpty')
            : `${qt('view.quoteQuestTitle')} · ${title}`,
          onClick: () => {
            if (quotable !== null && typeof onQuote === 'function') onQuote(quotable);
          },
        }, h(QuoteGlyph, { size: 14 }))),
      h('div', {
        className: 'dq-quest-body',
        'data-open': expanded ? 'true' : 'false',
        'aria-hidden': expanded ? undefined : true,
        inert: expanded ? undefined : true,
      }, shown
        ? h('div', { className: 'dq-quest-body-in' },
          quest.entries.map(entry => renderEntry(entry, qt)))
        : null));
  }

  function QuoteSourceDock({ input, session, sessionId, useQuestChat, t: qt }) {
    if (session === undefined || session === null) return null;
    if (session.subagent !== null && session.subagent !== undefined) return null;
    if (session.removed === true) return null;
    const resolvedSessionId = typeof sessionId === 'string' ? sessionId : session.sessionId;
    if (typeof resolvedSessionId !== 'string') return null;
    const draft = typeof input?.draft === 'string' ? input.draft : '';
    if (draft === '') return null;
    const quotes = quoteTextsOf(draft);
    if (quotes.length === 0) return null;
    return h(QuoteSourceList, { quotes, sessionId: resolvedSessionId, useQuestChat, qt });
  }

  function QuoteSourceList({ quotes, sessionId, useQuestChat, qt }) {
    const mode = useQuestMode(sessionId);
    const snapshot = useQuestChat(s => s);
    const analysis = useMemo(
      () => snapshot === undefined || mode.status !== 'ready' || !mode.on
        ? null
        : classifyNodes(snapshot, qt, sessionId),
      [snapshot, qt, sessionId, mode.status, mode.on],
    );
    if (analysis === null) return null;
    const { groups, latest } = resolveDraftQuoteSources(quotes, analysis, sessionId);
    if (groups.length === 0) return null;
    const questsById = new Map(analysis.quests.map(quest => [quest.id, quest]));
    return h('div', {
      className: 'dq-quote-sources',
      role: 'status',
      'aria-live': 'polite',
    }, groups.map((group) => {
      const resolvedId = group.groupId ?? latest;
      const quest = resolvedId === null ? undefined : questsById.get(resolvedId);
      const title = quest === undefined ? resolvedId : questTitle(quest.firstUserText, qt);
      const label = group.groupId !== null
        ? qt('view.quoteSource')
        : (latest !== null ? qt('view.quoteSourceUnknown') : qt('view.quoteSourceUnknownNoTarget'));
      return h('div', {
        key: group.groupId ?? 'unknown',
        className: 'dq-quote-source',
        'data-resolved': group.groupId !== null ? 'true' : 'false',
        title: group.groupId === null ? qt('view.quoteSourceUnknownHint') : undefined,
      },
      h(QuestMark, { size: 11 }),
      h('span', { className: 'dq-quote-source-label' }, label),
      title !== null ? h('span', {
        className: 'dq-quote-source-title',
        title: typeof title === 'string' ? title : undefined,
      }, title) : null,
      resolvedId !== null ? h('span', { className: 'dq-quote-source-id' }, resolvedId) : null);
    }));
  }

  function QuestSteerDock({ input, session, sessionId, updateQueue }) {
    // DSH's busy-Enter preference is global. In Quest mode, newly queued
    // human prompts are converted to steer so they enter the running turn
    // instead of waiting for it to finish. Prompt queued before Quest mode
    // was enabled keeps its original queue intent.
    const mode = useQuestMode(sessionId);
    const stateRef = useRef(new Map());
    useEffect(() => {
      const queue = Array.isArray(input?.queue) ? input.queue : [];
      const queueIds = queue
        .map(item => (item !== null && typeof item === 'object' ? item.id : null))
        .filter(id => typeof id === 'string');
      let state = stateRef.current.get(sessionId);
      if (state === undefined) {
        state = { seen: new Set(), armed: false };
        stateRef.current.set(sessionId, state);
      }
      if (mode.status !== 'ready' || !mode.on) {
        state.seen = new Set(queueIds);
        state.armed = false;
        return;
      }
      if (!state.armed) {
        // New input after Quest mode is active should steer; anything already
        // queued when the mode is enabled keeps its prior intent.
        for (const id of queueIds) state.seen.add(id);
        state.armed = true;
        return;
      }
      if (session?.running !== true || typeof updateQueue !== 'function') return;
      const ids = collectNewSteerableQueueIds(queue, state.seen);
      for (const id of ids) {
        try {
          void Promise.resolve(updateQueue(id, { kind: 'steer' })).catch(() => undefined);
        } catch {
          // A disposed session or a closed steering window is non-fatal; the
          // message remains in the queue and runs normally.
        }
      }
    }, [input?.queue, mode.status, mode.on, session?.running, sessionId, updateQueue]);
    return null;
  }

  function QuestModeToggle({
    sessionId, useSession, useStore, actions, t: qt, activateQuest, activateChat,
  }) {
    const mode = useQuestMode(sessionId);
    const view = useStore(s => s.view);
    const subagent = useSession(s => s.subagent);
    const running = useSession(s => s.running);
    if (subagent !== null) return null;

    const loading = mode.status === 'loading';
    const failed = mode.status === 'error' || (mode.status === 'ready' && mode.error !== null);
    const on = mode.status === 'ready' && mode.on;
    const disabled = loading || mode.busy || running;
    const label = on ? qt('mode.exit') : qt('mode.enter');
    const tooltip = failed
      ? String(mode.error ?? qt('view.modeChangeError'))
      : mode.busy
        ? qt('mode.busy')
        : running
          ? qt('mode.runningTooltip')
          : on
            ? qt('mode.onTooltip')
            : qt('mode.offTooltip');
    const stateLabel = loading || mode.busy
      ? '…'
      : failed
        ? qt('mode.stateError')
        : on
          ? qt('mode.stateOn')
          : qt('mode.stateOff');

    const click = async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (disabled) return;
      if (mode.status === 'error') {
        void refreshQuestMode(sessionId).catch(() => undefined);
        return;
      }
      if (mode.status !== 'ready') return;
      try {
        const next = !mode.on;
        await setQuestMode(sessionId, next);
        if (next) {
          actions.setView(SOURCE_VIEW);
          try {
            activateQuest?.();
          } catch (error) {
            console.warn('[quest] could not activate the Quest view:', error);
          }
        } else if (view === SOURCE_VIEW) {
          actions.setView(CHAT_VIEW);
          try {
            activateChat?.();
          } catch (error) {
            console.warn('[quest] could not activate the Chat view:', error);
          }
        }
      } catch {
        // The shared mode state carries the visible failure to the toggle
        // label, its tooltip, and the Quest view's error notice.
      }
    };

    return h('button', {
      type: 'button',
      className: 'dq-mode-toggle',
      'data-on': on ? 'true' : undefined,
      'data-error': failed ? 'true' : undefined,
      'aria-pressed': on,
      'aria-busy': loading || mode.busy,
      'aria-label': label,
      title: tooltip,
      disabled,
      onClick: click,
    },
    loading
      ? h('span', { className: 'dq-mode-dot', 'aria-hidden': 'true' })
      : h(QuestMark, { size: 12 }),
    h('span', null, qt('mode.label')),
    h('span', {
      className: 'dq-mode-state',
      role: 'status',
      'aria-live': 'polite',
    }, stateLabel));
  }

  function QuestView({
    sessionId, useSession, useQuestChat, loadOlder, t: qt, inputActions,
  }) {
    const mode = useQuestMode(sessionId);
    const snapshot = useQuestChat(s => s);
    const running = useSession(s => s.running);
    const subagent = useSession(s => s.subagent);
    const removed = useSession(s => s.removed);
    const hasMore = useSession(s => s.hasMore);
    const loadingOlder = useSession(s => s.loadingOlder);
    const decidedRef = useRef(false);
    const rootRef = useRef(null);
    const [collapsedQuests, setCollapsedQuests] = useState(
      () => new Set(collapsedQuestsBySession.get(sessionId) ?? []),
    );
    const [enteringQuestIds, setEnteringQuestIds] = useState(() => new Set());
    const entranceTimersRef = useRef(new Map());
    const [archivedState, setArchivedState] = useState(
      () => ({ sessionId, quests: new Set(readArchivedQuests(sessionId)) }),
    );
    const archivedQuests = archivedState.sessionId === sessionId
      ? archivedState.quests
      : new Set(readArchivedQuests(sessionId));
    const [quoteAction, setQuoteAction] = useState(null);
    const [scrollRequest, setScrollRequest] = useState(0);
    const analysis = snapshot === undefined || subagent !== null || mode.status !== 'ready' || !mode.on
      ? null
      : classifyNodes(snapshot, qt, sessionId);

    useEffect(() => {
      if (subagent !== null) return;
      if (running) return;
      if (mode.status !== 'ready' || mode.busy) return;
      if (decidedRef.current) return;
      decidedRef.current = true;
      if (!mode.on) {
        void setQuestMode(sessionId, true).catch(() => undefined);
      }
    }, [mode.status, mode.on, mode.busy, subagent, running, sessionId]);

    useEffect(() => {
      setCollapsedQuests(new Set(collapsedQuestsBySession.get(sessionId) ?? []));
      setEnteringQuestIds(previous => (previous.size === 0 ? previous : new Set()));
      for (const timer of entranceTimersRef.current.values()) clearTimeout(timer);
      entranceTimersRef.current.clear();
    }, [sessionId]);

    useEffect(() => {
      setArchivedState({ sessionId, quests: new Set(readArchivedQuests(sessionId)) });
    }, [sessionId]);

    useEffect(() => () => {
      for (const timer of entranceTimersRef.current.values()) clearTimeout(timer);
      entranceTimersRef.current.clear();
    }, []);

    useLayoutEffect(() => {
      if (analysis === null) return;
      if (archivedState.sessionId !== sessionId) return;
      const archived = archivedState.quests;
      const scanned = questLastUserBySession.get(sessionId) ?? new Map();
      const next = new Map(scanned);
      const toUnarchive = [];
      const newlyLoaded = [];
      const activeQuests = analysis.quests.filter(quest => !archived.has(quest.id));
      const latestQuest = activeQuests.length > 0
        ? activeQuests[activeQuests.length - 1]
        : null;
      let focusQuestId = null;
      let scrollToLatest = false;
      for (const quest of analysis.quests) {
        let lastUserKey = null;
        for (let index = quest.entries.length - 1; index >= 0; index -= 1) {
          if (quest.entries[index].role === 'user') {
            lastUserKey = quest.entries[index].key;
            break;
          }
        }
        next.set(quest.id, lastUserKey);
        const known = scanned.has(quest.id);
        const changed = known && scanned.get(quest.id) !== lastUserKey;
        if (archived.has(quest.id)) {
          // New user input in an archived quest must bring it back instead
          // of hiding the new turn; streaming updates for the same user
          // prompt do not unarchive it.
          if (changed) {
            toUnarchive.push(quest.id);
            focusQuestId = quest.id;
            scrollToLatest = true;
          }
          continue;
        }
        if (!known) newlyLoaded.push(quest.id);
        const latestChanged = quest === latestQuest && lastUserKey !== null
          && (!known || scanned.get(quest.id) !== lastUserKey);
        if (changed || latestChanged) {
          focusQuestId = quest.id;
          scrollToLatest = true;
        }
      }
      questLastUserBySession.set(sessionId, next);

      // Default disclosure: only the current/processing quest stays open.
      // A new prompt focuses its quest and closes the others; unknown
      // quests (for example older history loaded later) start collapsed.
      const disclosure = nextCollapsedQuests({
        questIds: analysis.quests.map(quest => quest.id),
        latestQuestId: latestQuest?.id ?? null,
        focusQuestId,
        hasActiveQuests: activeQuests.length > 0,
        initialized: collapsedQuestsInitializedBySession.has(sessionId),
        newlyLoadedQuestIds: newlyLoaded,
        currentCollapsed: collapsedQuestsBySession.get(sessionId) ?? new Set(),
      });
      if (disclosure.initialized) collapsedQuestsInitializedBySession.add(sessionId);
      if (disclosure.collapsed !== null) {
        collapsedQuestsBySession.set(sessionId, disclosure.collapsed);
        setCollapsedQuests(disclosure.collapsed);
      }

      if (toUnarchive.length > 0) {
        setArchivedState((previous) => {
          if (previous.sessionId !== sessionId) return previous;
          const updated = new Set(previous.quests);
          let changed = false;
          for (const questId of toUnarchive) {
            if (updated.delete(questId)) changed = true;
          }
          if (!changed) return previous;
          writeArchivedQuests(sessionId, updated);
          return { sessionId, quests: updated };
        });
      }
      const entrance = nextQuestEntrance(
        analysis.quests.map(quest => quest.id),
        latestQuest?.id ?? null,
        questEntranceBaselineBySession.get(sessionId),
      );
      questEntranceBaselineBySession.set(sessionId, entrance.baseline);
      if (entrance.entering !== null) {
        const enteringId = entrance.entering;
        setEnteringQuestIds((previous) => {
          if (previous.has(enteringId)) return previous;
          const updated = new Set(previous);
          updated.add(enteringId);
          return updated;
        });
        const existingTimer = entranceTimersRef.current.get(enteringId);
        if (existingTimer !== undefined) clearTimeout(existingTimer);
        const timer = setTimeout(() => {
          entranceTimersRef.current.delete(enteringId);
          setEnteringQuestIds((previous) => {
            if (!previous.has(enteringId)) return previous;
            const updated = new Set(previous);
            updated.delete(enteringId);
            return updated;
          });
        }, 860);
        entranceTimersRef.current.set(enteringId, timer);
      }
      if (scrollToLatest) setScrollRequest((value) => value + 1);
    }, [analysis, sessionId, archivedState]);

    useEffect(() => {
      if (scrollRequest === 0) return;
      const root = rootRef.current;
      if (root === null) return;
      const scroller = root.closest('[data-conversation-scroll]');
      if (scroller === null) return;
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          scroller.scrollTop = scroller.scrollHeight;
        });
      });
      return () => cancelAnimationFrame(frame);
    }, [scrollRequest]);

    useEffect(() => {
      const root = rootRef.current;
      if (root === null) return undefined;
      const scroller = root.closest('[data-conversation-scroll]');
      if (scroller === null) return undefined;
      let following = true;
      const onScroll = () => {
        const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        following = distance < 96;
      };
      const scrollToEnd = () => {
        if (following) scroller.scrollTop = scroller.scrollHeight;
      };
      scroller.addEventListener('scroll', onScroll, { passive: true });
      let frame = null;
      const onResize = () => {
        if (frame !== null) return;
        frame = requestAnimationFrame(() => {
          frame = null;
          scrollToEnd();
        });
      };
      const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
      observer?.observe(root);
      const first = requestAnimationFrame(() => {
        following = true;
        scrollToEnd();
      });
      return () => {
        scroller.removeEventListener('scroll', onScroll);
        observer?.disconnect();
        cancelAnimationFrame(first);
        if (frame !== null) cancelAnimationFrame(frame);
      };
    }, []);

    useEffect(() => {
      setQuoteAction(null);
      const root = rootRef.current;
      if (root === null) return undefined;
      if (removed || inputActions === undefined || typeof inputActions.insertQuote !== 'function') return undefined;

      let frame = null;
      const readSelection = () => {
        if (frame !== null) return;
        frame = requestAnimationFrame(() => {
          frame = null;
          const selection = window.getSelection();
          if (selection === null || selection.isCollapsed || selection.rangeCount === 0) {
            setQuoteAction(null);
            return;
          }
          const text = selection.toString();
          if (text.trim() === '') {
            setQuoteAction(null);
            return;
          }
          const range = selection.getRangeAt(0);
          const ancestor = range.commonAncestorContainer;
          const element = ancestor instanceof Element ? ancestor : ancestor?.parentElement;
          const content = element?.closest('.dq-user-bubble, .dq-reply-body') ?? null;
          if (content === null || !root.contains(content)
            || content.closest('.dq-reply[data-streaming="true"]') !== null) {
            setQuoteAction(null);
            return;
          }
          const rects = range.getClientRects();
          const rect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
          const top = Math.min(Math.max(8, rect.bottom + 8), Math.max(8, window.innerHeight - 44));
          const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - 96));
          const group = content.closest('[data-quest-id]');
          const groupId = group?.getAttribute('data-quest-id') ?? null;
          const hostGroup = content.closest('[data-host-quest-id]');
          const hostQuestId = hostGroup?.getAttribute('data-host-quest-id') ?? null;
          setQuoteAction({ text, top, left, groupId, hostQuestId });
        });
      };
      const onSelectionChange = () => {
        const selection = window.getSelection();
        if (selection === null || selection.isCollapsed || selection.toString().trim() === '') {
          setQuoteAction(null);
        }
      };
      const onPointerDown = (event) => {
        const target = event.target;
        if (target instanceof Element && target.closest('.dq-quote-action') !== null) return;
        setQuoteAction(null);
      };
      const onPointerUp = (event) => {
        const target = event.target;
        if (target instanceof Element
          && (target.closest('.dq-quote-action') !== null
            || target.closest('.dq-quest-body, .dq-unmarked-body') === null)) return;
        readSelection();
      };
      const onKeyUp = () => { readSelection(); };
      const onKeyDown = (event) => {
        if (event.key === 'Escape') setQuoteAction(null);
      };
      const onWindowBlur = () => { setQuoteAction(null); };
      const onScroll = () => { setQuoteAction(null); };
      const scroller = root.closest('[data-conversation-scroll]');
      root.addEventListener('pointerdown', onPointerDown, true);
      root.addEventListener('pointerup', onPointerUp);
      root.addEventListener('keyup', onKeyUp);
      document.addEventListener('selectionchange', onSelectionChange);
      document.addEventListener('keydown', onKeyDown);
      window.addEventListener('blur', onWindowBlur);
      scroller?.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        if (frame !== null) cancelAnimationFrame(frame);
        root.removeEventListener('pointerdown', onPointerDown, true);
        root.removeEventListener('pointerup', onPointerUp);
        root.removeEventListener('keyup', onKeyUp);
        document.removeEventListener('selectionchange', onSelectionChange);
        document.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('blur', onWindowBlur);
        scroller?.removeEventListener('scroll', onScroll);
      };
    }, [inputActions, removed, sessionId]);

    if (subagent !== null) {
      return h('div', { className: 'dq-view', ref: rootRef, 'data-quest-view': '' },
        h('div', { className: 'dq-column' },
          h('div', { className: 'dq-state-card' }, qt('view.subagent'))));
    }

    if (mode.status === 'loading') {
      return h('div', { className: 'dq-view', ref: rootRef, 'data-quest-view': '' },
        h('div', { className: 'dq-column' },
          h('div', { className: 'dq-state-card' }, qt('view.loading'))));
    }

    if (mode.status === 'error') {
      return h('div', { className: 'dq-view', ref: rootRef, 'data-quest-view': '' },
        h('div', { className: 'dq-column' },
          h('div', { className: 'dq-state-card', 'data-error': 'true', role: 'alert' },
            h('span', null, qt('view.modeError')),
            h('span', { className: 'dq-state-detail' }, String(mode.error ?? '')),
            h('button', {
              type: 'button',
              className: 'dq-button',
              onClick: () => { void refreshQuestMode(sessionId).catch(() => undefined); },
            }, qt('view.retry')))));
    }

    if (!mode.on) {
      return h('div', { className: 'dq-view', ref: rootRef, 'data-quest-view': '' },
        h('div', { className: 'dq-column' },
          h('div', {
            className: 'dq-state-card',
            role: mode.error === null ? undefined : 'alert',
          },
          h('span', null, running ? qt('view.offRunning') : qt('view.off')),
          mode.error === null ? null : h('span', { className: 'dq-state-detail' }, mode.error),
          h('button', {
            type: 'button',
            className: 'dq-button',
            disabled: mode.busy || running,
            onClick: () => { void setQuestMode(sessionId, true).catch(() => undefined); },
          }, qt('view.enter')))));
    }

    if (snapshot === undefined) {
      return h('div', { className: 'dq-view', ref: rootRef, 'data-quest-view': '' },
        h('div', { className: 'dq-column' },
          h('div', { className: 'dq-state-card' }, qt('view.loadingThread'))));
    }

    const showUnmarked = analysis.unmarked.length > 0;
    const activeQuests = analysis.quests.filter(quest => !archivedQuests.has(quest.id));
    const archivedList = analysis.quests.filter(quest => archivedQuests.has(quest.id)).reverse();
    const empty = activeQuests.length === 0 && archivedList.length === 0
      && analysis.notices.length === 0 && !showUnmarked;
    const latestQuestId = activeQuests.length > 0
      ? activeQuests[activeQuests.length - 1].id
      : null;
    const modeError = mode.error;

    const loadEarlier = () => {
      void Promise.resolve(loadOlder()).catch(() => undefined);
    };

    const toggleQuest = (questId, open) => {
      setCollapsedQuests((previous) => {
        const next = new Set(previous);
        if (open) next.delete(questId);
        else next.add(questId);
        collapsedQuestsBySession.set(sessionId, next);
        return next;
      });
    };

    const toggleArchive = (questId, archived) => {
      setArchivedState((previous) => {
        const next = new Set(previous.sessionId === sessionId
          ? previous.quests
          : readArchivedQuests(sessionId));
        if (archived) next.add(questId);
        else next.delete(questId);
        writeArchivedQuests(sessionId, next);
        return { sessionId, quests: next };
      });
    };

    const insertQuoteText = (text, groupId, hostQuestId) => {
      if (inputActions === undefined || typeof inputActions.insertQuote !== 'function') return false;
      if (!inputActions.insertQuote(text)) return false;
      if (typeof groupId === 'string') {
        rememberQuoteDisplayHint(sessionId, text, groupId);
      }
      const hostId = typeof hostQuestId === 'string' ? hostQuestId : groupId;
      if (typeof hostId === 'string') {
        void questRpc('quoteInserted', {
          sessionId,
          text,
          questId: hostId,
        }).catch(() => undefined);
      }
      return true;
    };

    const insertQuote = () => {
      if (quoteAction === null) return;
      if (!insertQuoteText(quoteAction.text, quoteAction.groupId, quoteAction.hostQuestId)) return;
      const selection = window.getSelection();
      selection?.removeAllRanges();
      setQuoteAction(null);
    };

    const quoteQuestEntry = (quest, entry) => {
      if (!insertQuoteText(entry.text, quest.id, entry.questId)) return;
      const selection = window.getSelection();
      selection?.removeAllRanges();
      setQuoteAction(null);
    };

    return h('div', { className: 'dq-view', ref: rootRef, 'data-quest-view': '' },
      h('div', { className: 'dq-column' },
        hasMore
          ? h('div', { className: 'dq-older' }, h('button', {
            type: 'button',
            className: 'dq-button',
            disabled: loadingOlder,
            onClick: loadEarlier,
          }, loadingOlder ? qt('view.loadingOlder') : qt('view.loadOlder')))
          : null,
        modeError === null
          ? null
          : h('div', { className: 'dq-notice dq-mode-error', role: 'alert' },
            h('span', null, qt('view.modeChangeError')),
            h('span', { className: 'dq-mode-error-detail' }, String(modeError))),
        analysis.notices.map(entry => h('div', {
          key: entry.key,
          className: 'dq-notice',
          role: 'status',
          'data-tone': entry.tone ?? undefined,
        }, entry.text)),
        empty
          ? h('div', { className: 'dq-empty' }, qt('view.empty'))
          : null,
        activeQuests.length > 0
          ? h('div', { className: 'dq-quests' },
            activeQuests.map(quest => h(QuestSection, {
              key: quest.id,
              quest,
              open: !collapsedQuests.has(quest.id),
              onToggle: (open) => toggleQuest(quest.id, open),
              onQuote: (entry) => quoteQuestEntry(quest, entry),
              onArchive: () => toggleArchive(quest.id, true),
              qt,
              isLatest: quest.id === latestQuestId,
              running: quest.id === latestQuestId ? running : false,
              entering: enteringQuestIds.has(quest.id),
            })))
          : null,
        showUnmarked
          ? h(CollapsedEntrySection, {
            key: 'unmarked',
            entries: analysis.unmarked,
            qt,
            label: qt('view.unmarked', { count: analysis.unmarked.length }),
            hint: qt('view.unmarkedHint'),
            defaultOpen: activeQuests.length === 0,
          })
          : null,
        archivedList.length > 0
          ? h(ArchivedSection, {
            quests: archivedList,
            qt,
            onUnarchive: (questId) => toggleArchive(questId, false),
          })
          : null),
      quoteAction === null
        ? null
        : h('button', {
          type: 'button',
          className: 'dq-quote-action',
          'aria-label': qt('view.quote'),
          style: { top: `${quoteAction.top}px`, left: `${quoteAction.left}px` },
          onPointerDown: (event) => event.preventDefault(),
          onClick: insertQuote,
        }, qt('view.quote')));
  }

  function extraLabelOf(extra, qt) {
    return extra.kind === 'image'
      ? qt('view.attachmentImage')
      : extra.kind === 'file'
        ? (extra.name.length > 0 ? extra.name : qt('view.attachmentFile'))
        : `[${extra.kind}]`;
  }

  function extrasTitleOf(extras, qt) {
    if (!Array.isArray(extras) || extras.length === 0) return '';
    return extras.map(extra => extraLabelOf(extra, qt)).join(' ');
  }

  function renderExtras(extras, qt) {
    if (!Array.isArray(extras) || extras.length === 0) return null;
    return h('div', { className: 'dq-extras' }, extras.map((extra, index) => (
      h('span', { key: `x${index}`, className: 'dq-extra' }, extraLabelOf(extra, qt))
    )));
  }

  function renderUserContent(text) {
    const source = String(text ?? '');
    const ranges = quoteRangesOf(source);
    if (ranges.length === 0) {
      return source.trim() === ''
        ? []
        : [h('p', { key: 't0', className: 'dq-user-text' }, source)];
    }
    const parts = [];
    let cursor = 0;
    let index = 0;
    for (const range of ranges) {
      const before = source.slice(cursor, range.start).trim();
      if (before !== '') {
        parts.push(h('p', { key: `t${index}`, className: 'dq-user-text' }, before));
        index += 1;
      }
      // The quoted block remains in the sent message for routing and model
      // context, but the Quest chat stream does not display it.
      cursor = range.end;
    }
    const after = source.slice(cursor).trim();
    if (after !== '') parts.push(h('p', { key: `t${index}`, className: 'dq-user-text' }, after));
    return parts;
  }

  function renderUserEntry(entry, qt) {
    const extras = renderExtras(entry.extras, qt);
    const content = renderUserContent(entry.text);
    if (content.length === 0 && extras === null) return null;
    return h('div', {
      key: entry.key,
      className: 'dq-user',
      role: 'group',
      'aria-label': qt('view.you'),
      'data-quest-id': typeof entry.groupId === 'string' ? entry.groupId : undefined,
      'data-host-quest-id': typeof entry.questId === 'string' ? entry.questId : undefined,
    },
    extras,
    content.length > 0
      ? h('div', { className: 'dq-user-bubble' }, ...content)
      : null);
  }

  function renderAgentEntry(entry, qt) {
    const streaming = entry.streaming === true;
    const pending = entry.pending === true || (streaming && entry.text === '');
    return h('div', {
      key: entry.key,
      className: 'dq-reply',
      role: 'group',
      'aria-label': qt('view.agent'),
      'data-quest-id': typeof entry.groupId === 'string' ? entry.groupId : undefined,
      'data-host-quest-id': typeof entry.questId === 'string' ? entry.questId : undefined,
      'data-streaming': streaming ? 'true' : undefined,
    },
    pending
      ? h('div', { className: 'dq-pending', role: 'status' },
        h('span', { className: 'dq-mode-dot', 'aria-hidden': 'true' }), qt('view.replying'))
      : h('div', { className: 'dq-reply-body' }, renderMarkdown(entry.text)),
    streaming && !pending
      ? h('div', { className: 'dq-pending', role: 'status' },
        h('span', { className: 'dq-mode-dot', 'aria-hidden': 'true' }), qt('view.replying'))
      : null);
  }

  function renderEntry(entry, qt) {
    if (entry.role === 'user') return renderUserEntry(entry, qt);
    if (entry.role === 'agent') return renderAgentEntry(entry, qt);
    return h('div', {
      key: entry.key,
      className: 'dq-notice',
      role: 'status',
      'data-tone': entry.tone ?? undefined,
    }, entry.text);
  }

  function ArchivedSection({ quests, qt, onUnarchive }) {
    const label = qt('view.archived', { count: quests.length });
    return h('details', { className: 'dq-archived' },
      h('summary', {
        className: 'dq-archived-summary',
        title: label,
        'aria-label': label,
      },
      h(ArchiveGlyph, { size: 11 }),
      h('span', { 'aria-live': 'polite' }, String(quests.length))),
      h('div', { className: 'dq-archived-body' },
        quests.map((quest) => {
          const title = questTitle(quest.firstUserText, qt);
          return h('div', { key: quest.id, className: 'dq-archived-item' },
            h('div', { className: 'dq-archived-text' },
              h('span', { className: 'dq-archived-title', title }, title),
              h('span', { className: 'dq-archived-id', title: qt('view.questId') }, quest.id)),
            h('button', {
              type: 'button',
              className: 'dq-button dq-archived-restore',
              title: qt('view.unarchiveQuestTitle'),
              'aria-label': `${qt('view.unarchiveQuestTitle')} · ${title}`,
              onClick: () => onUnarchive(quest.id),
            }, qt('view.unarchive')));
        })));
  }

  function CollapsedEntrySection({
    entries, qt, defaultOpen, label, hint,
  }) {
    const live = entries.some(entry => entry.role === 'agent' && entry.streaming === true);
    const [open, setOpen] = useState(defaultOpen === true || live);
    useEffect(() => {
      if (live) setOpen(true);
    }, [live]);
    return h('details', {
      className: 'dq-unmarked',
      open,
      onToggle: (event) => setOpen(event.currentTarget.open),
    },
    h('summary', null, h('span', { 'aria-live': 'polite' }, label)),
    h('div', { className: 'dq-unmarked-body' },
      h('div', { className: 'dq-unmarked-hint' }, hint),
      entries.map(entry => h('div', { key: entry.key, className: 'dq-unmarked-item' },
        renderEntry(entry, qt)))));
  }

  // ---------------------------------------------------------------------
  // Slot registrations and plugin entry.
  // ---------------------------------------------------------------------

  function findConversationStoreEntry(ctx) {
    for (const slotName of ['conversation.session', 'conversation.session.header']) {
      for (const entry of ctx.slots.entries(slotName)) {
        const store = entry?.store;
        if (store === null || typeof store !== 'object') continue;
        if (typeof store.create !== 'function') continue;
        const actions = store.spec?.actions;
        if (actions !== null && typeof actions === 'object' && typeof actions.setView === 'function') {
          return entry;
        }
      }
    }
    return undefined;
  }

  function installModeToggles(ctx) {
    return ctx.slots.inject('conversation.session', () => {
      const entry = findConversationStoreEntry(ctx);
      if (entry === undefined) {
        console.warn('[quest] the conversation store was not found; Quest mode toggles are unavailable');
        return undefined;
      }
      const store = entry.store;
      const injectFor = (sessionId) => ({
        activateQuest: () => ctx.uiConversation.binding(sessionId).activate(SOURCE_VIEW),
        activateChat: () => ctx.uiConversation.binding(sessionId).activate(CHAT_VIEW),
      });
      const register = (slotName, order) => ctx.slots.inject(slotName, () => ctx.slots.register({
        name: slotName,
        id: 'quest-mode',
        order,
        locale: NS,
        store,
        inject: injectFor,
      }, QuestModeToggle));
      const disposers = [
        register('conversation.hero.options', 20),
        register('conversation.session.header.utilities', 20),
      ];
      return () => {
        for (const dispose of disposers) {
          try {
            dispose();
          } catch (error) {
            console.warn('[quest] could not dispose a mode toggle:', error);
          }
        }
      };
    });
  }

  function injectQuestView(ctx) {
    return (sessionId) => {
      const binding = ctx.sessions.binding(sessionId);
      if (binding === undefined) throw new Error(`quest: session "${sessionId}" is unavailable`);
      const chat = ctx.uiConversation.binding(binding).target('chat');
      const scope = ctx.sessions.scope(sessionId);
      const conversation = scope?.get('conversation');
      return {
        hooks: {
          questChat: {
            getSnapshot: () => chat.getSnapshot(),
            subscribe: (listener) => chat.subscribe(listener),
          },
        },
        loadOlder: () => binding.session.loadOlder(),
        updateQueue: conversation === undefined
          ? undefined
          : (itemId, action) => conversation.updateQueue(itemId, action),
      };
    };
  }

  function apply(ctx) {
    const qt = ctx.locale.bind(NS);
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'quest: dictionaries');
    ctx.effect(() => {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.dataset.plugin = 'dsh-quest';
      style.textContent = STYLES;
      document.head.appendChild(style);
      return () => {
        style.remove();
      };
    }, 'quest: styles');
    ctx.effect(() => ctx.uiConversation.views.register({
      target: SOURCE_VIEW,
      create: () => ({
        empty: EMPTY_VIEW_SNAPSHOT,
        replace: () => EMPTY_VIEW_SNAPSHOT,
        apply: () => EMPTY_VIEW_SNAPSHOT,
      }),
    }), 'quest: view target');
    ctx.effect(() => ctx.slots.inject('conversation.view', () => ctx.slots.register({
      name: 'conversation.view',
      id: SOURCE_VIEW,
      order: 5,
      locale: NS,
      label: () => qt('view.quest'),
      inject: injectQuestView(ctx),
    }, QuestView)), 'quest: conversation view');
    ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
      name: 'conversation.input.dock',
      id: 'quest-quote-source',
      order: 10,
      locale: NS,
      inject: injectQuestView(ctx),
    }, QuoteSourceDock)), 'quest: quote source dock');
    ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
      name: 'conversation.input.dock',
      id: 'quest-steer-queue',
      order: 5,
      inject: injectQuestView(ctx),
    }, QuestSteerDock)), 'quest: steer queued prompts');
    ctx.effect(() => installModeToggles(ctx), 'quest: mode toggles');
    ctx.effect(() => () => clearModeResources(), 'quest: mode resources');
  }


  return {
    inject: ['slots', 'locale', 'uiConversation', 'sessions', 'conversation'],
    apply,
  };
}
