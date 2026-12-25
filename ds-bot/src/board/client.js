// DSH supplies React and the tab registry. The plugin injects and removes its own styles. No build step.
window.__ModuleLoader__.load({
  id: 'dsh-rs-board',
  factory(require) {
    const { createElement: h, Fragment, useState, useRef, useEffect } = require('react')
    const styles = `
.rsb {
  --ink: var(--dsw-alias-label-primary, CanvasText);
  --muted: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary, GrayText));
  --line: var(--dsw-alias-border-l2, color-mix(in srgb, var(--ink) 10%, transparent));
  --wash: color-mix(in srgb, var(--ink) 4%, transparent);
  --blue: var(--dsw-alias-state-business-primary, var(--dsw-alias-link, light-dark(#4176e6,#91b4ff)));
  display:flex; flex-direction:column; width:100%; height:100%; min-height:0;
  overflow:hidden; font-size:13px; line-height:1.55;
  color:var(--ink); container-type:inline-size;
}
.rsb *, .rsb *::before {box-sizing:border-box}
.rsb button,.rsb select,.rsb input,.rsb-launch {
  color:inherit;font:inherit;border:0;border-radius:var(--dsw-radius-sm, 8px);background:transparent;min-width:0;
}
.rsb button,.rsb select,.rsb summary,.rsb-launch {cursor:pointer}
.rsb button,.rsb-launch {padding:5px 8px; display:flex; gap:6px; align-items:center;justify-content:center}
.rsb-launch {font-size:13px;color:var(--dsw-alias-label-secondary,GrayText);--wash:color-mix(in srgb,CanvasText 4%,transparent)}
.rsb button:disabled {cursor:default;opacity:.5}
.rsb button:hover:not(:disabled),.rsb select:hover,.rsb-launch:hover,.rsb summary:hover {background:var(--dsw-alias-interactive-bg-hover,var(--wash))}
.rsb :focus-visible,.rsb-launch:focus-visible {outline:2px solid var(--blue,var(--dsw-alias-state-business-primary,#4d76ef));outline-offset:-2px}
.rsb svg,.rsb-launch svg {flex:none}
.rsb .bar,.rsb .tools,.rsb footer,.rsb .tags {display:flex;align-items:center;gap:8px;min-width:0}
.rsb .grow {flex:1;min-width:0}
.rsb .cut {white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.rsb .bar {padding:2px 14px 0;gap:5px;border-bottom:.5px solid var(--line);min-height:41px;flex-shrink:0;overflow-x:auto;scrollbar-width:none}
.rsb .bar::-webkit-scrollbar {display:none}
.rsb .bar button,.rsb .bar select {white-space:nowrap;color:var(--muted);flex-shrink:0}
.rsb .bar .active {color:var(--blue);font-weight:500;position:relative}
.rsb .bar .active:after {content:"";position:absolute;height:2px;background:currentColor;bottom:-5px;left:6px;right:6px;border-radius:2px}
.rsb .bar select {width:63px;padding:4px 2px}
.rsb .bar select.active {width:90px}
.rsb .tools {padding:12px 18px;border-bottom:.5px solid var(--line);flex-shrink:0}
.rsb .tools select,.rsb .search {background:var(--wash);border-radius:8px;min-width:0;height:32px;padding:0 8px}
.rsb .tools select {max-width:52%;text-overflow:ellipsis}
.rsb .search {color:var(--muted);flex:1;display:flex;gap:6px;align-items:center}
.rsb input {width:100%;padding:0;color:var(--ink);outline:none}
.rsb .search:focus-within {box-shadow:inset 0 0 0 1px var(--blue)}
.rsb .scroll {min-height:0;overflow:auto;overscroll-behavior:contain;flex:1;scrollbar-width:thin}
.rsb .table {display:block;min-width:0}
.rsb .thead,.rsb .trow {display:grid;grid-template-columns:var(--cols);align-items:start;column-gap:0}
.rsb .thead {position:sticky;top:0;z-index:2;background:var(--dsw-alias-bg-base,Canvas);border-bottom:.5px solid var(--line);color:var(--muted);font-size:11px;font-weight:500;line-height:18px}
.rsb .th,.rsb .td {min-width:0;padding:7px 8px;text-align:start;vertical-align:top}
.rsb .th:first-child,.rsb .td:first-child {padding-left:14px}
.rsb .th:last-child,.rsb .td:last-child {padding-right:14px}
.rsb .td {line-height:1.45}
.rsb .trow {width:100%;border-bottom:.5px solid var(--line);border-radius:0;background:transparent;color:inherit;font:inherit;text-align:start;cursor:default;padding:0;gap:0;justify-content:stretch}
.rsb button.trow,.rsb .trow.clickable {cursor:pointer}
.rsb .trow:hover {background:var(--dsw-alias-interactive-bg-hover)}
.rsb .title-line {display:flex;align-items:center;gap:6px;min-width:0}
.rsb .title {color:var(--ink);font-size:13px;line-height:20px}
.rsb .sub {display:flex;flex-wrap:wrap;align-items:center;gap:3px 6px;margin-top:2px;font-size:11px;line-height:18px;color:var(--muted);min-width:0}
.rsb .sub .pill {padding:1px 5px;font-size:11px}
.rsb .reply {display:inline-flex;min-width:0;max-width:100%;color:var(--muted);font-size:11px;line-height:18px;border:0;padding:0;margin:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.rsb .author-cell {display:flex;align-items:center;gap:6px;min-width:0}
.rsb .author-cell .face {width:20px;height:20px;font-size:10px}
.rsb .col-time {white-space:nowrap;font-variant-numeric:tabular-nums}
.rsb .td.col-time {display:flex;flex-direction:column;align-items:flex-end;gap:1px}
.rsb .th.col-time {text-align:right}
.rsb .th.col-threads,.rsb .td.col-threads,.rsb .th.col-messages,.rsb .td.col-messages {text-align:right}
.rsb .col-channel {white-space:nowrap}
.rsb .col-more {text-align:center;padding-inline:4px}
.rsb .col-status {white-space:nowrap}
.rsb .col-owner,.rsb .col-channel {white-space:nowrap}
.rsb .owner-cell {display:flex;flex-direction:column;gap:2px;min-width:0}
.rsb .owner-cell .channel {max-width:100%}
.rsb .sorthead {display:inline-flex;align-items:center;justify-content:flex-start;gap:2px;min-height:18px;padding:0;background:transparent;color:inherit;font-size:inherit;font-weight:inherit;line-height:inherit;white-space:nowrap}
.rsb .sorthead.active {color:var(--ink)}
.rsb .sorthead:hover:not(:disabled) {background:var(--wash)}
.rsb .thead .col-more {text-align:center}
.rsb .link {color:var(--blue);font-size:11px;line-height:18px;min-height:18px;padding:0 2px;gap:4px;white-space:nowrap}
.rsb .link:hover {background:var(--wash)}
.rsb .tdetail {padding:10px 14px 12px;border-bottom:.5px solid var(--line);background:var(--wash);min-width:0}
.rsb .tdetail pre {margin:0}
.rsb .title.cut {display:block;flex:1}
.rsb .row-actions {display:flex;align-items:center;gap:4px;min-width:0;flex-wrap:wrap}
.rsb .row-actions .cut {flex:1;min-width:0}
.rsb .thread-author .channel {max-width:100%}
.rsb .table-threads {--cols:92px minmax(0,1fr) 160px 64px}
.rsb .table-tasks {--cols:92px minmax(0,1fr) 160px 64px}
.rsb .table-inbox {--cols:92px minmax(0,1fr) 160px 64px}
.rsb .table-channels {--cols:minmax(0,1fr) 72px 72px}
.rsb .table-actors {--cols:minmax(0,1fr) minmax(0,1fr) 64px 44px}
.rsb .table-members {--cols:minmax(0,1fr) 140px 84px 56px 44px}
.rsb .table-follows {--cols:60px minmax(0,1fr) 64px 44px}
.rsb .table-schedules {--cols:100px minmax(0,1fr) 112px 44px}
.rsb .table-events {--cols:108px 96px minmax(0,1fr) 64px 44px}
.rsb .table-watchers {--cols:minmax(0,1fr) minmax(0,1fr) 64px 44px}
.rsb .table-syncs {--cols:minmax(0,1fr) 44px}
.rsb .table-schemas {--cols:minmax(0,1fr) 48px 58px minmax(0,1fr) 44px}
.rsb .table-grants {--cols:48px minmax(0,1fr) minmax(0,1fr) 44px}
.rsb .table-me {--cols:minmax(0,1fr) minmax(0,1fr) 60px minmax(0,1fr) 44px}
.rsb .thread-table {--cols:150px minmax(0,1fr)}
.rsb .thread-row {display:grid;grid-template-columns:var(--cols);border-bottom:.5px solid var(--line)}
.rsb .thread-meta {display:flex;align-items:flex-start;gap:8px;min-width:0;padding:10px 8px 10px 14px;border-right:.5px solid var(--line)}
.rsb .thread-author {display:flex;flex-direction:column;gap:2px;min-width:0}
.rsb .thread-author .dim {font-size:11px;line-height:16px}
.rsb .thread-content {min-width:0;padding:10px 14px 12px 12px}
.rsb .thread-content .body {margin:0}
.rsb .thread-content .tags {margin-top:6px}
.rsb .thread-content details {margin-top:6px}
.rsb .thread-content .file {margin-top:6px}
.rsb footer,.rsb .dim,.rsb .tags {font-size:12px;color:var(--muted)}
.rsb .who {color:var(--ink);font-weight:550}
.rsb .face {flex:none;display:grid;place-items:center;border-radius:50%;width:23px;height:23px;font-size:11px;font-weight:650;background:color-mix(in srgb,currentColor 12%,transparent)}
.rsb .channel {color:var(--blue);max-width:43%}
.rsb .body {display:block;white-space:pre-wrap;word-break:break-word;font-size:var(--dsh-content-font-size,14px);line-height:1.65;margin:7px 0 0;user-select:text}
.rsb .tags {flex-wrap:wrap;gap:5px;margin-top:9px}
.rsb .pill {background:var(--wash);border-radius:5px;display:inline-flex;align-items:center;gap:4px;padding:2px 6px;font-size:12px;max-width:100%;overflow-wrap:anywhere}
.rsb .pill.tone {white-space:nowrap;overflow-wrap:normal}
.rsb .pill.muted {color:var(--muted)}
.rsb .tone {background:color-mix(in srgb,currentColor 10%,transparent);font-weight:500}
.rsb .tags:empty {display:none}
.rsb .dot {display:inline-block;width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}
.rsb .empty {display:flex;min-height:145px;flex-direction:column;justify-content:center;gap:10px;align-items:center;text-align:center;padding:24px;color:var(--muted);overflow-wrap:anywhere}
.rsb .warn {padding:10px 16px;color:var(--dsw-alias-state-error-primary,light-dark(#aa450d,#ffc390));background:var(--wash);overflow-wrap:anywhere}
.rsb .paging {display:flex;justify-content:center;padding:14px;gap:10px;align-items:center;color:var(--muted)}
.rsb .file {font-size:12px;margin:7px 0;background:var(--wash);color:var(--blue);max-width:100%}
.rsb details summary {list-style-position:inside;color:var(--muted);font-size:12px;margin-top:9px}
.rsb pre {line-height:1.6;margin:7px 0;padding:10px 12px;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;font-family:var(--ds-font-family-code,ui-monospace,monospace);background:var(--wash);border-radius:8px;user-select:text}
.rsb footer {padding:8px 16px;gap:7px;flex-shrink:0;border-top:.5px solid var(--line);font-size:11px}
.rsb footer button {padding:1px 3px;font-size:11px}
.rsb .chips {display:flex;flex-wrap:wrap;gap:6px;padding:10px 14px;border-bottom:.5px solid var(--line);flex-shrink:0;min-width:0}
.rsb .chip {background:var(--wash);border-radius:999px;padding:4px 9px;gap:5px;font-size:12px;line-height:18px;min-height:26px;max-width:190px;flex:0 1 auto}
.rsb .chip[aria-pressed=true] {background:var(--blue);color:var(--dsw-alias-bg-base,Canvas)}
.rsb .chip .face {width:18px;height:18px;font-size:9px;background:color-mix(in srgb,currentColor 14%,transparent)}
.rsb .chip-count {font-size:11px;opacity:.8;font-variant-numeric:tabular-nums}
.rsb .chip-role {font-size:11px;color:var(--muted);max-width:80px}
.rsb .chip[aria-pressed=true] .chip-role {color:inherit;opacity:.85}
.rsb .group-note {padding:8px 14px;font-size:11px;line-height:17px;color:var(--muted);border-bottom:.5px solid var(--line);flex-shrink:0;overflow-wrap:anywhere}
.rsb .group-list {display:flex;flex-direction:column;min-width:0}
.rsb .gthread {display:flex;align-items:flex-start;gap:10px;width:100%;text-align:left;padding:10px 14px;border-bottom:.5px solid var(--line);border-radius:0;justify-content:flex-start;background:transparent;cursor:pointer}
.rsb .gthread:hover {background:var(--dsw-alias-interactive-bg-hover)}
.rsb .gthread .face {margin-top:1px}
.rsb .gthread-main {flex:1;min-width:0;display:flex;flex-direction:column;gap:3px}
.rsb .gthread-head {display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.rsb .gthread-title {font-size:13px;line-height:20px;font-weight:550;color:var(--ink);overflow-wrap:anywhere}
.rsb .gthread-sum {font-size:12px;line-height:18px;color:var(--muted);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rsb .gthread-meta {display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;font-size:11px;line-height:17px;color:var(--muted);min-width:0}
.rsb .gmeta {display:inline-flex;align-items:center;gap:3px;min-width:0;max-width:100%;overflow-wrap:anywhere}
.rsb .pill.kind-session {color:var(--dsw-alias-state-business-primary,var(--blue))}
.rsb .pill.kind-task {color:var(--dsw-alias-state-warn-primary,var(--blue))}
.rsb .pill.kind-discussion {color:var(--muted)}
.rsb .thread-content .reply-pick {margin-top:6px;min-height:22px}
.rsb .composer {display:flex;flex-direction:column;gap:6px;padding:10px 14px;border-top:.5px solid var(--line);flex-shrink:0;background:var(--dsw-alias-bg-base,Canvas)}
.rsb .composer textarea {width:100%;min-height:54px;max-height:140px;resize:vertical;padding:8px 10px;border:0;border-radius:8px;background:var(--wash);color:var(--ink);font:inherit;line-height:1.5;outline:none}
.rsb .composer textarea:focus {box-shadow:inset 0 0 0 1px var(--blue)}
.rsb .composer-actions {display:flex;align-items:center;gap:8px;min-width:0}
.rsb .composer-send {background:var(--blue);color:var(--dsw-alias-bg-base,Canvas);padding:5px 12px;border-radius:8px;font-weight:550;flex:none}
.rsb .composer-send:hover:not(:disabled) {background:var(--blue);filter:brightness(1.05)}
.rsb .composer-reply {flex:1;min-width:0;font-size:11px;line-height:17px;color:var(--muted)}
.rsb .composer-error {font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary,light-dark(#aa450d,#ffc390));overflow-wrap:anywhere;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.rsb .composer-error .grow {flex:1;min-width:0}
@container (max-width:365px) {
 .rsb .bar {gap:0;padding-inline:6px}
 .rsb .bar button {padding-inline:5px}
 .rsb .tools {padding:12px}
 .rsb .bar select {width:54px}
 .rsb .bar select.active {width:76px}
 .rsb .bar .active:after {bottom:-4px}
 .rsb .table-threads,.rsb .table-inbox,.rsb .table-tasks {--cols:92px minmax(0,1fr) 58px}
 .rsb .table-threads .col-owner,.rsb .table-inbox .col-owner,.rsb .table-tasks .col-owner {display:none}
 .rsb .table-actors {--cols:minmax(0,1fr) 60px 44px}
 .rsb .table-actors .col-handle {display:none}
 .rsb .table-members {--cols:minmax(0,1fr) 56px 44px}
 .rsb .table-members .col-handle,.rsb .table-members .col-preset {display:none}
 .rsb .table-follows {--cols:52px minmax(0,1fr) 44px}
 .rsb .table-follows .col-time {display:none}
 .rsb .table-schedules {--cols:minmax(0,1fr) 56px 44px}
 .rsb .table-schedules .col-channel {display:none}
 .rsb .table-events {--cols:90px minmax(0,1fr) 56px 44px}
 .rsb .table-events .col-channel {display:none}
 .rsb .table-watchers {--cols:minmax(0,1fr) minmax(0,1fr) 44px}
 .rsb .table-watchers .col-hash {display:none}
 .rsb .table-schemas {--cols:minmax(0,1fr) 44px 44px}
 .rsb .table-schemas .col-source,.rsb .table-schemas .col-desc {display:none}
 .rsb .table-grants {--cols:48px minmax(0,1fr) 44px}
 .rsb .table-grants .col-can {display:none}
 .rsb .table-me {--cols:minmax(0,1fr) 60px 44px}
 .rsb .table-me .col-handle,.rsb .table-me .col-actor {display:none}
 .rsb .thread-table {--cols:104px minmax(0,1fr)}
 .rsb .thread-meta {gap:6px;padding:8px}
 .rsb .thread-content {padding:8px 10px}
 .rsb .chips,.rsb .group-note,.rsb .composer {padding-inline:10px}
 .rsb .gthread {padding:9px 10px;gap:8px}
 .rsb .bar .pill {display:none}
}`
    const views = {
      tasks: '任务',
      threads: '动态',
      inbox: '收件箱',
      channels: '群组',
      members: '成员',
      follows: '关注',
      schedules: '定时消息',
      events: '事件',
      watchers: '监听器',
      syncs: '同步源',
      schemas: '数据结构',
      grants: '权限',
      me: '我的身份',
    }
    const states = {
      all: '全部状态',
      open: '未结束',
      ready: '待认领',
      waiting: '等待依赖',
      claimed: '进行中',
      blocked: '已阻塞',
      completed: '已完成',
      failed: '失败',
      canceled: '已取消',
      archived: '已归档',
    }

    const effectiveSort = (view, sort) => {
      if (sort === 'status' || sort === 'status-desc') return sort
      if (sort === 'time' || sort === 'latest') return 'time'
      return view === 'tasks' ? 'status' : 'time'
    }
    const palette = [
      'var(--dsw-alias-state-business-primary, #416ed6)',
      'var(--dsw-alias-state-success-primary, #138973)',
      'var(--dsw-alias-state-warn-primary, #a36c27)',
      'var(--dsw-alias-state-done-primary, #9155be)',
      'var(--dsw-alias-state-error-primary, #c85862)',
      'var(--dsw-alias-state-idle-primary, #9198a3)',
    ]
    const tones = { ready: 0, completed: 1, waiting: 2, claimed: 3, blocked: 4, failed: 4, archived: 5 }
    const glyphs = {
      board: 'M4 4h16v16H4z M9 4v16 M14 9h3 M14 13h3',
      search: 'M17 17l4 4 M18 10.5A7.5 7.5 0 1 1 3 10.5a7.5 7.5 0 0 1 15 0',
      refresh: 'M20 5v6h-6 M4 19v-6h6 M20 11a8 8 0 0 0-14-4 M4 13a8 8 0 0 0 14 4',
      comment: 'M3 5q0-2 2-2h14q2 0 2 2v11q0 2-2 2h-9l-6 4v-4q-1 0-1-2z',
      clip: 'M21 11 12 20A6 6 0 0 1 4 11l9-9a4 4 0 0 1 6 6l-9 9a2 2 0 0 1-3-3l8-8',
      back: 'M20 12H4m7 7-7-7 7-7',
      groups: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M2.5 20a6.5 6.5 0 0 1 13 0 M16 5a3 3 0 0 1 0 6 M18 14a4 4 0 0 1 3.5 4',
    }
    function icon(name, size = 15) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinejoin: 'round',
          strokeLinecap: 'round',
          'aria-hidden': true,
        },
        h('path', { d: glyphs[name] }),
      )
    }
    const btn = (props, ...content) => h('button', { type: 'button', ...props }, ...content)
    const span = (className, ...children) => h('span', { className }, ...children)
    function select(label, value, pairs, onChange, className) {
      return h(
        'select',
        { 'aria-label': label, title: label, value, onChange: (e) => onChange(e.target.value), className },
        pairs.map(([id, text]) => h('option', { key: id, value: id }, text)),
      )
    }
    // Time labels are formatted once per timestamp per day. Large threads and
    // tables otherwise rebuild the same Intl strings on every parent render.
    const timeCache = new Map()
    let timeCacheDay = ''
    function time(iso) {
      if (!iso) return ''
      const day = new Date().toDateString()
      if (day !== timeCacheDay) {
        timeCache.clear()
        timeCacheDay = day
      }
      const cacheKey = day + '\u0000' + iso
      let entry = timeCache.get(cacheKey)
      if (!entry) {
        const d = new Date(iso)
        const today = d.toDateString() === day
        entry = {
          title: d.toLocaleString(),
          label: d.toLocaleString('zh-CN', {
            ...(today ? {} : { month: '2-digit', day: '2-digit' }),
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          }),
        }
        if (timeCache.size >= 500) timeCache.delete(timeCache.keys().next().value)
        timeCache.set(cacheKey, entry)
      }
      return h('time', { dateTime: iso, title: entry.title }, entry.label)
    }
    // The raw JSON body is only serialized after the reader opens the details.
    // Thread views can hold a hundred-plus messages; eagerly stringifying every
    // message on each composer keystroke or poll was the main panel stall.
    function JsonDetail({ value, title = '查看完整数据' }) {
      const [open, setOpen] = useState(false)
      return h(
        'details',
        { open },
        h(
          'summary',
          {
            onClick: (event) => {
              event?.preventDefault?.()
              setOpen((value) => !value)
            },
          },
          title,
        ),
        open ? h('pre', null, JSON.stringify(value, null, 2)) : null,
      )
    }
    function detail(value, title = '查看完整数据') {
      return h(JsonDetail, { value, title })
    }
    // Board views share one response cache across both right-panel tabs, so
    // switching tabs or returning to a group/thread shows the last data at once
    // while a background refresh runs. Entries stay bounded.
    const BOARD_CACHE_LIMIT = 60
    const boardCache = new Map()
    const prefetching = new Set()
    function cacheKey(query) {
      const source = query && typeof query === 'object' ? query : {}
      const sorted = {}
      for (const name of Object.keys(source).sort()) {
        if (source[name] !== undefined) sorted[name] = source[name]
      }
      return JSON.stringify(sorted)
    }
    function cacheSet(key, entry) {
      boardCache.delete(key)
      boardCache.set(key, entry)
      while (boardCache.size > BOARD_CACHE_LIMIT) {
        const oldest = boardCache.keys().next().value
        boardCache.delete(oldest)
      }
    }
    async function read(query, signal) {
      let response
      try {
        response = await fetch('api/rs-board.read?' + new URLSearchParams(query), {
          signal,
          cache: 'no-store',
        })
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw error
        throw new Error('连接异常：' + (error?.message || String(error)))
      }
      let data = null
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok) throw new Error((data && data.error) || '读取 Board 失败（HTTP ' + response.status + '）')
      if (!data || typeof data !== 'object') throw new Error('读取 Board 失败：响应格式异常')
      return data
    }

    function File({ file }) {
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      async function download() {
        setBusy(true)
        setError('')
        try {
          const data = await read({ view: 'attachment', id: file.id })
          const bytes = Uint8Array.from(atob(data.data), (c) => c.charCodeAt(0))
          const a = document.createElement('a')
          a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
          a.download = file.name || data.name
          a.click()
          setTimeout(() => URL.revokeObjectURL(a.href), 60000)
        } catch (e) {
          setError(e.message)
        } finally {
          setBusy(false)
        }
      }
      return h(
        Fragment,
        null,
        btn(
          { className: 'file', disabled: busy, onClick: download },
          icon('clip'),
          span('cut', busy ? '下载中…' : file.name),
          span('dim', file.size < 1024 ? file.size + ' B' : Math.ceil(file.size / 1024) + ' KB'),
        ),
        error && span('warn', error),
      )
    }
    const author = (m) => m.author?.name || m.by?.profile || m.author?.handle || m.by?.actor || 'Board'
    const user = (s) =>
      typeof s === 'string'
        ? s
            .split('+')
            .pop()
            .replace(/^local:user:/, '')
        : s?.profile || s?.actor
    const collapse = (value, max = 240) => {
      const text = String(value ?? "").replace(/\s+/g, " ").trim()
      return text.length > max ? text.slice(0, max - 1) + "…" : text
    }
    const titleOf = (m) => {
      const taskTitle = typeof m?.task?.title === "string" ? m.task.title.trim() : ""
      if (taskTitle) return taskTitle
      return typeof m?.title === "string" ? m.title.trim() : ""
    }
    const colorOf = (name) =>
      palette[Array.from(name).reduce((n, c) => n + c.codePointAt(0), 0) % palette.length]
    const face = (name, color) =>
      h("span", { className: "face", style: { color } }, Array.from(name)[0]?.toUpperCase())
    const arrayOf = (value) => (Array.isArray(value) ? value : [])

    function taskPill(task) {
      if (!task) return null
      return h(
        "span",
        { className: "pill tone", style: { color: palette[tones[task.state]] } },
        h("span", { className: "dot" }),
        states[task.state] || task.state,
      )
    }
    function reactionPill(key, actors) {
      return h(
        "span",
        { key, className: "pill", title: actors.join(", ") },
        { thumbs_up: "👍", heart: "❤️", eyes: "👀", rocket: "🚀" }[key] || key,
        " ",
        actors.length,
      )
    }
    const relayRoleNames = {
      request: "任务请求",
      reply: "完成回复",
      ask_back: "反问",
      answer: "答复",
      report: "群组报告",
    }
    function relayPill(labels) {
      const role = labels["relay.role"]
      if (!role) return null
      const from = labels["relay.from"]
      const to = labels["relay.to"]
      const workRef = labels["relay.workRef"]
      const text = [
        [from, to].filter(Boolean).join(" → ") || "Agent",
        relayRoleNames[role] || role,
        workRef ? "#" + workRef : "",
      ].filter(Boolean).join(" · ")
      return h("span", { className: "pill relay", key: "relay", title: text }, text)
    }
    function messagePills(m, row, { list = false, includeTask = true } = {}) {
      const result = []
      if (includeTask && m.task) result.push(taskPill(m.task))
      if (m.task?.for) result.push(span("pill", "@" + user(m.task.for)))
      const labels = m.labels || {}
      const relay = relayPill(labels)
      if (relay) result.push(relay)
      for (const [key, value] of Object.entries(labels)) {
        if (key === "board.task" || key.startsWith("relay.") || key.startsWith("room.")) continue
        result.push(h("span", { className: "pill", key }, key + "=" + String(value)))
      }
      for (const [key, actors] of Object.entries(m.reactions || {})) {
        result.push(reactionPill(key, actors))
      }
      if (list) {
        if ((m.attachments || []).length) {
          result.push(span("pill", icon("clip", 12), (m.attachments || []).length + " 个附件"))
        }
        if (row?.replies > 0) result.push(span("pill", icon("comment", 12), row.replies + " 条回复"))
        if (row?.unread > 0) result.push(span("pill", row.unread + " 条未读"))
      }
      return result
    }

    function MessageTableRow({ item, row, open }) {
      const m = item
      const name = author(m)
      const files = m.attachments || []
      const end = row?.last
      const heading = titleOf(m)
      const title = m.deleted
        ? "消息已删除"
        : collapse(heading) || collapse(m.text) || (files.length ? files[0].name : "结构化消息")
      const pills = messagePills(m, row, { list: true, includeTask: false })
      if (end && end.id !== m.id) {
        pills.push(
          h(
            "span",
            { className: "reply cut", key: "reply" },
            "↳ " + author(end) + " · " + collapse(end.text || "附件"),
          ),
        )
      }
      return btn(
        { className: "trow message-row", onClick: () => open((row.first && row.thread) || m.re || m.id) },
        h(
          "span",
          { className: "td col-status" },
          m.task
            ? taskPill(m.task)
            : span(
                "pill muted",
                m.labels?.kind === "dsh-session" ? "会话" : "消息",
              ),
        ),
        h(
          "span",
          { className: "td col-subject" },
          h(
            "span",
            { className: "title-line" },
            row?.unread > 0 &&
              h("span", { className: "dot", style: { color: "var(--blue)" }, title: "未读" }),
            h("span", { className: "title cut", title: heading || String(m.text || "") }, title),
          ),
          pills.length > 0 && h("span", { className: "sub" }, ...pills),
        ),
        h(
          "span",
          { className: "td col-owner" },
          h(
            "span",
            { className: "owner-cell" },
            h(
              "span",
              { className: "author-cell" },
              face(name, colorOf(name)),
              h("span", { className: "who cut" }, name),
            ),
            h("span", { className: "channel cut" }, "# " + m.channel),
          ),
        ),
        h(
          "span",
          { className: "td col-time" },
          h("span", { className: "dim" }, time(end?.createdAt || m.createdAt)),
          h("span", { className: "dim" }, "#" + m.id),
        ),
      )
    }

    function MessageTable({ view, rows, open, sort, onSort }) {
      const effective = effectiveSort(view, sort)
      const columns =
        view === "tasks"
          ? [
              ["状态", "status"],
              ["任务", "subject"],
              ["作者 / 频道", "owner"],
              ["时间", "time"],
            ]
          : view === "inbox"
            ? [
                ["状态", "status"],
                ["消息", "subject"],
                ["作者 / 频道", "owner"],
                ["时间", "time"],
              ]
            : [
                ["状态", "status"],
                ["主题", "subject"],
                ["作者 / 频道", "owner"],
                ["时间", "time"],
              ]
      const statusMark = effective === "status" ? " ↑" : effective === "status-desc" ? " ↓" : ""
      return h(
        "div",
        { className: "table table-" + view },
        h(
          "div",
          { className: "thead" },
          columns.map(([label, cls]) =>
            cls === "status"
              ? h(
                  "span",
                  { key: cls, className: "th col-status" },
                  h(
                    "button",
                    {
                      type: "button",
                      className: "sorthead" + (effective.startsWith("status") ? " active" : ""),
                      onClick: () => onSort(effective === "status" ? "status-desc" : "status"),
                      title: "按状态排序（再点切换正序/倒序）",
                      "aria-label": "按状态排序",
                    },
                    label + statusMark,
                  ),
                )
              : h("span", { key: cls, className: "th col-" + cls }, label),
          ),
        ),
        rows.map((row, i) =>
          h(MessageTableRow, {
            key: row.cursor || row.thread || row.message?.id || row.first?.id || i,
            item: row.first || row.message,
            row,
            open,
          }),
        ),
      )
    }

    function ThreadMessageRow({ message: m, rootId = "", replyTarget = "", onReply = null }) {
      const name = author(m)
      const files = m.attachments || []
      const pills = messagePills(m, null)
      const heading = titleOf(m)
      const selected = Boolean(onReply) && (replyTarget ? replyTarget === m.id : m.id === rootId)
      return h(
        "div",
        { className: "thread-row" },
        h(
          "span",
          { className: "td thread-meta" },
          face(name, colorOf(name)),
          h(
            "span",
            { className: "thread-author" },
            h("span", { className: "who cut" }, name),
            h("span", { className: "channel cut" }, "# " + m.channel),
            h("span", { className: "dim" }, time(m.createdAt)),
            h("span", { className: "dim" }, "#" + m.id),
          ),
        ),
        h(
          "span",
          { className: "td thread-content" },
          heading && !m.deleted && h("span", { className: "title cut" }, heading),
          h("span", { className: "body" }, m.deleted ? "消息已删除" : m.text || (files.length ? "" : "结构化消息")),
          pills.length > 0 && h("span", { className: "tags" }, ...pills),
          files.map((file) => h(File, { file, key: file.id })),
          m.task &&
            h(
              "div",
              { className: "dim" },
              [
                m.task.claim?.actor && "认领人 " + user(m.task.claim.actor),
                m.task.needs?.length && "依赖 " + m.task.needs.map((x) => "#" + x).join("、"),
                m.task.result && "结果 " + m.task.result,
                (m.task.blocked?.reason || m.task.reason) &&
                  "原因 " + (m.task.blocked?.reason || m.task.reason),
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          (m.blocks || []).map((b, i) => h("pre", { key: i }, JSON.stringify(b, null, 2))),
          (m.links || []).map((link, i) =>
            h("pre", { key: i }, typeof link === "string" ? link : JSON.stringify(link, null, 2)),
          ),
          onReply &&
            btn(
              {
                type: "button",
                className: "link reply-pick",
                "aria-pressed": selected,
                onClick: () => onReply(m.id === rootId ? "" : m.id),
              },
              selected ? "已选回复" : "回复",
            ),
          detail(m),
        ),
      )
    }

    function ThreadTable({ messages, replyTarget = "", onReply = null }) {
      const rootId = messages[0]?.id || ""
      return h(
        "div",
        { className: "table thread-table" },
        h(
          "div",
          { className: "thead" },
          h("span", { className: "th" }, "作者"),
          h("span", { className: "th" }, "消息"),
        ),
        messages.map((message) =>
          h(ThreadMessageRow, { key: message.id, message, rootId, replyTarget, onReply }),
        ),
      )
    }

    const threadKindNames = { task: "任务", session: "会话", discussion: "讨论" }
    function threadKindOf(m) {
      if (m?.task) return "task"
      if (m?.labels?.kind === "dsh-session") return "session"
      return "discussion"
    }
    function participantName(actor) {
      return (actor && (actor.name || actor.handle)) || ""
    }
    function ParticipantChips({ participants, active, total, onPick }) {
      return h(
        "div",
        { className: "chips", role: "group", "aria-label": "参与者" },
        btn(
          {
            type: "button",
            className: "chip",
            "aria-pressed": active === "",
            onClick: () => onPick(""),
          },
          "全部",
          span("chip-count", String(total)),
        ),
        participants.map((p) => {
          const name = p.name || p.handle || p.id
          return btn(
            {
              key: p.id,
              type: "button",
              className: "chip",
              "aria-pressed": active === p.id,
              title:
                name +
                " · " +
                (p.kind === "person" ? "用户" : "Agent") +
                (p.role ? " · " + p.role : "") +
                (p.handle ? " · @" + p.handle : ""),
              onClick: () => onPick(active === p.id ? "" : p.id),
            },
            face(name, colorOf(name)),
            span("chip-name cut", name),
            p.role ? span("chip-role cut", p.role) : null,
          )
        }),
      )
    }
    function GroupThreadRow({ thread: item, open }) {
      const m = item.message || {}
      const authorName = participantName(item.author) || author(m) || "未知"
      const kind =
        item.kind === "task" || item.kind === "session" || item.kind === "discussion"
          ? item.kind
          : threadKindOf(m)
      const owner = item.assignee || item.claimant
      const meta = [
        h("span", { className: "gmeta", key: "author" }, "作者 " + authorName),
      ]
      if (owner) {
        meta.push(
          h(
            "span",
            { className: "gmeta", key: "owner" },
            (item.assignee ? "负责人 " : "认领 ") + (participantName(owner) || owner.id),
          ),
        )
      }
      meta.push(
        h(
          "span",
          { className: "gmeta", key: "replies" },
          icon("comment", 12),
          String(item.replies ?? 0),
        ),
      )
      if (item.lastAt) meta.push(h("span", { className: "gmeta", key: "last" }, time(item.lastAt)))
      if (m.task) meta.push(h("span", { className: "gmeta", key: "state" }, taskPill(m.task)))
      if (arrayOf(item.needs).length) {
        meta.push(
          h(
            "span",
            { className: "gmeta", key: "needs" },
            "依赖 " + item.needs.map((id) => "#" + id).join("、"),
          ),
        )
      }
      const summary = item.summary && item.summary !== item.title ? item.summary : ""
      return h(
        "button",
        { type: "button", className: "gthread", onClick: () => open(String(item.id)) },
        face(authorName, colorOf(authorName)),
        h(
          "span",
          { className: "gthread-main" },
          h(
            "span",
            { className: "gthread-head" },
            span("pill kind-" + kind, threadKindNames[kind]),
            h("span", { className: "gthread-title" }, item.title || titleOf(m) || "#" + item.id),
          ),
          summary ? h("span", { className: "gthread-sum" }, summary) : null,
          h("span", { className: "gthread-meta" }, ...meta),
        ),
      )
    }
    function Composer({ mode, channel, threadId, replyTarget, draft, posting, error, onDraft, onSend, onReplyRoot }) {
      const placeholder =
        mode === "reply"
          ? replyTarget
            ? "回复 #" + replyTarget + "…"
            : "回复根消息 #" + threadId + "…"
          : "在 # " + channel + " 发起新对话…"
      return h(
        "div",
        { className: "composer" },
        error &&
          h(
            "div",
            { className: "composer-error", role: "alert" },
            span("grow", error),
            btn({ type: "button", className: "link", disabled: posting, onClick: onSend }, "重试"),
          ),
        h("textarea", {
          value: draft,
          rows: 2,
          placeholder,
          "aria-label": mode === "reply" ? "回复消息" : "新对话内容",
          disabled: posting,
          onChange: (e) => onDraft(e.target.value),
          onKeyDown: (e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault()
              onSend()
            }
          },
        }),
        h(
          "div",
          { className: "composer-actions" },
          span(
            "composer-reply cut",
            mode === "reply"
              ? replyTarget
                ? "回复 #" + replyTarget
                : "回复根消息 #" + threadId
              : "公开群组 · 人类身份发帖",
          ),
          mode === "reply" && replyTarget
            ? btn({ type: "button", className: "link", onClick: onReplyRoot }, "回复根消息")
            : null,
          btn(
            {
              type: "button",
              className: "composer-send",
              disabled: posting || !draft.trim(),
              onClick: onSend,
            },
            posting ? "发送中…" : "发送",
          ),
        ),
      )
    }

    function recordColumns(view, go, open) {
      const channelLink = (item) =>
        item.channel
          ? btn(
              {
                className: "link",
                onClick: (event) => {
                  event.stopPropagation()
                  go({ view: "threads", channel: item.channel })
                },
              },
              "查看频道",
            )
          : null
      const threadLink = (item) => {
        const id = item.message?.re || item.message?.id || item.thread || item.re
        return id
          ? btn(
              {
                className: "link",
                onClick: (event) => {
                  event.stopPropagation()
                  open(id)
                },
              },
              "查看讨论",
            )
          : null
      }
      switch (view) {
        case "channels":
          return [
            { cls: "path", label: "群组", render: (item) => h("span", { className: "channel cut" }, "# " + item.path) },
            { cls: "threads", label: "对话", render: (item) => String(item.threads ?? "") },
            { cls: "messages", label: "消息", render: (item) => String(item.messages ?? "") },
          ]
        case "members":
          return [
            {
              cls: "name",
              label: "成员",
              render: (item) => {
                const name = item.name || item.handle || "成员"
                return h(
                  "span",
                  { className: "author-cell" },
                  face(name, colorOf(name)),
                  h("span", { className: "cut" }, name),
                  item.role && item.role !== name
                    ? h("span", { className: "pill" }, item.role)
                    : null,
                )
              },
            },
            { cls: "handle", label: "句柄", render: (item) => (item.handle ? "@" + item.handle : "") },
            { cls: "preset", label: "预设", render: (item) => item.agentPreset || "默认" },
            { cls: "tasks", label: "任务", render: (item) => String(item.tasks ?? 0) },
          ]
        case "actors":
          return [
            {
              cls: "name",
              label: "成员",
              render: (item) => {
                const name = item.name || item.handle || "成员"
                return h(
                  "span",
                  { className: "author-cell" },
                  face(name, colorOf(name)),
                  h("span", { className: "cut" }, name),
                )
              },
            },
            { cls: "handle", label: "句柄", render: (item) => (item.handle ? "@" + item.handle : "") },
            { cls: "kind", label: "类型", render: (item) => (item.kind === "person" ? "用户" : "Agent") },
          ]
        case "follows":
          return [
            { cls: "type", label: "类型", render: (item) => (item.channel ? "频道" : "主题") },
            {
              cls: "target",
              label: "目标",
              render: (item) =>
                h(
                  "span",
                  { className: "row-actions" },
                  h("span", { className: "cut" }, item.channel ? "# " + item.channel : "#" + (item.thread || "")),
                  channelLink(item),
                  threadLink(item),
                ),
            },
            { cls: "time", label: "时间", render: (item) => time(item.at) },
          ]
        case "schedules":
          return [
            {
              cls: "channel",
              label: "频道",
              render: (item) => h("span", { className: "channel cut" }, "# " + item.channel),
            },
            {
              cls: "content",
              label: "内容",
              render: (item) =>
                h(
                  "span",
                  { className: "row-actions" },
                  h("span", { className: "cut" }, collapse(item.text)),
                  channelLink(item),
                  threadLink(item),
                ),
            },
            { cls: "next", label: "下次", render: (item) => time(item.next || item.first) },
          ]
        case "events":
          return [
            { cls: "type", label: "类型", render: (item) => collapse(item.type, 80) },
            {
              cls: "channel",
              label: "频道",
              render: (item) =>
                item.message?.channel || item.payload?.channel
                  ? "# " + (item.message?.channel || item.payload?.channel)
                  : "",
            },
            {
              cls: "content",
              label: "内容",
              render: (item) =>
                h(
                  "span",
                  { className: "row-actions" },
                  h(
                    "span",
                    { className: "cut" },
                    collapse(item.message?.text || item.payload?.text || item.description || ""),
                  ),
                  channelLink(item),
                  threadLink(item),
                ),
            },
            { cls: "time", label: "时间", render: (item) => time(item.createdAt) },
          ]
        case "watchers":
          return [
            { cls: "owner", label: "所有者", render: (item) => collapse(item.owner || "", 80) },
            {
              cls: "watch",
              label: "监听器",
              render: (item) => collapse(JSON.stringify(item.watch || item), 160),
            },
            { cls: "hash", label: "哈希", render: (item) => collapse(item.hash || "", 12) },
          ]
        case "syncs":
          return [
            {
              cls: "source",
              label: "同步源",
              render: (item) => collapse(item.key || item.platform || JSON.stringify(item)),
            },
          ]
        case "schemas":
          return [
            { cls: "name", label: "名称", render: (item) => collapse(item.name || item.id || "") },
            { cls: "version", label: "版本", render: (item) => String(item.version ?? "") },
            { cls: "source", label: "来源", render: (item) => (item.builtIn ? "内置" : "自定义") },
            { cls: "desc", label: "描述", render: (item) => collapse(item.description || "") },
          ]
        case "grants":
          return [
            { cls: "id", label: "ID", render: (item) => collapse(item.id || "") },
            {
              cls: "principals",
              label: "主体",
              render: (item) =>
                collapse(
                  arrayOf(item.principals)
                    .map((person) => person.handle || person.kind || JSON.stringify(person))
                    .join(" · "),
                  160,
                ),
            },
            { cls: "can", label: "权限", render: (item) => collapse(JSON.stringify(item.can || {}), 120) },
          ]
        case "me":
          return [
            { cls: "name", label: "名称", render: (item) => collapse(item.name || "") },
            { cls: "handle", label: "句柄", render: (item) => (item.handle ? "@" + item.handle : "") },
            { cls: "kind", label: "类型", render: (item) => (item.kind === "person" ? "用户" : "Agent") },
            { cls: "actor", label: "主体", render: (item) => collapse(item.actor || item.principal || "") },
          ]
        default:
          return [
            {
              cls: "source",
              label: views[view] || "数据",
              render: (item) => collapse(item.name || item.thread || item.id || JSON.stringify(item)),
            },
          ]
      }
    }

    function RecordTable({ view, rows, go, open }) {
      const [expanded, setExpanded] = useState("")
      const columns = recordColumns(view, go, open)
      const withDetail = view !== "channels"
      return h(
        "div",
        { className: "table table-" + view },
        h(
          "div",
          { className: "thead" },
          columns.map((column) => h("span", { key: column.cls, className: "th col-" + column.cls }, column.label)),
          withDetail && h("span", { className: "th col-more" }, "详情"),
        ),
        rows.map((item, index) => {
          const key = String(item.cursor || item.thread || item.id || item.path || item.handle || index)
          const isExpanded = expanded === key
          const clickable = view === "channels"
          return h(
            Fragment,
            { key },
            h(
              "div",
              {
                className: "trow" + (clickable ? " clickable" : ""),
                ...(clickable
                  ? {
                      role: "button",
                      tabIndex: 0,
                      onClick: () => go({ view: "channel", channel: item.path }),
                      onKeyDown: (event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault()
                          go({ view: "channel", channel: item.path })
                        }
                      },
                    }
                  : {}),
              },
              columns.map((column) =>
                h("span", { key: column.cls, className: "td col-" + column.cls }, column.render(item)),
              ),
              withDetail &&
                h(
                  "span",
                  { className: "td col-more" },
                  btn(
                    {
                      className: "link",
                      onClick: (event) => {
                        event.stopPropagation()
                        setExpanded(isExpanded ? "" : key)
                      },
                    },
                    isExpanded ? "收起" : "详情",
                  ),
                ),
            ),
            isExpanded && h("div", { className: "tdetail" }, h("pre", null, JSON.stringify(item, null, 2))),
          )
        }),
      )
    }

    function rowsOf(data, q) {
      if (!data) return []
      if (q.view === 'me') return [data]
      const rows = data[q.view] || data.items || []
      if (q.view === 'syncs') return data.sources || []
      return q.view === 'events' && q.kind !== 'history' ? [...rows].reverse() : rows
    }
    function nextPage(data, q) {
      if (!data) return
      if (q.view === 'tasks') return data.tasks?.length === 50 ? data.cursor : null
      if (q.view === 'events' && q.kind === 'history')
        return data.cursor !== (q.cursor || '0') ? data.cursor : null
      return data.older || data.next
    }

    function BoardView({ useTabInfo, groupsOnly = false }) {
      const { tab } = useTabInfo()
      const [query, setQuery] = useState(() => (groupsOnly ? { view: 'channels' } : { view: 'tasks' }))
      const [pages, setPages] = useState([])
      const [thread, setThread] = useState('')
      const [search, setSearch] = useState('')
      const [channels, setChannels] = useState([])
      const [status, setStatus] = useState(null)
      const [response, setResponse] = useState({})
      const [refresh, setRefresh] = useState(0)
      const [busy, setBusy] = useState(false)
      const [auto, setAuto] = useState(true)
      const [failure, setFailure] = useState('')
      const [person, setPerson] = useState('')
      const [draft, setDraft] = useState('')
      const [replyTo, setReplyTo] = useState('')
      const [posting, setPosting] = useState(false)
      const [postError, setPostError] = useState('')
      const scroll = useRef(null)
      const restore = useRef(0)
      const { view, channel } = query
      const key = cacheKey(thread ? { view: 'thread', id: thread } : query)
      const keyRef = useRef(key)
      keyRef.current = key
      const shownJsonRef = useRef('')
      const prefetchRef = useRef(null)
      if (!prefetchRef.current) {
        prefetchRef.current = {
          controller: null,
          seen: new Set(),
          queue: [],
          queued: new Set(),
          running: false,
          generation: 0,
        }
      }
      const cached = boardCache.get(key) || (response.key === key ? response : null)
      const data = cached ? cached.data : null
      const dataTime = cached ? cached.time : null
      shownJsonRef.current = cached ? cached.json || '' : ''
      const rows = thread || view === 'channel' ? [] : rowsOf(data, query)
      const activeSort = effectiveSort(view, query.sort)
      const next = !thread && view !== 'channel' && nextPage(data, query)
      const groupThreads = view === 'channel' && data ? arrayOf(data.threads) : []
      const participants = arrayOf(data?.participants)
      const activePerson = person && participants.some((p) => p.id === person) ? person : ''
      const visibleGroupThreads = activePerson
        ? groupThreads.filter(
            (item) =>
              arrayOf(item.participants).includes(activePerson) ||
              item.author?.id === activePerson ||
              item.owner?.id === activePerson ||
              item.assignee?.id === activePerson ||
              item.claimant?.id === activePerson,
          )
        : groupThreads

      function stopPrefetch() {
        const state = prefetchRef.current
        state.generation += 1
        state.queue.length = 0
        state.queued.clear()
        if (state.controller) {
          state.controller.abort()
          state.controller = null
        }
      }
      function startPrefetch() {
        const state = prefetchRef.current
        if (state.running || !state.queue.length) return
        state.running = true
        const generation = state.generation
        const controller = new AbortController()
        state.controller = controller
        const signal = AbortSignal.any([controller.signal, tab.signal])
        void (async () => {
          try {
            while (state.queue.length && state.generation === generation && !signal.aborted && !document.hidden) {
              const job = state.queue.shift()
              if (boardCache.has(job.key) || prefetching.has(job.key)) {
                state.queued.delete(job.key)
                continue
              }
              prefetching.add(job.key)
              try {
                const result = await read(job.query, signal)
                if (state.generation === generation && !signal.aborted && !boardCache.has(job.key)) {
                  cacheSet(job.key, { data: result, time: new Date(), json: JSON.stringify(result) })
                }
                if (state.generation === generation && !signal.aborted) state.seen.add(job.key)
              } catch {
                // Prefetch is best-effort: the real view load retries on click.
                if (state.generation === generation && !signal.aborted) state.seen.add(job.key)
              } finally {
                prefetching.delete(job.key)
                state.queued.delete(job.key)
              }
            }
          } finally {
            if (state.controller === controller) state.controller = null
            state.running = false
            if (
              state.queue.length &&
              state.generation === generation &&
              !signal.aborted &&
              !document.hidden
            ) {
              startPrefetch()
            }
          }
        })()
      }
      function prefetchChannels(list) {
        if (!Array.isArray(list) || !list.length) return
        const state = prefetchRef.current
        const limit = 20
        for (const item of list) {
          if (state.seen.size + state.queued.size >= limit) break
          const path = item && typeof item.path === 'string' ? item.path : ''
          if (!path) continue
          const jobQuery = { view: 'channel', channel: path }
          const jobKey = cacheKey(jobQuery)
          if (boardCache.has(jobKey) || state.seen.has(jobKey) || state.queued.has(jobKey) || prefetching.has(jobKey)) {
            continue
          }
          state.queued.add(jobKey)
          state.queue.push({ key: jobKey, query: jobQuery })
        }
        startPrefetch()
      }

      function go(q) {
        setPages([])
        setSearch(q.text || '')
        setThread('')
        setPerson('')
        setDraft('')
        setReplyTo('')
        setPostError('')
        setQuery(q)
        restore.current = 0
      }
      function closeThread() {
        setThread('')
        setDraft('')
        setReplyTo('')
        setPostError('')
      }
      function open(id) {
        restore.current = scroll.current.scrollTop
        setThread(String(id))
        setDraft('')
        setReplyTo('')
        setPostError('')
        scroll.current.scrollTop = 0
      }
      async function sendMessage() {
        if (posting || !draft.trim()) return
        const payload = thread ? { text: draft, replyTo: replyTo || thread } : { channel, text: draft }
        setPosting(true)
        setPostError('')
        try {
          let responsePost
          try {
            responsePost = await fetch('api/rs-board.post', {
              method: 'POST',
              credentials: 'same-origin',
              cache: 'no-store',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            })
          } catch (networkError) {
            throw new Error('发送失败：' + (networkError?.message || String(networkError)))
          }
          let body = null
          try {
            body = await responsePost.json()
          } catch {
            body = null
          }
          if (!responsePost.ok || !body?.ok) {
            throw new Error(body?.error || '发送失败（HTTP ' + responsePost.status + '）')
          }
          setDraft('')
          setReplyTo('')
          if (!thread) setPerson('')
          setRefresh((n) => n + 1)
        } catch (error) {
          setPostError(error?.message || String(error))
        } finally {
          setPosting(false)
        }
      }
      function page(cursor) {
        if (cursor) {
          setPages([...pages, query])
          setQuery({ ...query, cursor })
        } else {
          setQuery(pages.at(-1))
          setPages(pages.slice(0, -1))
        }
        restore.current = 0
        scroll.current.scrollTop = 0
      }
      function changeSort(value) {
        setPages([])
        setQuery({ ...query, sort: value, cursor: '' })
        restore.current = 0
        if (scroll.current) scroll.current.scrollTop = 0
      }
      useEffect(() => {
        if (!thread && data && scroll.current) {
          scroll.current.scrollTop = restore.current
          restore.current = 0
        }
      }, [thread, !!data, key])
      useEffect(() => {
        const text = search.trim()
        if (view !== 'threads' || text === (query.text || '')) return
        const timer = setTimeout(() => {
          setPages([])
          setQuery({ ...query, text, cursor: '' })
        }, 260)
        return () => clearTimeout(timer)
      }, [search, query])
      useEffect(() => {
        if (!tab.visible) return
        const controller = new AbortController()
        const signal = AbortSignal.any([controller.signal, tab.signal])
        let timer,
          loading = false,
          round = 0
        const current = JSON.parse(key)
        async function load() {
          clearTimeout(timer)
          if (signal.aborted || loading || document.hidden) return
          loading = true
          if (!round && !boardCache.has(key)) setBusy(true)
          try {
            const result = await read(current, signal)
            if (signal.aborted) return
            const json = JSON.stringify(result)
            const previous = boardCache.get(key)
            if (!previous || previous.json !== json) {
              const entry = { data: result, time: new Date(), json }
              cacheSet(key, entry)
              if (keyRef.current === key && shownJsonRef.current !== json) {
                setResponse({ key, data: result, time: entry.time, json })
              }
            } else {
              // Refresh recency without a state update: identical poll results must
              // not re-render a large list. A shared cache refreshed by another
              // Board tab still updates this view.
              if (keyRef.current === key && shownJsonRef.current !== json) {
                setResponse({ key, data: result, time: previous.time, json })
              }
              boardCache.delete(key)
              boardCache.set(key, previous)
            }
            setFailure('')
            if (current.view === 'channels') prefetchChannels(result.channels)
            if (round++ % 6 === 0) {
              const info = await read({ view: 'status' }, signal)
              if (!signal.aborted) {
                setStatus((prev) => (prev && JSON.stringify(prev) === JSON.stringify(info) ? prev : info))
              }
              if (['threads', 'tasks', 'events', 'schedules'].includes(current.view)) {
                const names = []
                let cursor = ''
                do {
                  const page = await read({ view: 'channels', cursor }, signal)
                  names.push(...page.channels.map((c) => c.path))
                  cursor = page.next
                } while (cursor && !signal.aborted)
                if (!signal.aborted) {
                  setChannels((prev) =>
                    prev.length === names.length && prev.every((value, index) => value === names[index]) ? prev : names,
                  )
                }
              }
            }
          } catch (e) {
            if (!signal.aborted) setFailure((e && e.message) || String(e))
          } finally {
            loading = false
            if (!signal.aborted) {
              setBusy(false)
              if (auto) timer = setTimeout(load, 5000)
            }
          }
        }
        setFailure('')
        load()
        document.addEventListener('visibilitychange', load)
        return () => {
          controller.abort()
          clearTimeout(timer)
          document.removeEventListener('visibilitychange', load)
        }
      }, [key, refresh, auto, tab.visible, tab.signal])
      useEffect(() => {
        if (!tab.visible) stopPrefetch()
      }, [tab.visible])
      useEffect(() => () => stopPrefetch(), [])

      const primary = ['tasks', 'threads', 'inbox', 'members', 'schedules']
      const extraViews = Object.entries(views).filter(([key]) => key !== 'channels' && !primary.includes(key))
      const viewLabel = (value) => (value === 'channel' ? '群组' : views[value] || '数据')
      const refreshButton = btn(
        { onClick: () => setRefresh((n) => n + 1), disabled: busy, title: '刷新', 'aria-label': '刷新' },
        icon('refresh', 16),
      )
      const filter = (label, field, opts) =>
        select(label, query[field] || opts[0][0], opts, (value) =>
          go({ ...query, cursor: '', [field]: value }),
        )
      const sortOptions =
        view === 'tasks'
          ? [
              ['status', '状态优先'],
              ['status-desc', '状态倒序'],
              ['time', '最新任务'],
            ]
          : [
              ['time', '最新活动'],
              ['status', '状态优先'],
              ['status-desc', '状态倒序'],
            ]
      const hasChannel = ['threads', 'tasks', 'events', 'schedules'].includes(view)
      const isExtra = !primary.includes(view)
      return h(
        'section',
        { className: 'rsb', 'aria-label': groupsOnly ? '群组' : 'Board' },
        thread
          ? h(
              'div',
              { className: 'bar' },
              btn({ onClick: closeThread, title: '返回' + viewLabel(view) }, icon('back'), '返回'),
              h('strong', null, '讨论 #' + thread),
              data?.message &&
                span('pill kind-' + threadKindOf(data.message), threadKindNames[threadKindOf(data.message)]),
              span('grow'),
              span('dim', data && data.replies.length + ' 条回复'),
              refreshButton,
            )
          : view === 'channel'
            ? h(
                'div',
                { className: 'bar' },
                btn({ onClick: () => go({ view: 'channels' }), title: '返回群组' }, icon('back'), '返回群组'),
                h('strong', { className: 'cut' }, '群组 # ' + (channel || '')),
                span('grow'),
                data
                  ? span('dim', groupThreads.length + ' 个对话 · ' + (data.totals?.messages ?? 0) + ' 条消息')
                  : null,
                refreshButton,
              )
            : groupsOnly
              ? h(
                  'div',
                  { className: 'bar' },
                  h('strong', { className: 'cut' }, '群组'),
                  span('grow'),
                  refreshButton,
                )
              : h(
                'div',
                { className: 'bar' },
                primary.map((v) =>
                  btn(
                    {
                      key: v,
                      className: view === v ? 'active' : '',
                      'aria-pressed': view === v,
                      onClick: () =>
                      go({
                        view: v,
                        channel: v === 'inbox' || v === 'actors' || v === 'channels' ? '' : channel || '',
                      }),
                    },
                    views[v],
                  ),
                ),
                select(
                  '更多视图',
                  isExtra ? view : '',
                  [['', '更多'], ...extraViews],
                  (v) => v && go({ view: v }),
                  isExtra ? 'active' : '',
                ),
                span('grow'),
                refreshButton,
              ),
        !thread &&
          (hasChannel || view === 'inbox') &&
          h(
            'div',
            { className: 'tools' },
            hasChannel &&
              filter('频道', 'channel', [['', '全部频道'], ...channels.map((c) => [c, '# ' + c])]),
            view === 'threads' &&
              h(
                'label',
                { className: 'search' },
                icon('search'),
                h('input', {
                  type: 'search',
                  placeholder: '搜索消息',
                  value: search,
                  'aria-label': '搜索消息',
                  onChange: (e) => setSearch(e.target.value),
                }),
              ),
            view === 'tasks' && filter('任务状态', 'state', Object.entries(states)),
            view === 'events' &&
              filter('事件范围', 'kind', [
                ['latest', '最新事件'],
                ['history', '历史事件'],
              ]),
            view === 'inbox' &&
              filter('收件状态', 'kind', [
                ['all', '全部'],
                ['unread', '未读'],
                ['read', '已读'],
                ['snoozed', '已稍后提醒'],
              ]),
            (view === 'threads' || view === 'tasks' || view === 'inbox') &&
              filter('排序', 'sort', sortOptions),
          ),
        !thread &&
          view === 'channel' &&
          data &&
          h(
            Fragment,
            null,
            h(ParticipantChips, {
              participants,
              active: activePerson,
              total: groupThreads.length,
              onPick: setPerson,
            }),
            h(
              'div',
              { className: 'group-note' },
              '会话 = 该会话 Bot 与用户/其他 Bot 的对话（会话根作者为会话 Bot，子代理不镜像） · 任务 = 成员工作项 · 讨论 = 群内普通消息与群聊',
            ),
          ),
        h(
          'div',
          { className: 'scroll', ref: scroll },
          failure &&
            h(
              'div',
              { className: 'warn', role: 'alert' },
              failure,
              btn({ onClick: () => setRefresh((n) => n + 1) }, '重试'),
            ),
          !data &&
            !failure &&
            h(
              'div',
              { className: 'empty' },
              status ? '读取中…' : '正在读取 Board…',
            ),
          data &&
            thread &&
            h(
              Fragment,
              null,
              h(ThreadTable, {
                messages: [data.message, ...(data.replies || [])],
                replyTarget: replyTo,
                onReply: setReplyTo,
              }),
              data.schedules?.length > 0 &&
                h(RecordTable, { view: 'schedules', rows: data.schedules, go, open }),
            ),
          data &&
            !thread &&
            view === 'channel' &&
            h(
              Fragment,
              null,
              visibleGroupThreads.length > 0
                ? h(
                    'div',
                    { className: 'group-list' },
                    visibleGroupThreads.map((item) =>
                      h(GroupThreadRow, { key: item.id || item.thread, thread: item, open }),
                    ),
                  )
                : h(
                    'div',
                    { className: 'empty' },
                    icon('board', 26),
                    activePerson ? '这位参与者还没有对话' : '这个群组还没有对话',
                    span(
                      'dim',
                      activePerson ? '切换参与者或选择「全部」查看其他对话。' : '在下方输入消息，发起第一个讨论。',
                    ),
                  ),
            ),
          data &&
            !thread &&
            view !== 'channel' &&
            h(
              Fragment,
              null,
              rows.length > 0 &&
                (view === 'threads' || view === 'tasks' || view === 'inbox'
                  ? h(MessageTable, { view, rows, open, sort: activeSort, onSort: changeSort })
                  : h(RecordTable, { view, rows, go, open })),
              !rows.length &&
                h(
                  'div',
                  { className: 'empty' },
                  icon('board', 26),
                  query.text
                    ? '没有匹配的消息'
                    : view === 'threads'
                      ? channel
                        ? '这个频道还没有消息'
                        : '这个板上还没有消息'
                      : view === 'channels'
                        ? '还没有群组'
                        : view === 'syncs'
                          ? '单机 DSH 原生 Board 没有外部同步源；旧 Board 的 syncs 数据未迁移'
                          : '暂无' + views[view],
                  (channel || query.text || query.state || query.kind) &&
                    btn({ onClick: () => go({ view }) }, '清除筛选'),
                ),
              (next || pages.length > 0) &&
                h(
                  'div',
                  { className: 'paging' },
                  btn({ disabled: !pages.length, onClick: () => page() }, '上一页'),
                  '第 ' + (pages.length + 1) + ' 页',
                  btn({ disabled: !next, onClick: () => page(next) }, '下一页'),
                ),
            ),
        ),
        (thread || (!thread && view === 'channel')) &&
          h(Composer, {
            mode: thread ? 'reply' : 'group',
            channel,
            threadId: thread,
            replyTarget: replyTo,
            draft,
            posting,
            error: postError,
            onDraft: (value) => {
              setDraft(value)
              if (postError) setPostError('')
            },
            onSend: () => {
              void sendMessage()
            },
            onReplyRoot: () => setReplyTo(''),
          }),
        h(
          'footer',
          null,
          h('span', {
            className: 'dot',
            style: {
              color: failure
                ? 'var(--dsw-alias-state-error-primary, #cf7856)'
                : data
                  ? 'var(--dsw-alias-state-success-primary, #17a472)'
                  : 'var(--dsw-alias-state-idle-primary, #9198a3)',
            },
          }),
          h(
            'span',
            { className: 'cut', title: status?.native ? 'DSH 原生 Board' : undefined },
            failure ? '连接异常' : status ? 'DSH Board' : 'Board',
          ),
          span('grow'),
          data && time(dataTime),
          btn(
            { onClick: () => setAuto(!auto), 'aria-pressed': auto, title: '每 5 秒自动刷新' },
            auto ? '自动刷新' : '已暂停',
          ),
        ),
      )
    }

    function BoardPanel({ useTabInfo }) {
      return h(BoardView, { useTabInfo })
    }
    function GroupsPanel({ useTabInfo }) {
      return h(BoardView, { useTabInfo, groupsOnly: true })
    }
    function Logo() {
      return h(
        'span',
        { style: { color: 'var(--dsw-alias-state-business-primary, #4678ee)', display: 'inline-flex' } },
        icon('board', 20),
      )
    }
    function GroupsLogo() {
      return h(
        'span',
        { style: { color: 'var(--dsw-alias-state-business-primary, #4678ee)', display: 'inline-flex' } },
        icon('groups', 20),
      )
    }
    return {
      inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = 'dsh-rs-board'
          tag.dataset.pluginCss = 'dsh-rs-board/board.css'
          tag.textContent = styles
          document.head.appendChild(tag)
          return () => tag.remove()
        })
        ctx.effect(() =>
          ctx.sidebarRightTabs.register({
            id: 'dsh-rs-board',
            kind: 'rs-board',
            title: () => 'Board',
            guide: [
              {
                id: 'board',
                order: 15,
                title: () => 'Board',
                description: () => 'DSH 会话、任务与消息',
                icon: Logo,
              },
            ],
          }),
        )
        ctx.effect(() =>
          ctx.sidebarRightTabs.register({
            id: 'dsh-rs-board-groups',
            kind: 'rs-board-groups',
            title: () => '群组',
            guide: [
              {
                id: 'board-groups',
                order: 16,
                title: () => '群组',
                description: () => 'Board 群组、参与者与对话',
                icon: GroupsLogo,
              },
            ],
          }),
        )
        ctx.effect(() =>
          ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register(
              {
                name: 'sidebar.right.pane.tab',
                key: 'dsh-rs-board',
              },
              BoardPanel,
            ),
          ),
        )
        ctx.effect(() =>
          ctx.slots.inject('sidebar.right.pane.tab', () =>
            ctx.slots.register(
              {
                name: 'sidebar.right.pane.tab',
                key: 'dsh-rs-board-groups',
              },
              GroupsPanel,
            ),
          ),
        )
        ctx.effect(() =>
          ctx.slots.inject('conversation.session.header.utilities', () =>
            ctx.slots.register(
              {
                name: 'conversation.session.header.utilities',
                id: 'rs-board',
                order: 60,
              },
              () =>
                btn(
                  {
                    className: 'rsb-launch',
                    title: '打开 Board',
                    'aria-label': '打开 Board',
                    onClick: () => ctx.sidebarRight.openTab('rs-board'),
                  },
                  icon('board', 16),
                  'Board',
                ),
            ),
          ),
        )
      },
    }
  },
})
