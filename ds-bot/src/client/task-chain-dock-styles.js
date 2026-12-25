// Shared stylesheet for the Task chain dock above the composer, used by both the
// DSH plugin (installCompiledStyles) and the desktop app's lazy queue-dock chunk.
// Sizes align with the composer dock (--bt-composer-*) and desktop falls back to
// the 992px column when those DSH host tokens are absent.
export const TASK_CHAIN_DOCK_CSS = `
.bt-tcd{box-sizing:border-box;width:calc(100% - var(--bt-composer-side,0px) - var(--bt-composer-side,0px) - var(--bt-composer-dock-inset,0px) - var(--bt-composer-dock-inset,0px));max-width:min(calc(var(--bt-composer-max-w,992px) - var(--bt-composer-dock-inset,0px) - var(--bt-composer-dock-inset,0px)),100%);min-width:0;margin:0 auto;padding:0 var(--bt-composer-dock-inset,0px);flex:none}
.bt-tcd-panel{position:relative;border:.5px solid var(--bt-line-2);border-radius:var(--dsw-radius-lg,14px);background:var(--dsw-specific-menu,var(--bt-main));backdrop-filter:var(--dsw-menu-backdrop-filter,none);overflow:hidden}
.bt-tcd-head{box-sizing:border-box;display:flex;align-items:center;gap:6px;width:100%;min-width:0;min-height:36px;padding:3px 6px 3px 10px}
.bt-tcd-toggle{flex:0 1 auto;min-width:0;display:flex;align-items:center;gap:8px;height:30px;border:0;border-radius:var(--dsw-radius-md,10px);background:none;color:var(--bt-ink);text-align:left;font:inherit;cursor:pointer;padding:0 6px 0 2px}
.bt-tcd-toggle:hover{background:var(--bt-hover)}
.bt-tcd-toggle:focus-visible{outline:2px solid var(--bt-accent);outline-offset:-2px}
.bt-tcd-chev{width:14px;height:14px;color:var(--bt-ink-3);flex:none;display:grid;place-items:center}
.bt-tcd-chev svg{transition:transform .12s ease}
.bt-tcd-toggle[aria-expanded=true] .bt-tcd-chev svg{transform:rotate(90deg)}
.bt-tcd-lead{color:var(--bt-ink-3);flex:none;display:grid;place-items:center}
.bt-tcd-title{flex:none;font-size:13px;font-weight:500;line-height:24px;white-space:nowrap}
.bt-tcd-count{min-width:0;flex:0 1 auto;font-size:12px;line-height:20px;color:var(--bt-ink-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-variant-numeric:tabular-nums}
.bt-tcd-tabs{display:flex;align-items:center;justify-content:flex-end;gap:4px;flex:1 1 auto;min-width:0;max-width:100%}
.bt-tcd-tablist{display:flex;align-items:center;gap:4px;flex:0 1 auto;min-width:0;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none}
.bt-tcd-tablist::-webkit-scrollbar{display:none}
.bt-tcd-tab{flex:none;display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 8px;border:0;border-radius:999px;background:none;color:var(--bt-ink-2);font:inherit;font-size:11.5px;line-height:16px;white-space:nowrap;cursor:pointer}
.bt-tcd-tab:hover{background:var(--bt-hover);color:var(--bt-ink)}
.bt-tcd-tab:focus-visible{outline:2px solid var(--bt-accent);outline-offset:-2px}
.bt-tcd-more{flex:none;gap:4px;padding:0 6px 0 8px}
.bt-tcd-more[aria-expanded=true]{background:var(--bt-hover);color:var(--bt-ink)}
.bt-tcd-tab[aria-selected=true],.bt-tcd-more[data-active=true]{background:var(--bt-accent-soft);color:var(--bt-accent);font-weight:500}
.bt-tcd-tab-count{font-size:10.5px;line-height:14px;font-variant-numeric:tabular-nums;opacity:.85}
.bt-tcd-more-current{max-width:72px;overflow:hidden;text-overflow:ellipsis;font-size:10.5px;line-height:14px;font-variant-numeric:tabular-nums;opacity:.85}
.bt-tcd-more-caret{flex:none;display:inline-flex;align-items:center;color:currentColor}
.bt-tcd-more-caret svg{width:12px;height:12px}
.bt-tcd-body{border-top:.5px solid var(--bt-line);min-width:0}
.bt-tcd-body[hidden]{display:none}
.bt-tcd-list{max-height:168px;margin:0;padding:0 4px 4px;list-style:none;overflow-y:auto}
.bt-tcd-empty{box-sizing:border-box;display:flex;align-items:center;justify-content:center;min-height:44px;max-height:168px;padding:10px 12px;color:var(--bt-ink-3);font-size:12px;line-height:18px;text-align:center}
.bt-tcd-more-menu{min-width:180px}
.bt-tcd-more-item[aria-checked=true]{font-weight:500}
.bt-tcd-more-menu .bt-menu-check svg{width:14px;height:14px;color:var(--bt-accent)}
.bt-tcd-item{min-width:0;list-style:none}
.bt-tcd-item+.bt-tcd-item>.bt-tcd-row{box-shadow:inset 0 1px 0 var(--bt-line)}
.bt-tcd-item-root{overflow:hidden;border:.5px solid var(--bt-line);border-radius:8px;background:color-mix(in srgb,var(--bt-card) 86%,var(--bt-main))}
.bt-tcd-item-root+.bt-tcd-item-root{margin-top:6px}
.bt-tcd-item-root[data-has-children=true]{border-color:color-mix(in srgb,var(--bt-accent) 22%,var(--bt-line));background:color-mix(in srgb,var(--bt-card) 90%,var(--bt-main));box-shadow:inset 2px 0 0 color-mix(in srgb,var(--bt-accent) 42%,transparent)}
.bt-tcd-list>.bt-tcd-item-root>.bt-tcd-row{box-shadow:none}
.bt-tcd-list>.bt-tcd-item-root[data-has-children=true]>.bt-tcd-row{box-shadow:inset 0 -.5px 0 var(--bt-line)}
.bt-tcd-item-root>.bt-tcd-row .bt-tcd-row-title{font-weight:600}
.bt-tcd-item-root>.bt-tcd-row .bt-tcd-id{background:var(--bt-tag-bg);color:var(--bt-tag-ink)}
.bt-tcd-item-root>.bt-tcd-children{padding-bottom:4px}
.bt-tcd-row{display:flex;align-items:center;gap:4px;min-width:0;padding-right:4px}
.bt-tcd-chevron{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:var(--dsw-radius-sm,6px);background:none;color:var(--bt-ink-3);cursor:pointer}
.bt-tcd-chevron:hover{background:var(--bt-hover);color:var(--bt-ink)}
.bt-tcd-chevron:focus-visible{outline:2px solid var(--bt-accent);outline-offset:-2px}
.bt-tcd-chevron svg{width:12px;height:12px;transition:transform .12s ease}
.bt-tcd-chevron[aria-expanded=true] svg{transform:rotate(90deg)}
.bt-tcd-children{list-style:none;margin:0 0 0 14px;padding:0 0 0 10px;border-left:.5px solid var(--bt-line);min-width:0}
.bt-tcd-children[hidden]{display:none}
.bt-tcd-children>.bt-tcd-item{position:relative}
.bt-tcd-children>.bt-tcd-item::before{content:"";position:absolute;left:-10px;top:17px;width:8px;height:.5px;background:var(--bt-line);pointer-events:none}
.bt-tcd-row-hit{box-sizing:border-box;min-height:34px;flex:1 1 auto;width:auto;min-width:0;border:0;border-radius:var(--dsw-radius-sm,6px);background:none;color:var(--bt-ink);font:inherit;cursor:pointer;display:flex;align-items:center;gap:6px;padding:4px 8px;text-align:left}
.bt-tcd-row-hit:hover{background:var(--bt-hover)}
.bt-tcd-row-hit:focus-visible{outline:2px solid var(--bt-accent);outline-offset:-2px}
.bt-tcd-id{flex:none;display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;background:var(--bt-accent-soft);color:var(--bt-accent);font-size:11px;line-height:16px;font-weight:500;white-space:nowrap}
.bt-tcd-row-title{min-width:0;flex:1 1 auto;font-size:12.5px;line-height:18px;color:var(--bt-ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-tcd-state{flex:none;display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:4px;background:var(--bt-tag-bg);color:var(--bt-tag-ink);font-size:10px;line-height:14px;white-space:nowrap}
.bt-tcd-state[data-state=claimed]{background:color-mix(in srgb,var(--bt-star) 16%,transparent);color:color-mix(in srgb,var(--bt-star) 58%,var(--bt-ink))}
.bt-tcd-state[data-state=completed]{background:color-mix(in srgb,var(--bt-green) 15%,transparent);color:color-mix(in srgb,var(--bt-green) 58%,var(--bt-ink))}
.bt-tcd-state[data-state=canceled]{background:var(--bt-hover);color:var(--bt-ink-3)}
.bt-tcd-row[data-state=canceled] .bt-tcd-row-title{color:var(--bt-ink-2)}
.bt-tcd-row[data-state=canceled] .bt-tcd-id{background:var(--bt-hover);color:var(--bt-ink-3)}
.bt-tcd-row-meta{flex:none;display:flex;align-items:center;gap:6px;min-width:0;max-width:46%}
.bt-tcd-assignee{min-width:0;font-size:11px;line-height:16px;color:var(--bt-accent);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-tcd-details{box-sizing:border-box;flex:none;height:22px;padding:0 6px;border:.5px solid var(--bt-line-2);border-radius:6px;background:none;color:var(--bt-ink-2);font:inherit;font-size:10.5px;line-height:16px;white-space:nowrap;cursor:pointer}
.bt-tcd-details:hover{background:var(--bt-hover);color:var(--bt-ink)}
.bt-tcd-details:focus-visible{outline:2px solid var(--bt-accent);outline-offset:-2px}
.bt-tcd-details:disabled{opacity:.5;cursor:default}
.bt-tcd-chat{box-sizing:border-box;flex:none;height:22px;padding:0 6px;border:.5px solid var(--bt-line-2);border-radius:6px;background:none;color:var(--bt-ink-2);font:inherit;font-size:10.5px;line-height:16px;white-space:nowrap;cursor:pointer}
.bt-tcd-chat:hover{background:var(--bt-hover);color:var(--bt-ink)}
.bt-tcd-chat:focus-visible{outline:2px solid var(--bt-accent);outline-offset:-2px}
.bt-tcd-chat:disabled{opacity:.5;cursor:default}
.bt-tcd-ack{background:var(--bt-accent);color:var(--bt-accent-ink);border-color:transparent;font-weight:500}
.bt-tcd-ack:hover{background:var(--bt-accent);color:var(--bt-accent-ink);opacity:.88}
.bt-tcd-error{padding:4px 10px;border-top:.5px solid var(--bt-line);color:var(--bt-danger);font-size:11px;line-height:16px;overflow-wrap:anywhere}
.bt-tcd-following{flex:none;font-size:11px;line-height:16px;color:var(--bt-ink-3);font-variant-numeric:tabular-nums;white-space:nowrap}
.bt-tcd-needs{min-width:0;font-size:10.5px;line-height:16px;color:var(--bt-ink-3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media (prefers-reduced-motion:reduce){.bt-tcd-chev svg,.bt-tcd-chevron svg{transition:none}}
@media (max-width:520px){.bt-tcd-lead{display:none}.bt-tcd-head{gap:4px;padding:3px 4px 3px 6px}.bt-tcd-toggle{gap:5px}}
`
