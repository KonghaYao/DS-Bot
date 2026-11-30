/**
 * Browser half of the Lightflow bundle: a graph-first right-sidebar "Workflows"
 * panel showing the topology of the local Lightflow daemon and the per-node
 * status of a selected run.
 *
 * The panel polls same-origin host routes (`GET /lightflow/summary`,
 * `GET /lightflow/graph`) so the browser never talks to the daemon's
 * `127.0.0.1:<port>` origin directly and no CORS preflight is involved.
 *
 * Hand-written bundle: no JSX build step, React comes from the browser module
 * table, and every style is an inline object. Every registration lives inside
 * `apply` (through `ctx.effect`) so unloading the plugin removes it.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-lightflow',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'lightflowPanel';
    const KIND = 'lightflow-workflows';
    const TAB_ID = '@local/dsh-lightflow';
    const SUMMARY_PATH = '/lightflow/summary';
    const GRAPH_PATH = '/lightflow/graph';
    const POLL_MS = 5_000;
    const AUTO_OPEN_DELAY_MS = 120;

    // Graph geometry: a vertical top-to-bottom rank layout for the narrow panel.
    const NODE_W = 150;
    const NODE_H = 54;
    const RANK_GAP = 54;
    const SIBLING_GAP = 16;
    const CANVAS_PAD = 16;
    const MIN_ZOOM = 0.7;
    const MAX_ZOOM = 2;
    const ZOOM_STEP = 0.1;

    const en = {
      'tabTitle': 'Workflows',
      'guideDescription': 'Topology and live node status of the local Lightflow daemon.',
      'headerButton': 'Workflows',
      'refresh': 'Refresh',
      'daemon.online': 'Lightflow daemon is running',
      'daemon.offline': 'Lightflow daemon is not running',
      'chip.workflows': 'Workflows',
      'chip.runs': 'Runs',
      'chip.running': 'Running',
      'chip.waiting': 'Waiting',
      'view.graph': 'Graph',
      'view.runs': 'Runs',
      'viewport.label': 'Panel view',
      'section.workflows': 'Workflows',
      'section.runs': 'Runs',
      'workflow.version': 'v{version}',
      'workflow.nodes': '{count} nodes',
      'workflow.runCounts': '{succeeded} ok · {failed} failed · {running} running · {cancelled} cancelled',
      'workflow.noRuns': 'No runs',
      'run.version': 'v{version}',
      'run.waiting': '{count} waiting',
      'run.select': 'Select this run in the graph',
      'status.running': 'running',
      'status.succeeded': 'succeeded',
      'status.failed': 'failed',
      'status.cancelled': 'cancelled',
      'status.pending': 'pending',
      'status.skipped': 'skipped',
      'status.unknown': 'unknown',
      'offline.title': 'Lightflow daemon is not running',
      'offline.hint': 'The first Lightflow tool call starts it. This panel picks it up within 5 seconds.',
      'empty.workflows': 'No workflows yet. Define one with lightflow_workflow_define.',
      'empty.runs': 'No runs yet. Start one with lightflow_run_start.',
      'error.line': 'Could not read Lightflow status: {message}',
      'error.unreachable': 'Could not reach the DSH host route for Lightflow.',
      'loading': 'Loading…',
      'updatedAt': 'Updated {time}',
      'graph.workflowLabel': 'Workflow',
      'graph.runLabel': 'Run',
      'graph.noWorkflowOption': 'No workflows',
      'graph.noRunOption': 'No runs',
      'graph.runOption': '{status} · {time} · {id}',
      'graph.noRunsNotice': 'No runs yet — showing the workflow definition.',
      'graph.canvasLabel': 'Workflow graph',
      'graph.unavailable': 'Graph unavailable.',
      'graph.error': 'Could not load the workflow graph: {message}',
      'graph.zoomIn': 'Zoom in',
      'graph.zoomOut': 'Zoom out',
      'graph.fit': 'Fit width',
      'graph.nodeAria': '{title} · {status}',
      'graph.nodeNoStatus': 'no run',
      'node.type.agent': 'AGENT',
      'node.type.noop': 'NOOP',
      'node.type.join': 'JOIN',
      'node.type.delay': 'DELAY',
      'node.type.unknown': 'NODE',
      'inspector.type': 'Type',
      'inspector.status': 'Status',
      'inspector.needs': 'Needs',
      'inspector.decision': 'Decision',
      'inspector.summary': 'Summary',
      'inspector.content': 'Submitted text',
      'inspector.copy': 'Copy',
      'inspector.copied': 'Copied',
      'inspector.txt': 'TXT',
      'inspector.none': '—',
      'inspector.waitingHint': 'Waiting for an agent',
    };

    const zh = {
      'tabTitle': '工作流',
      'guideDescription': '本地 Lightflow 守护进程的拓扑与实时节点状态。',
      'headerButton': '工作流',
      'refresh': '刷新',
      'daemon.online': 'Lightflow 守护进程运行中',
      'daemon.offline': 'Lightflow 守护进程未运行',
      'chip.workflows': '工作流',
      'chip.runs': '运行',
      'chip.running': '运行中',
      'chip.waiting': '等待',
      'view.graph': '图',
      'view.runs': '运行',
      'viewport.label': '面板视图',
      'section.workflows': '工作流',
      'section.runs': '运行',
      'workflow.version': 'v{version}',
      'workflow.nodes': '{count} 个节点',
      'workflow.runCounts': '成功 {succeeded} · 失败 {failed} · 运行中 {running} · 已取消 {cancelled}',
      'workflow.noRuns': '暂无运行',
      'run.version': 'v{version}',
      'run.waiting': '{count} 个等待',
      'run.select': '在图中选择该运行',
      'status.running': '运行中',
      'status.succeeded': '成功',
      'status.failed': '失败',
      'status.cancelled': '已取消',
      'status.pending': '等待中',
      'status.skipped': '已跳过',
      'status.unknown': '未知',
      'offline.title': 'Lightflow 守护进程未运行',
      'offline.hint': '第一次调用 Lightflow 工具会自动启动它，本面板会在 5 秒内显示出来。',
      'empty.workflows': '还没有工作流。用 lightflow_workflow_define 定义一个。',
      'empty.runs': '还没有运行。用 lightflow_run_start 启动一个。',
      'error.line': '无法读取 Lightflow 状态：{message}',
      'error.unreachable': '无法访问 Lightflow 的 DSH 主机路由。',
      'loading': '加载中…',
      'updatedAt': '更新于 {time}',
      'graph.workflowLabel': '工作流',
      'graph.runLabel': '运行',
      'graph.noWorkflowOption': '无工作流',
      'graph.noRunOption': '无运行',
      'graph.runOption': '{status} · {time} · {id}',
      'graph.noRunsNotice': '暂无运行，当前显示工作流定义。',
      'graph.canvasLabel': '工作流图',
      'graph.unavailable': '图数据不可用。',
      'graph.error': '无法载入工作流图：{message}',
      'graph.zoomIn': '放大',
      'graph.zoomOut': '缩小',
      'graph.fit': '适应宽度',
      'graph.nodeAria': '{title} · {status}',
      'graph.nodeNoStatus': '无运行',
      'node.type.agent': 'AGENT',
      'node.type.noop': 'NOOP',
      'node.type.join': 'JOIN',
      'node.type.delay': 'DELAY',
      'node.type.unknown': 'NODE',
      'inspector.type': '类型',
      'inspector.status': '状态',
      'inspector.needs': '依赖',
      'inspector.decision': '结论',
      'inspector.summary': '摘要',
      'inspector.content': '提交的文本',
      'inspector.copy': '复制',
      'inspector.copied': '已复制',
      'inspector.txt': '文本',
      'inspector.none': '—',
      'inspector.waitingHint': '正在等待 Agent 执行',
    };

    /** Distinct status colours; a null status is neutral. */
    const STATUS_TONES = {
      running: '#0a84ff',
      succeeded: '#2fa36b',
      failed: '#d14b4b',
      waiting: '#f5a623',
      pending: '#8a8f98',
      skipped: '#8a8f98',
      cancelled: '#8a8f98',
      unknown: '#8a8f98',
    };
    const NEUTRAL_TONE = '#8a8f98';

    /** Inline styles; muted rgba fills and currentColor keep the panel readable in both themes. */
    const S = {
      root: {
        display: 'flex', flexDirection: 'column', gap: 8,
        height: '100%', minHeight: 0, boxSizing: 'border-box',
        padding: '12px 12px 12px', color: 'currentColor',
        fontSize: 12, lineHeight: 1.5,
      },
      header: { display: 'flex', alignItems: 'center', gap: 8, flex: '0 0 auto' },
      headerLeft: { display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: 1 },
      title: { fontSize: 13, fontWeight: 650, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      headerRight: { display: 'flex', alignItems: 'center', gap: 5, flex: '0 0 auto' },
      refresh: {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 24, height: 24, padding: 0, border: '1px solid rgba(127,127,127,0.18)',
        borderRadius: 7, background: 'transparent', color: 'inherit', cursor: 'pointer',
      },
      toolbar: { display: 'flex', flexDirection: 'column', gap: 6, flex: '0 0 auto' },
      toolbarRow: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 },
      spacer: { flex: 1 },
      segGroup: {
        display: 'inline-flex', flex: '0 0 auto', borderRadius: 7, overflow: 'hidden',
        border: '1px solid rgba(127,127,127,0.22)',
      },
      segButton: {
        padding: '2px 8px', fontSize: 10.5, lineHeight: '16px', border: 'none',
        background: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer',
      },
      segActive: { background: 'rgba(127,127,127,0.18)', fontWeight: 650 },
      select: {
        flex: '1 1 96px', minWidth: 0, height: 26, boxSizing: 'border-box', padding: '0 6px',
        borderRadius: 7, border: '1px solid rgba(127,127,127,0.22)',
        background: 'rgba(127,127,127,0.06)', color: 'inherit', font: 'inherit', fontSize: 11,
      },
      chips: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, flex: '0 0 auto' },
      chip: {
        display: 'flex', flexDirection: 'column', gap: 1, alignItems: 'center',
        padding: '4px 4px', borderRadius: 8, minWidth: 0,
        border: '1px solid rgba(127,127,127,0.18)', background: 'rgba(127,127,127,0.06)',
      },
      chipValue: { fontSize: 12.5, fontWeight: 650, lineHeight: 1.2 },
      chipLabel: {
        fontSize: 9.5, opacity: 0.62, maxWidth: '100%',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      },
      errorLine: {
        padding: '5px 8px', borderRadius: 7, fontSize: 10.5, color: 'inherit',
        background: 'rgba(209,75,75,0.10)', border: '1px solid rgba(209,75,75,0.22)',
        wordBreak: 'break-word', flex: '0 0 auto',
      },
      bodyArea: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6 },
      runsScroll: {
        flex: '1 1 auto', minHeight: 0, overflowY: 'auto',
        display: 'flex', flexDirection: 'column', gap: 6, paddingRight: 2,
      },
      canvasViewport: {
        flex: '1 1 auto', minHeight: 160, overflow: 'auto', position: 'relative',
        borderRadius: 10, border: '1px solid rgba(127,127,127,0.18)', background: 'rgba(127,127,127,0.03)',
      },
      canvasNotice: { padding: '22px 12px', fontSize: 11.5, opacity: 0.65, textAlign: 'center', lineHeight: 1.6 },
      graphNotice: {
        position: 'sticky', top: 0, zIndex: 2, padding: '4px 8px', fontSize: 10.5, opacity: 0.75,
        background: 'rgba(127,127,127,0.10)', borderBottom: '1px solid rgba(127,127,127,0.18)',
      },
      zoomBar: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4, flex: '0 0 auto' },
      zoomButton: {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: 22, height: 22, padding: 0, border: '1px solid rgba(127,127,127,0.22)',
        borderRadius: 6, background: 'transparent', color: 'inherit', cursor: 'pointer',
        font: 'inherit', fontSize: 12, lineHeight: '18px',
      },
      zoomLabel: {
        minWidth: 48, height: 22, padding: '0 4px', border: '1px solid rgba(127,127,127,0.18)',
        borderRadius: 6, background: 'rgba(127,127,127,0.06)', color: 'inherit',
        cursor: 'pointer', font: 'inherit', fontSize: 10.5,
      },
      section: { display: 'flex', flexDirection: 'column', gap: 6 },
      sectionHeading: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
        fontSize: 10, fontWeight: 650, letterSpacing: 0.3, textTransform: 'uppercase', opacity: 0.55,
      },
      sectionCount: { fontSize: 10, fontWeight: 600, opacity: 0.9 },
      card: {
        display: 'flex', flexDirection: 'column', gap: 5, padding: '8px 9px',
        borderRadius: 10, border: '1px solid rgba(127,127,127,0.18)', background: 'rgba(127,127,127,0.05)',
        color: 'inherit', textDecoration: 'none',
      },
      cardTop: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
      cardName: {
        flex: 1, minWidth: 0, fontSize: 12, fontWeight: 600,
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      },
      cardMeta: {
        display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
        fontSize: 10.5, opacity: 0.68,
      },
      metaDot: { opacity: 0.5 },
      pill: {
        display: 'inline-flex', alignItems: 'center', gap: 4, flex: '0 0 auto',
        padding: '1px 7px', borderRadius: 999, fontSize: 10, fontWeight: 650,
        lineHeight: '16px', whiteSpace: 'nowrap',
      },
      pillDot: { width: 5, height: 5, borderRadius: '50%', flex: '0 0 auto' },
      waitingBadge: {
        display: 'inline-flex', alignItems: 'center', padding: '0 6px',
        borderRadius: 999, fontSize: 10, fontWeight: 600, color: 'inherit',
        border: '1px solid rgba(245,166,35,0.45)', background: 'rgba(245,166,35,0.16)',
      },
      progressTrack: {
        height: 4, borderRadius: 999, overflow: 'hidden', background: 'rgba(127,127,127,0.18)',
      },
      notice: { padding: '8px 2px', fontSize: 11.5, opacity: 0.65, lineHeight: 1.6 },
      offline: {
        display: 'flex', flexDirection: 'column', gap: 6, padding: 12,
        borderRadius: 10, border: '1px dashed rgba(127,127,127,0.28)', background: 'rgba(127,127,127,0.04)',
      },
      offlineTitle: { fontSize: 12, fontWeight: 650 },
      offlineHint: { fontSize: 11, opacity: 0.68, lineHeight: 1.6 },
      footer: { paddingTop: 1, fontSize: 10, opacity: 0.5, textAlign: 'center', flex: '0 0 auto' },
      nodeCard: {
        position: 'absolute', display: 'flex', flexDirection: 'column', gap: 1,
        boxSizing: 'border-box', padding: '5px 8px 5px 9px', textAlign: 'left',
        border: '1px solid rgba(127,127,127,0.22)', borderRadius: 8,
        background: 'rgba(127,127,127,0.06)', color: 'inherit', font: 'inherit',
        cursor: 'pointer', overflow: 'hidden',
      },
      nodeCardSelected: {
        borderColor: 'rgba(10,132,255,0.65)', boxShadow: '0 0 0 2px rgba(10,132,255,0.18)',
      },
      typeBadge: {
        fontSize: 8, fontWeight: 700, letterSpacing: 0.4, padding: '0 4px', lineHeight: '13px',
        borderRadius: 4, background: 'rgba(127,127,127,0.16)', opacity: 0.8, flex: '0 0 auto',
      },
      nodeDot: { width: 6, height: 6, borderRadius: '50%', flex: '0 0 auto', marginLeft: 'auto' },
      nodeTitle: {
        fontSize: 11, fontWeight: 600, lineHeight: 1.25, display: '-webkit-box',
        WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-word',
      },
      nodeId: { fontSize: 9, opacity: 0.55, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      inspector: {
        margin: 8, padding: '8px 9px', borderRadius: 10,
        border: '1px solid rgba(127,127,127,0.22)', background: 'rgba(127,127,127,0.06)',
        display: 'flex', flexDirection: 'column', gap: 4,
      },
      inspectorHead: {
        display: 'flex', flexDirection: 'column', gap: 1, paddingBottom: 4,
        borderBottom: '1px solid rgba(127,127,127,0.18)',
      },
      inspectorTitle: { fontSize: 12, fontWeight: 650 },
      inspectorId: { fontSize: 9.5, opacity: 0.55, wordBreak: 'break-all' },
      inspectorRow: { display: 'flex', gap: 8, fontSize: 10.5, lineHeight: 1.5 },
      inspectorLabel: { opacity: 0.55, flex: '0 0 60px', width: 60 },
      inspectorValue: { flex: 1, minWidth: 0, wordBreak: 'break-word' },
      inspectorSummary: {
        fontSize: 10.5, opacity: 0.8, lineHeight: 1.5, paddingTop: 4,
        borderTop: '1px solid rgba(127,127,127,0.14)', wordBreak: 'break-word',
      },
      waitingHint: {
        marginTop: 2, padding: '3px 6px', borderRadius: 6, fontSize: 10.5,
        border: '1px solid rgba(245,166,35,0.4)', background: 'rgba(245,166,35,0.14)',
      },
      txtChip: {
        fontSize: 7.5, fontWeight: 700, letterSpacing: 0.3, lineHeight: '11px',
        padding: '0 3px', borderRadius: 3, flex: '0 0 auto', opacity: 0.7,
        border: '1px solid rgba(127,127,127,0.25)', color: 'inherit',
      },
      contentBlock: {
        display: 'flex', flexDirection: 'column', gap: 3, marginTop: 2, paddingTop: 4,
        borderTop: '1px solid rgba(127,127,127,0.14)',
      },
      contentHead: { display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'space-between' },
      contentLabel: { fontSize: 9.5, opacity: 0.55 },
      copyButton: {
        fontSize: 9.5, padding: '1px 6px', borderRadius: 5, cursor: 'pointer',
        border: '1px solid rgba(127,127,127,0.22)', background: 'transparent',
        color: 'inherit', font: 'inherit', lineHeight: '14px',
      },
      contentBody: {
        margin: 0, padding: '6px 7px', maxHeight: 180, overflow: 'auto',
        whiteSpace: 'pre-wrap', wordBreak: 'break-word',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: 10, lineHeight: 1.5, border: '1px solid rgba(127,127,127,0.18)',
        borderRadius: 6, background: 'rgba(127,127,127,0.06)',
      },
    };

    /** A nodes graph glyph, shared by the guide entry and the header button. */
    function Glyph({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false', style: { display: 'block' },
      },
        h('rect', { key: 'a', x: 3.5, y: 3.5, width: 6, height: 6, rx: 1.5 }),
        h('rect', { key: 'b', x: 14.5, y: 14.5, width: 6, height: 6, rx: 1.5 }),
        h('path', { key: 'c', d: 'M9.5 6.5h4.5a3 3 0 0 1 3 3v5' }),
      );
    }

    function RefreshGlyph() {
      return h('svg', {
        width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true', focusable: 'false', style: { display: 'block' },
      },
        h('path', { d: 'M20 5v5h-5' }),
        h('path', { d: 'M4 19v-5h5' }),
        h('path', { d: 'M19.4 9a8 8 0 0 0-13.6-3.5L4 7.3' }),
        h('path', { d: 'M4.6 15a8 8 0 0 0 13.6 3.5l1.8-1.8' }),
      );
    }

    function clamp(value, minimum, maximum) {
      return Math.min(maximum, Math.max(minimum, value));
    }

    function stringList(value) {
      return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item !== '') : [];
    }

    function num(value) {
      const number = Number(value);
      return Number.isFinite(number) && number > 0 ? number : 0;
    }

    /** `HH:MM` for today, `MM-DD HH:MM` otherwise; numeric, so no untranslated words. */
    function shortTime(value) {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return '';
      const pad = (part) => String(part).padStart(2, '0');
      const hours = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
      const now = new Date();
      const sameDay = date.getFullYear() === now.getFullYear()
        && date.getMonth() === now.getMonth()
        && date.getDate() === now.getDate();
      return sameDay ? hours : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hours}`;
    }

    function toneOf(status) {
      return (typeof status === 'string' && STATUS_TONES[status]) || NEUTRAL_TONE;
    }

    function statusKey(status) {
      return typeof status === 'string' && Object.prototype.hasOwnProperty.call(STATUS_TONES, status)
        ? status
        : 'unknown';
    }

    function nodeTypeKey(type) {
      return typeof type === 'string' && ['agent', 'noop', 'join', 'delay'].includes(type) ? type : 'unknown';
    }

    function tint(hex, alpha) {
      const text = hex.replace('#', '');
      const red = Number.parseInt(text.slice(0, 2), 16);
      const green = Number.parseInt(text.slice(2, 4), 16);
      const blue = Number.parseInt(text.slice(4, 6), 16);
      return `rgba(${red},${green},${blue},${alpha})`;
    }

    /**
     * Longest-path rank layout for a Lightflow DAG.
     *
     * Rank = longest path from a root; siblings in a rank sit side by side,
     * centered in the canvas; each rank is one row below the previous one.
     *
     * @param {Array<{ id: string, needs?: string[] }>} nodes
     * @returns {{ nodes: object[], edges: object[], width: number, height: number, rankCount: number }}
     */
    function layoutGraph(nodes) {
      const list = Array.isArray(nodes) ? nodes.filter((node) => node && typeof node.id === 'string' && node.id !== '') : [];
      const byId = new Map();
      for (const node of list) if (!byId.has(node.id)) byId.set(node.id, node);

      const memo = new Map();
      const visiting = new Set();
      const rankOf = (id) => {
        const cached = memo.get(id);
        if (cached !== undefined) return cached;
        if (visiting.has(id)) return 0;
        visiting.add(id);
        let rank = 0;
        for (const need of stringList(byId.get(id)?.needs)) {
          if (!byId.has(need)) continue;
          rank = Math.max(rank, rankOf(need) + 1);
        }
        visiting.delete(id);
        memo.set(id, rank);
        return rank;
      };

      const ranks = [];
      for (const node of byId.values()) {
        const rank = rankOf(node.id);
        while (ranks.length <= rank) ranks.push([]);
        ranks[rank].push(node);
      }

      const rankWidths = ranks.map((group) => group.length * NODE_W + Math.max(0, group.length - 1) * SIBLING_GAP);
      const width = Math.max(NODE_W, ...rankWidths) + CANVAS_PAD * 2;
      const height = ranks.length * NODE_H + Math.max(0, ranks.length - 1) * RANK_GAP + CANVAS_PAD * 2;

      const placed = [];
      const positions = new Map();
      for (let rank = 0; rank < ranks.length; rank += 1) {
        const group = ranks[rank];
        const startX = CANVAS_PAD + (width - CANVAS_PAD * 2 - rankWidths[rank]) / 2;
        for (let index = 0; index < group.length; index += 1) {
          const node = group[index];
          const entry = {
            ...node,
            rank,
            index,
            x: startX + index * (NODE_W + SIBLING_GAP),
            y: CANVAS_PAD + rank * (NODE_H + RANK_GAP),
            width: NODE_W,
            height: NODE_H,
          };
          placed.push(entry);
          positions.set(node.id, entry);
        }
      }

      const edges = [];
      for (const node of placed) {
        for (const need of stringList(node.needs)) {
          const parent = positions.get(need);
          if (parent === undefined) continue;
          const x1 = parent.x + NODE_W / 2;
          const y1 = parent.y + NODE_H;
          const x2 = node.x + NODE_W / 2;
          const y2 = node.y;
          const middle = (y1 + y2) / 2;
          edges.push({
            from: parent.id,
            to: node.id,
            x1,
            y1,
            x2,
            y2,
            d: `M ${x1} ${y1} C ${x1} ${middle}, ${x2} ${middle}, ${x2} ${y2}`,
          });
        }
      }

      return { nodes: placed, edges, width, height, rankCount: ranks.length, rankWidths };
    }

    /** Merge the workflow definition with the selected run's node statuses. */
    function buildGraphModel(graph) {
      const definition = Array.isArray(graph?.definition?.nodes) ? graph.definition.nodes : [];
      const runNodes = Array.isArray(graph?.run?.nodes) ? graph.run.nodes : [];
      const runtimeById = new Map();
      for (const node of runNodes) {
        if (node && typeof node.node_id === 'string') runtimeById.set(node.node_id, node);
      }
      const base = definition.length > 0
        ? definition.map((node) => ({
          id: typeof node?.id === 'string' ? node.id : '',
          type: typeof node?.type === 'string' ? node.type : '',
          title: typeof node?.title === 'string' ? node.title : '',
          needs: stringList(node?.needs),
        }))
        : runNodes.map((node) => ({
          id: typeof node?.node_id === 'string' ? node.node_id : '',
          type: typeof node?.type === 'string' ? node.type : '',
          title: typeof node?.title === 'string' ? node.title : '',
          needs: stringList(node?.needs),
        }));
      const nodes = base
        .filter((node) => node.id !== '')
        .map((node) => {
          const runtime = runtimeById.get(node.id);
          return {
            ...node,
            title: node.title !== '' ? node.title : (typeof runtime?.title === 'string' ? runtime.title : node.id),
            status: typeof runtime?.status === 'string' ? runtime.status : null,
            decision: runtime?.decision ?? null,
            summary: runtime?.summary ?? null,
            content: typeof runtime?.content === 'string' ? runtime.content : null,
          };
        });
      return { nodes, layout: layoutGraph(nodes), run: graph?.run ?? null };
    }

    /** Fit the canvas width into the viewport without upscaling or going unreadable. */
    function fitScale(viewportWidth, contentWidth) {
      if (!(viewportWidth > 0) || !(contentWidth > 0)) return 1;
      return clamp((viewportWidth - 2) / contentWidth, MIN_ZOOM, 1);
    }

    function effectiveScale(zoom, fit) {
      if (zoom !== null && typeof zoom === 'object' && zoom.mode === 'fit') return clamp(fit, MIN_ZOOM, 1);
      const value = Number(zoom?.value);
      return Number.isFinite(value) ? clamp(value, MIN_ZOOM, MAX_ZOOM) : 1;
    }

    /** Pure zoom transition shared by the panel and its tests. */
    function zoomAction(current, action, fit) {
      if (action === 'fit') return { mode: 'fit', value: 1 };
      const base = effectiveScale(current, fit);
      const next = clamp(base + (action === 'in' ? ZOOM_STEP : -ZOOM_STEP), MIN_ZOOM, MAX_ZOOM);
      return { mode: 'manual', value: Math.round(next * 100) / 100 };
    }

    function StatusPill({ t, status }) {
      const key = statusKey(status);
      const tone = toneOf(key);
      return h('span', {
        style: { ...S.pill, background: tint(tone, 0.14), border: `1px solid ${tint(tone, 0.28)}` },
      },
        h('span', { style: { ...S.pillDot, background: tone } }),
        h('span', null, t(`status.${key}`)),
      );
    }

    function ViewToggle({ t, view, onChange }) {
      const button = (key, label) => h('button', {
        type: 'button',
        role: 'tab',
        'aria-selected': view === key,
        onClick: () => onChange(key),
        style: { ...S.segButton, ...(view === key ? S.segActive : null) },
      }, label);
      return h('div', { style: S.segGroup, role: 'tablist', 'aria-label': t('viewport.label') },
        button('graph', t('view.graph')),
        button('runs', t('view.runs')),
      );
    }

    function GraphToolbar({
      t, view, onView, workflows, workflowValue, onWorkflow,
      runs, runValue, onRun, runStatus,
    }) {
      const workflowOptions = workflowValue !== '' && !workflows.includes(workflowValue)
        ? [workflowValue, ...workflows]
        : workflows;
      const runOptions = Array.isArray(runs) ? runs : [];
      return h('div', { style: S.toolbar },
        h('div', { style: S.toolbarRow },
          h(ViewToggle, { t, view, onChange: onView }),
          runStatus ? h(StatusPill, { t, status: runStatus }) : null,
          h('span', { style: S.spacer }),
        ),
        h('div', { style: S.toolbarRow },
          h('select', {
            value: workflowValue,
            'aria-label': t('graph.workflowLabel'),
            title: t('graph.workflowLabel'),
            disabled: workflowOptions.length === 0,
            onChange: (event) => onWorkflow(event.target.value),
            style: S.select,
          },
            workflowOptions.length === 0 && h('option', { value: '' }, t('graph.noWorkflowOption')),
            workflowOptions.map((name) => h('option', { key: name, value: name }, name)),
          ),
          view === 'graph' && h('select', {
            value: runValue,
            'aria-label': t('graph.runLabel'),
            title: t('graph.runLabel'),
            disabled: runOptions.length === 0,
            onChange: (event) => onRun(event.target.value),
            style: S.select,
          },
            runOptions.length === 0 && h('option', { value: '' }, t('graph.noRunOption')),
            runOptions.map((run) => h('option', { key: run.id, value: run.id }, t('graph.runOption', {
              status: t(`status.${statusKey(run.status)}`),
              time: shortTime(run.created_at),
              id: String(run.id).slice(0, 8),
            }))),
          ),
        ),
      );
    }

    function ZoomBar({ t, scale, onIn, onOut, onFit }) {
      return h('div', { style: S.zoomBar },
        h('button', {
          type: 'button', style: S.zoomButton, onClick: onOut,
          title: t('graph.zoomOut'), 'aria-label': t('graph.zoomOut'),
        }, '−'),
        h('button', {
          type: 'button', style: S.zoomLabel, onClick: onFit,
          title: t('graph.fit'), 'aria-label': t('graph.fit'),
        }, `${Math.round(scale * 100)}%`),
        h('button', {
          type: 'button', style: S.zoomButton, onClick: onIn,
          title: t('graph.zoomIn'), 'aria-label': t('graph.zoomIn'),
        }, '+'),
      );
    }

    function NodeCard({ t, node, selected, onSelect }) {
      const hasStatus = typeof node.status === 'string' && node.status !== '';
      const hasContent = typeof node.content === 'string' && node.content.trim() !== '';
      const tone = toneOf(node.status);
      const statusLabel = hasStatus ? t(`status.${statusKey(node.status)}`) : t('graph.nodeNoStatus');
      return h('button', {
        type: 'button',
        'data-node-id': node.id,
        title: `${node.title} · ${node.id}`,
        'aria-label': t('graph.nodeAria', { title: node.title, status: statusLabel }),
        onClick: () => onSelect(selected ? null : node.id),
        style: {
          ...S.nodeCard,
          ...(selected ? S.nodeCardSelected : null),
          left: node.x, top: node.y, width: node.width, height: node.height,
        },
      },
        h('span', {
          style: {
            position: 'absolute', left: 0, top: 0, bottom: 0, width: 3,
            background: tone, opacity: hasStatus ? 1 : 0.45, borderRadius: '8px 0 0 8px',
          },
        }),
        h('span', { style: { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0 } },
          h('span', { style: S.typeBadge }, t(`node.type.${nodeTypeKey(node.type)}`)),
          hasContent && h('span', { style: S.txtChip, title: t('inspector.content') }, t('inspector.txt')),
          h('span', {
            style: { ...S.nodeDot, background: tone, opacity: hasStatus ? 1 : 0.5 },
            className: hasStatus && node.status === 'running' ? 'lf-node-pulse' : undefined,
          }),
        ),
        h('span', { style: S.nodeTitle }, node.title),
        h('span', { style: S.nodeId, title: node.id }, node.id),
      );
    }

    function NodeInspector({ t, node, copied, onCopy }) {
      const status = typeof node.status === 'string' && node.status !== '' ? node.status : null;
      const rows = [
        [t('inspector.type'), t(`node.type.${nodeTypeKey(node.type)}`)],
        [t('inspector.status'), status === null ? t('graph.nodeNoStatus') : t(`status.${statusKey(status)}`)],
        [t('inspector.needs'), node.needs.length > 0 ? node.needs.join(', ') : t('inspector.none')],
      ];
      if (node.decision !== null && node.decision !== undefined) {
        rows.push([t('inspector.decision'), String(node.decision)]);
      }
      const summary = node.summary === null || node.summary === undefined ? '' : String(node.summary);
      const content = typeof node.content === 'string' ? node.content : '';
      const hasContent = content.trim() !== '';
      const copyLabel = copied === true ? t('inspector.copied') : t('inspector.copy');
      return h('div', { style: S.inspector, 'data-inspector': '' },
        h('div', { style: S.inspectorHead },
          h('span', { style: S.inspectorTitle }, node.title),
          h('span', { style: S.inspectorId }, node.id),
        ),
        rows.map(([label, value], index) => h('div', { key: `row-${index}`, style: S.inspectorRow },
          h('span', { style: S.inspectorLabel }, label),
          h('span', { style: S.inspectorValue }, value),
        )),
        summary !== '' && h('div', { style: S.inspectorSummary },
          h('div', { style: { opacity: 0.55, fontSize: 9.5, marginBottom: 2 } }, t('inspector.summary')),
          summary,
        ),
        hasContent && h('div', { style: S.contentBlock, 'data-node-content': '' },
          h('div', { style: S.contentHead },
            h('span', { style: S.contentLabel }, t('inspector.content')),
            h('button', {
              type: 'button',
              style: S.copyButton,
              title: copyLabel,
              'aria-label': copyLabel,
              onClick: () => { if (typeof onCopy === 'function') onCopy(node); },
            }, copyLabel),
          ),
          h('pre', { style: S.contentBody }, content),
        ),
        status === 'waiting' && h('div', { style: S.waitingHint }, t('inspector.waitingHint')),
      );
    }

    /**
     * The graph canvas: an SVG edge layer behind absolutely positioned node
     * cards, scaled by a transform so the scroll box keeps the real size.
     */
    function GraphCanvas({ t, model, scale, selectedNodeId, onSelect, copied, onCopy }) {
      if (model === null) return null;
      const { nodes, layout } = model;
      const selected = selectedNodeId === null ? null : nodes.find((node) => node.id === selectedNodeId);
      return h(React.Fragment, null,
        h('div', {
          style: {
            width: Math.ceil(layout.width * scale), height: Math.ceil(layout.height * scale),
            position: 'relative', flex: '0 0 auto',
          },
        },
          h('div', {
            style: {
              width: layout.width, height: layout.height, position: 'relative',
              transform: `scale(${scale})`, transformOrigin: 'top left',
            },
          },
            h('style', null, '@keyframes lf-node-pulse{0%,100%{opacity:1}50%{opacity:.35}}.lf-node-pulse{animation:lf-node-pulse 1.4s ease-in-out infinite}'),
            h('svg', {
              width: layout.width, height: layout.height,
              viewBox: `0 0 ${layout.width} ${layout.height}`,
              'aria-hidden': 'true',
              style: { position: 'absolute', left: 0, top: 0, pointerEvents: 'none', overflow: 'visible' },
            },
              h('defs', null,
                h('marker', {
                  id: 'lf-arrow', viewBox: '0 0 6 6', markerWidth: 7, markerHeight: 7,
                  refX: 6, refY: 3, orient: 'auto', markerUnits: 'userSpaceOnUse',
                }, h('path', { d: 'M0,0 L6,3 L0,6 Z', fill: 'rgba(127,127,127,0.7)' })),
              ),
              layout.edges.map((edge, index) => h('path', {
                key: `lf-edge-${index}`,
                d: edge.d,
                fill: 'none',
                stroke: 'rgba(127,127,127,0.5)',
                strokeWidth: 1.2,
                markerEnd: 'url(#lf-arrow)',
              })),
            ),
            layout.nodes.map((node) => h(NodeCard, {
              key: node.id,
              t,
              node,
              selected: node.id === selectedNodeId,
              onSelect,
            })),
          ),
        ),
        selected ? h(NodeInspector, { t, node: selected, copied, onCopy }) : null,
      );
    }

    function WorkflowRow({ t, workflow }) {
      const name = typeof workflow?.name === 'string' ? workflow.name : '';
      const lastRun = workflow?.last_run ?? null;
      const counts = workflow?.run_counts ?? null;
      const totalRuns = counts === null
        ? 0
        : num(counts.running) + num(counts.succeeded) + num(counts.failed) + num(counts.cancelled);
      return h('div', { style: S.card },
        h('div', { style: S.cardTop },
          h('span', { style: S.cardName, title: name }, name),
          lastRun !== null
            ? h(StatusPill, { t, status: lastRun.status })
            : h('span', { style: { ...S.pill, opacity: 0.6 } }, t('workflow.noRuns')),
        ),
        h('div', { style: S.cardMeta },
          h('span', null, t('workflow.version', { version: num(workflow?.latest_version) })),
          h('span', { style: S.metaDot }, '·'),
          h('span', null, t('workflow.nodes', { count: num(workflow?.node_count) })),
          lastRun !== null && h('span', { style: S.metaDot }, '·'),
          lastRun !== null && h('span', null, shortTime(lastRun.created_at)),
        ),
        totalRuns > 0 && h('div', { style: S.cardMeta },
          h('span', null, t('workflow.runCounts', {
            succeeded: num(counts.succeeded),
            failed: num(counts.failed),
            running: num(counts.running),
            cancelled: num(counts.cancelled),
          })),
        ),
      );
    }

    function RunRow({ t, run, onSelect, selected }) {
      const id = typeof run?.id === 'string' ? run.id : '';
      const progress = run?.progress ?? {};
      const total = num(progress.total);
      const done = num(progress.succeeded) + num(progress.skipped);
      const ratio = total > 0 ? Math.min(1, done / total) : 0;
      const waiting = num(progress.waiting);
      const tone = toneOf(run?.status);
      return h('button', {
        type: 'button',
        disabled: id === '',
        onClick: id === '' ? undefined : () => onSelect(id),
        'aria-pressed': selected === true,
        title: t('run.select'),
        style: {
          ...S.card,
          appearance: 'none', width: '100%', font: 'inherit', textAlign: 'left',
          cursor: id === '' ? 'default' : 'pointer',
          ...(selected === true ? { boxShadow: 'inset 0 0 0 1px rgba(10,132,255,0.55)' } : null),
        },
      },
        h('div', { style: S.cardTop },
          h('span', { style: S.cardName, title: id },
            typeof run?.workflow === 'string' && run.workflow !== '' ? run.workflow : id),
          h(StatusPill, { t, status: run?.status }),
        ),
        h('div', { style: S.cardMeta },
          h('span', null, t('run.version', { version: num(run?.workflow_version) })),
          h('span', { style: S.metaDot }, '·'),
          h('span', null, shortTime(run?.created_at)),
          waiting > 0 && h('span', { style: S.waitingBadge }, t('run.waiting', { count: waiting })),
        ),
        h('div', {
          style: S.progressTrack,
          role: 'progressbar',
          'aria-valuemin': 0,
          'aria-valuemax': total,
          'aria-valuenow': done,
          'aria-label': t('section.runs'),
        },
          h('div', {
            style: {
              width: `${Math.round(ratio * 100)}%`, height: '100%',
              borderRadius: 999, background: tone, transition: 'width 240ms ease',
            },
          }),
        ),
      );
    }

    /**
     * The panel body: header, graph-first content with a Runs toggle, and the
     * polling loop. Polling pauses while the page is hidden and every timer,
     * observer, and listener is removed on unmount.
     */
    function WorkflowPanel({ t }) {
      const [summary, setSummary] = React.useState(null);
      const [error, setError] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      const [graph, setGraph] = React.useState(null);
      const [graphError, setGraphError] = React.useState(null);
      const [graphLoading, setGraphLoading] = React.useState(false);
      const [view, setView] = React.useState('graph');
      const [workflowChoice, setWorkflowChoice] = React.useState('');
      const [runChoice, setRunChoice] = React.useState('');
      const [selectedNode, setSelectedNode] = React.useState(null);
      const [zoom, setZoom] = React.useState({ mode: 'fit', value: 1 });
      const [viewportWidth, setViewportWidth] = React.useState(0);
      const [copied, setCopied] = React.useState(false);
      const copyToken = React.useRef(0);
      const viewportRef = React.useRef(null);
      const alive = React.useRef(true);
      const summaryTicket = React.useRef(0);
      const graphTicket = React.useRef(0);
      const selectionRef = React.useRef({ workflow: '', run: '' });
      const firstSelectionEffect = React.useRef(true);

      selectionRef.current = { workflow: workflowChoice, run: runChoice };

      const loadSummary = React.useCallback(async () => {
        const ticket = summaryTicket.current + 1;
        summaryTicket.current = ticket;
        try {
          const response = await fetch(SUMMARY_PATH, {
            method: 'GET',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
          });
          if (!response.ok) {
            throw new Error(`${response.status} ${response.statusText}`.trim());
          }
          const data = await response.json();
          if (!alive.current || ticket !== summaryTicket.current) return;
          setSummary(data ?? null);
          setError(data !== null && data.running === true
            && typeof data?.error === 'string' && data.error !== '' ? data.error : null);
          setLoading(false);
        } catch (cause) {
          if (!alive.current || ticket !== summaryTicket.current) return;
          setError(String(cause?.message ?? cause));
          setLoading(false);
        }
      }, []);

      const loadGraph = React.useCallback(async (workflow, run) => {
        const ticket = graphTicket.current + 1;
        graphTicket.current = ticket;
        setGraphLoading(true);
        try {
          const params = new URLSearchParams();
          if (typeof workflow === 'string' && workflow !== '') params.set('workflow', workflow);
          if (typeof run === 'string' && run !== '') params.set('run', run);
          const suffix = params.toString() === '' ? '' : `?${params.toString()}`;
          const response = await fetch(`${GRAPH_PATH}${suffix}`, {
            method: 'GET',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
          });
          const data = await response.json().catch(() => null);
          if (!alive.current || ticket !== graphTicket.current) return;
          if (!response.ok) {
            setGraphError(data !== null && typeof data?.error === 'string' && data.error !== ''
              ? data.error
              : `${response.status} ${response.statusText}`.trim());
            setGraphLoading(false);
            return;
          }
          setGraph(data ?? null);
          setGraphError(data !== null && data.running !== false
            && typeof data?.error === 'string' && data.error !== '' ? data.error : null);
          setGraphLoading(false);
        } catch (cause) {
          if (!alive.current || ticket !== graphTicket.current) return;
          setGraphError(String(cause?.message ?? cause));
          setGraphLoading(false);
        }
      }, []);

      React.useEffect(() => {
        alive.current = true;
        let timer = null;
        const stop = () => {
          if (timer !== null) {
            window.clearInterval(timer);
            timer = null;
          }
        };
        const refresh = () => {
          void loadSummary();
          const selection = selectionRef.current;
          void loadGraph(selection.workflow, selection.run);
        };
        const start = () => {
          stop();
          timer = window.setInterval(refresh, POLL_MS);
        };
        const onVisibility = () => {
          if (document.hidden) {
            stop();
            return;
          }
          refresh();
          start();
        };
        if (!document.hidden) {
          refresh();
          start();
        }
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
          alive.current = false;
          summaryTicket.current += 1;
          graphTicket.current += 1;
          stop();
          document.removeEventListener('visibilitychange', onVisibility);
        };
      }, [loadSummary, loadGraph]);

      React.useEffect(() => {
        if (firstSelectionEffect.current) {
          firstSelectionEffect.current = false;
          return undefined;
        }
        void loadGraph(workflowChoice, runChoice);
        return undefined;
      }, [workflowChoice, runChoice, loadGraph]);

      React.useEffect(() => {
        if (view !== 'graph') return undefined;
        const element = viewportRef.current;
        if (!element) return undefined;
        const measure = () => setViewportWidth(element.clientWidth || 0);
        measure();
        if (typeof ResizeObserver === 'undefined') {
          window.addEventListener('resize', measure);
          return () => window.removeEventListener('resize', measure);
        }
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
      }, [view, graph]);

      const running = summary !== null && summary.running === true;
      const counts = running ? summary.counts ?? null : null;
      const workflows = running && Array.isArray(summary.workflows) ? summary.workflows : [];
      const workflowsRunning = running && Array.isArray(summary.runs) ? summary.runs : [];
      const workflowNames = workflows
        .map((workflow) => (typeof workflow?.name === 'string' ? workflow.name : ''))
        .filter((name) => name !== '');
      const graphWorkflow = graph !== null && graph.workflow !== null && typeof graph.workflow === 'object'
        ? graph.workflow
        : null;
      const effectiveWorkflow = workflowChoice !== ''
        ? workflowChoice
        : (graphWorkflow !== null && typeof graphWorkflow.name === 'string' ? graphWorkflow.name : '');
      const graphMatches = graphWorkflow !== null
        && (effectiveWorkflow === '' || graphWorkflow.name === effectiveWorkflow);
      const graphRuns = graphMatches && Array.isArray(graph?.runs) ? graph.runs : [];
      const graphRun = graphMatches && graph?.run !== null && typeof graph?.run === 'object' ? graph.run : null;
      const effectiveRunId = runChoice !== ''
        ? runChoice
        : (graphRun !== null && typeof graphRun.id === 'string' ? graphRun.id : '');
      const runStatus = graphRun !== null && graphRun.id === effectiveRunId ? graphRun.status : null;
      const model = graphMatches && graphWorkflow !== null ? buildGraphModel(graph) : null;
      const fit = fitScale(viewportWidth, model === null ? 0 : model.layout.width);
      const scale = effectiveScale(zoom, fit);
      const visibleRuns = effectiveWorkflow === ''
        ? workflowsRunning
        : workflowsRunning.filter((run) => run?.workflow === effectiveWorkflow);
      const errorMessage = graphError !== null
        ? t('graph.error', { message: graphError })
        : error !== null ? t('error.line', { message: error }) : null;

      const changeView = (next) => {
        if (next === 'graph' || next === 'runs') setView(next);
      };
      const selectNode = (id) => {
        copyToken.current += 1;
        setSelectedNode(id);
        setCopied(false);
      };
      const copyNodeContent = (node) => {
        const text = typeof node?.content === 'string' ? node.content : '';
        if (text === '') return;
        let clipboard;
        try {
          clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
        } catch (_unavailable) {
          return;
        }
        if (clipboard === undefined || clipboard === null || typeof clipboard.writeText !== 'function') return;
        try {
          const token = copyToken.current + 1;
          copyToken.current = token;
          const pending = clipboard.writeText(text);
          if (pending !== null && typeof pending?.then === 'function') {
            // Only confirm after the browser accepts the write, and only while
            // the same node is still selected; a refusal stays silent.
            pending.then(() => {
              if (copyToken.current === token) setCopied(true);
            }, () => undefined);
          } else {
            setCopied(true);
          }
        } catch (_failure) {
          // Clipboard permission failures stay silent; the panel keeps its state.
        }
      };
      const changeWorkflow = (name) => {
        if (name === effectiveWorkflow) return;
        setWorkflowChoice(name);
        setRunChoice('');
        setSelectedNode(null);
        copyToken.current += 1;
        setCopied(false);
        setZoom({ mode: 'fit', value: 1 });
        setGraph(null);
        setGraphError(null);
        setGraphLoading(true);
      };
      const changeRun = (id) => {
        setRunChoice(id);
        setSelectedNode(null);
        copyToken.current += 1;
        setCopied(false);
      };
      const refreshAll = () => {
        void loadSummary();
        void loadGraph(workflowChoice, runChoice);
      };

      const chip = (label, value) => h('div', { style: S.chip },
        h('span', { style: S.chipValue }, String(value)),
        h('span', { style: S.chipLabel, title: label }, label),
      );

      let canvas;
      if (model !== null) {
        canvas = h(React.Fragment, null,
          graphRun === null && h('div', { style: S.graphNotice }, t('graph.noRunsNotice')),
          h(GraphCanvas, {
            t,
            model,
            scale,
            selectedNodeId: selectedNode,
            onSelect: selectNode,
            copied,
            onCopy: copyNodeContent,
          }),
        );
      } else if (graphLoading || (graph === null && loading)) {
        canvas = h('div', { style: S.canvasNotice }, t('loading'));
      } else if (graph !== null && graph.running === false) {
        canvas = h('div', { style: S.canvasNotice }, t('offline.title'));
      } else if (graph !== null && graphWorkflow === null) {
        canvas = h('div', { style: S.canvasNotice }, t('empty.workflows'));
      } else {
        canvas = h('div', { style: S.canvasNotice }, t('graph.unavailable'));
      }

      return h('div', { style: S.root, 'data-lightflow-panel': '' },
        h('div', { style: S.header },
          h('div', { style: S.headerLeft },
            h('span', {
              style: {
                width: 7, height: 7, borderRadius: '50%', flex: '0 0 auto',
                background: running ? '#2fa36b' : 'rgba(127,127,127,0.55)',
                boxShadow: running ? '0 0 0 3px rgba(47,163,107,0.16)' : 'none',
              },
              role: 'img',
              title: running ? t('daemon.online') : t('daemon.offline'),
              'aria-label': running ? t('daemon.online') : t('daemon.offline'),
            }),
            h('span', { style: S.title }, t('tabTitle')),
          ),
          h('div', { style: S.headerRight },
            h('button', {
              type: 'button', style: S.refresh, onClick: refreshAll,
              title: t('refresh'), 'aria-label': t('refresh'),
            }, h(RefreshGlyph)),
          ),
        ),

        running && h(GraphToolbar, {
          t,
          view,
          onView: changeView,
          workflows: workflowNames,
          workflowValue: effectiveWorkflow,
          onWorkflow: changeWorkflow,
          runs: graphRuns,
          runValue: effectiveRunId,
          onRun: changeRun,
          runStatus,
        }),

        h('div', { style: S.chips },
          chip(t('chip.workflows'), counts === null ? 0 : num(counts.workflows)),
          chip(t('chip.runs'), counts === null ? 0 : num(counts.runs)),
          chip(t('chip.running'), counts === null ? 0 : num(counts.running)),
          chip(t('chip.waiting'), counts === null ? 0 : num(counts.waiting)),
        ),

        errorMessage !== null && h('div', { style: S.errorLine, role: 'status' }, errorMessage),

        summary === null
          ? h('div', { style: { ...S.notice, flex: '1 1 auto' } }, loading ? t('loading') : t('error.unreachable'))
          : !running
            ? h('div', { style: S.offline },
              h('div', { style: S.offlineTitle }, t('offline.title')),
              h('div', { style: S.offlineHint }, t('offline.hint')),
            )
            : h('div', { style: S.bodyArea },
              view === 'runs'
                ? h('div', { style: S.runsScroll },
                  h('div', { style: S.section },
                    h('div', { style: S.sectionHeading },
                      h('span', null, t('section.runs')),
                      h('span', { style: S.sectionCount }, String(visibleRuns.length)),
                    ),
                    visibleRuns.length === 0
                      ? h('div', { style: S.notice }, t('empty.runs'))
                      : visibleRuns.map((run, index) => h(RunRow, {
                        key: typeof run?.id === 'string' && run.id !== '' ? run.id : `run-${index}`,
                        t,
                        run,
                        selected: effectiveRunId !== '' && run?.id === effectiveRunId,
                        onSelect: (id) => { changeRun(id); changeView('graph'); },
                      })),
                  ),
                )
                : h(React.Fragment, null,
                  view === 'graph' && model !== null && h(ZoomBar, {
                    t,
                    scale,
                    onIn: () => setZoom((current) => zoomAction(current, 'in', fit)),
                    onOut: () => setZoom((current) => zoomAction(current, 'out', fit)),
                    onFit: () => setZoom({ mode: 'fit', value: 1 }),
                  }),
                  h('div', {
                    ref: viewportRef,
                    style: S.canvasViewport,
                    role: 'group',
                    'aria-label': t('graph.canvasLabel'),
                  }, canvas),
                ),
              ),

        running && summary.generated_at && h('div', { style: S.footer },
          t('updatedAt', { time: shortTime(summary.generated_at) })),
      );
    }

    /** The conversation-header utility that opens (or reveals) the panel. */
    function HeaderButton({ t, onOpen }) {
      const label = t('headerButton');
      return h('button', {
        type: 'button',
        title: label,
        'aria-label': label,
        'data-lightflow-header': '',
        onClick: () => {
          try {
            onOpen();
          } catch (error) {
            console.warn('[lightflow] could not open the Workflows panel:', error);
          }
        },
        style: {
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: 26, height: 26, padding: 0, border: '1px solid transparent',
          borderRadius: 7, background: 'transparent', color: 'inherit',
          cursor: 'pointer', opacity: 0.82,
        },
      }, h(Glyph, { size: 16 }));
    }

    return {
      inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'],

      apply(ctx) {
        const t = ctx.locale.bind(NS);

        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'lightflow: dictionaries');

        // Stage one: the page type, with one guide entry that opens it.
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: KIND,
          title: () => t('tabTitle'),
          guide: [{
            id: 'lightflow',
            order: 20,
            title: () => t('tabTitle'),
            description: () => t('guideDescription'),
            icon: Glyph,
          }],
        }), 'lightflow: workflows tab type');

        // Stage two: the panel body under the same id.
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          locale: NS,
        }, WorkflowPanel)), 'lightflow: workflows panel body');

        // Header utility: one click opens the panel, revealing an existing tab.
        ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'lightflow-workflows',
          order: -10,
          locale: NS,
          inject: () => ({
            onOpen: () => ctx.sidebarRight.openTab(KIND),
          }),
        }, HeaderButton)), 'lightflow: workflows header button');

        // Open once per Session when the Session is mounted and the tab is not
        // already open (for example, restored from the saved layout).
        ctx.effect(() => {
          const handled = new Set();
          const timers = new Set();
          const check = () => {
            let sessionId;
            try {
              sessionId = ctx.sidebarRight.mounted.getSnapshot();
            } catch (_unavailable) {
              return;
            }
            if (sessionId === undefined || sessionId === null) return;
            if (handled.has(sessionId)) return;
            let opened = [];
            try {
              opened = ctx.sidebarRight.openTabs.getSnapshot() ?? [];
            } catch (_unavailable) {
              opened = [];
            }
            const alreadyOpen = Array.isArray(opened) && opened.some((tab) => tab
              && tab.kind === KIND
              && (tab.sessionId === undefined || tab.sessionId === sessionId));
            handled.add(sessionId);
            if (alreadyOpen) return;
            const timer = setTimeout(() => {
              timers.delete(timer);
              try {
                // A Session switch inside the delay must not open the tab for
                // the new Session; its own check schedules that open.
                if (ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return;
                ctx.sidebarRight.openTab(KIND);
              } catch (error) {
                console.warn('[lightflow] could not auto-open the Workflows panel:', error);
              }
            }, AUTO_OPEN_DELAY_MS);
            timers.add(timer);
          };
          const unsubscribe = ctx.sidebarRight.mounted.subscribe(check);
          check();
          return () => {
            unsubscribe();
            for (const timer of timers) clearTimeout(timer);
            timers.clear();
          };
        }, 'lightflow: auto-open workflows panel');
      },

      /** @internal test seam for the graph layout and pure components; not part of the plugin contract. */
      __test: {
        NODE_W,
        NODE_H,
        RANK_GAP,
        SIBLING_GAP,
        CANVAS_PAD,
        MIN_ZOOM,
        MAX_ZOOM,
        layoutGraph,
        buildGraphModel,
        fitScale,
        effectiveScale,
        zoomAction,
        toneOf,
        statusKey,
        nodeTypeKey,
        ViewToggle,
        GraphToolbar,
        ZoomBar,
        NodeCard,
        NodeInspector,
        GraphCanvas,
      },
    };
  },
});
