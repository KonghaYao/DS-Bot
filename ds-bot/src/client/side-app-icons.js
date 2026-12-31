// Modified for WeBots from DS Bot under Apache-2.0. See NOTICE.
// Icons used only by lazy-loaded Side App views and cards (kept out of icons.js so cold start stays lean).
import { createElement as h } from 'react'

const lineIcon = paths => function SideAppIcon() {
  return h('svg', { width: 16, height: 16, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    paths.map((d, index) => h('path', { key: index, d })))
}

export const CanvasIcon = lineIcon(['M4 6.5V5a1 1 0 0 1 1-1h1.5', 'M13.5 4H15a1 1 0 0 1 1 1v1.5', 'M16 13.5V15a1 1 0 0 1-1 1h-1.5', 'M6.5 16H5a1 1 0 0 1-1-1v-1.5', 'M7.5 12.5l2-2.5 1.5 1.5 1.5-2.5'])
export const ReaderIcon = lineIcon(['M10 6.2C8.6 5 6.6 4.6 4 4.8v9.4c2.6-.2 4.6.2 6 1.4', 'M10 6.2c1.4-1.2 3.4-1.6 6-1.4v9.4c-2.6-.2-4.6.2-6 1.4z', 'M10 6.2v9.4'])
export const LivePreviewIcon = lineIcon(['M3.5 5.5a1.5 1.5 0 0 1 1.5-1.5h10a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5z', 'M3.5 7.5h13', 'M7.5 16.5h5', 'M10 14v2.5'])
export const TaskChainIcon = lineIcon(['M4 4.5h3v3H4z', 'M13 12.5h3v3h-3z', 'M7 6h2.5a2 2 0 0 1 2 2v4.5', 'M11.5 12.5H9.5', 'M5.5 7.5v4.5a2 2 0 0 0 2 2h2'])
export const AgentChatIcon = lineIcon(['M4.5 5.5a1.5 1.5 0 0 1 1.5-1.5h8a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H9.5L6 15.5v-2.5a1.5 1.5 0 0 1-1.5-1.5z', 'M7 7.5h6', 'M7 10h4'])
export const TaskTimelineIcon = lineIcon(['M5.5 4.5v11', 'M5.5 7h3', 'M5.5 10.5h3', 'M5.5 14h3', 'M10 7h5', 'M10 10.5h4', 'M10 14h6'])
