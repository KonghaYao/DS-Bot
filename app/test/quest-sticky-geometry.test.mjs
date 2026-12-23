// Real Chromium geometry regression for Quest sticky headers. Runs only when a
// Playwright Chromium is available; otherwise it skips with a clear reason.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const APP = fileURLToPath(new URL('..', import.meta.url))
const REPO = fileURLToPath(new URL('../..', import.meta.url))
const DIST = join(APP, 'ui/dist/assets')

function row(i) {
  return `<div class="geo-row" data-row="${i}"><div class="geo-row-text">Row ${i} contrast content that scrolls under the sticky header</div><div class="geo-row-band"></div></div>`
}
const rows = (n, from = 1) => Array.from({ length: n }, (_, i) => row(from + i)).join('')

function islandHtml({ goal = false, approval = false, extra = false, extra2 = false } = {}) {
  const pods = []
  if (goal) pods.push('<button class="bt-goal-bar" type="button"><span class="bt-goal-dot"></span><span class="bt-goal-label">Quest sticky goal</span><span class="bt-goal-segs"><i data-seg="done"></i><i data-seg="current"></i></span></button>')
  if (approval) pods.push('<button class="bt-apv-bar" type="button"><span class="bt-apv-dot"></span><span class="bt-apv-label">Approval waiting</span><span class="bt-apv-count">1</span></button>')
  if (extra) pods.push('<button class="bt-island-pod-bar bt-todo-island-bar" type="button"><span class="bt-island-pod-ico"></span><span class="bt-island-pod-label">3 tasks</span></button>')
  if (extra2) pods.push('<button class="bt-island-pod-bar bt-learning-island-bar" type="button"><span class="bt-island-pod-ico"></span><span class="bt-island-pod-label">2 proposals</span></button>')
  return `<div class="bt-island" data-goal="active"><div class="bt-island-top"><button class="bt-pill" type="button"><span class="bt-pill-name">Chief</span></button></div><div class="bt-goal-pod">${pods.map((p, i) => (i ? '<span class="bt-island-sep" aria-hidden="true"></span>' : '') + p).join('')}</div></div>`
}

function desktopHtml({ island = '', bg = false } = {}) {
  const css = readFileSync(join(DIST, readdirSync(DIST).find(f => /^index-.*\.css$/.test(f))), 'utf8')
  return `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>
html,body{margin:0;height:100%;overflow:hidden}#root,.dsb-frame{height:100%}
.dsb-frame{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:100%;overflow:clip}
${bg ? `body[data-bt-bg]{--bt-pane:transparent;--bt-main:rgba(252,252,252,.94);background:repeating-linear-gradient(135deg,#e11d48 0 24px,#2563eb 24px 48px,#16a34a 48px 72px)}body[data-bt-bg] .dsb-main{background:var(--bt-pane,var(--bt-main))}` : ''}
.dsb-column{background:#e0f0ff}.geo-row{height:160px;padding:18px 14px;box-sizing:border-box;border-bottom:1px solid #d00;background:#ffe0e0;color:#600}
.geo-row-text{font-size:18px;font-weight:700;line-height:28px}.geo-row-band{height:60px;margin-top:16px;background:linear-gradient(90deg,#ff0000,#ffff00,#00ff00,#0000ff)}
</style></head><body ${bg ? 'data-bt-bg' : ''}><div id="root"><div class="dsb-frame"><div class="dsb-main"><div class="dsb-band"></div><div class="dsb-conversation-seat">
<div class="dsb-head"><div class="bt-head">${island || '<button class="bt-pill" type="button"><span class="bt-pill-name">Chief</span></button>'}<button class="bt-quest-toggle" type="button"><span class="bt-quest-toggle-label">Quest</span></button></div></div>
<div class="dsb-chat"><div class="dsb-scroll"><div class="dsb-column"><div class="dsb-flow" data-bt-flow><div class="dsq-view"><div class="dsq-column">
<div class="dsq-quest" data-open="true"><div class="dsq-head"><button class="dsq-toggle" type="button"><span class="dsq-chevron"></span><span class="dsq-heading"><span class="dsq-title">First Quest</span><span class="dsq-meta"><span class="dsq-kicker">Quest 1</span><span class="dsq-state">Ready</span></span></span></button><button class="dsq-action" type="button">Q</button></div><div class="dsq-body" data-open="true"><div class="dsq-body-in">${rows(5)}</div></div></div>
<div class="dsq-quest" data-open="true"><div class="dsq-head"><button class="dsq-toggle" type="button"><span class="dsq-chevron"></span><span class="dsq-heading"><span class="dsq-title">Second Quest</span><span class="dsq-meta"><span class="dsq-kicker">Quest 2</span><span class="dsq-state">Working</span></span></span></button><button class="dsq-action" type="button">Q</button></div><div class="dsq-body" data-open="true"><div class="dsq-body-in">${rows(6, 6)}</div></div></div>
</div></div></div></div></div></div></div></div></div></div></div></body></html>`
}

async function dshCss() {
  const { DSH_CONVERSATION_CSS } = await import('../../ds-bot/src/client/styles-dsh.js')
  const source = readFileSync(join(REPO, 'ds-bot/src/client/quest.js'), 'utf8')
  const start = source.indexOf('  const STYLES = `') + '  const STYLES = `'.length
  return `${DSH_CONVERSATION_CSS}\n${source.slice(start, source.indexOf('\n  `;', start))}`
}

function dshHtml({ css, island = '', mobile = false }) {
  const appCss = readFileSync(join(DIST, readdirSync(DIST).find(f => /^index-.*\.css$/.test(f))), 'utf8')
  return `<!doctype html><html ${mobile ? 'class="dsh-native-mobile-active"' : ''}><head><meta charset="utf-8"><style>${appCss}</style><style>${css}</style><style>
html,body{margin:0;height:100%;overflow:hidden}#root,.EvIC1a_root{height:100%}
.EvIC1a_root{position:relative;display:flex;flex-direction:column;min-width:0;background:var(--bt-main)}
.EvIC1a_header{display:grid;grid-template-columns:auto minmax(0,1fr);flex:none;box-sizing:border-box;min-height:76px;padding:10px 28px 0 20px;border-bottom:.5px solid rgba(0,0,0,.1)}
.EvIC1a_body{position:relative;display:flex;flex:1;flex-direction:column;min-height:0}
.EvIC1a_scrollBody{display:flex;flex:1;flex-direction:column;min-height:0;margin-right:2px;overflow-y:auto;scrollbar-gutter:stable}
.EvIC1a_viewArea{display:flex;flex:1;flex-direction:column;min-height:0}.dq-column{width:100%;margin:0 auto;background:#e0f0ff}
.geo-row{height:160px;padding:18px 14px;box-sizing:border-box;border-bottom:1px solid #d00;background:#ffe0e0;color:#600}
.geo-row-text{font-size:18px;font-weight:700;line-height:28px}.geo-row-band{height:60px;margin-top:16px;background:linear-gradient(90deg,#ff0000,#ffff00,#00ff00,#0000ff)}
</style></head><body><div id="root"><div class="EvIC1a_root" data-phase="active">
<header class="EvIC1a_header" data-window-drag><div class="bt-head">${island || '<button class="bt-pill" type="button"><span class="bt-pill-name">Chief</span></button>'}<button class="bt-quest-toggle" type="button">Quest</button></div></header>
<div class="EvIC1a_body"><div class="EvIC1a_scrollBody" data-conversation-scroll=""><div data-slot="conversation.session"><div class="EvIC1a_viewArea"><div class="dq-view"><div class="dq-column">
<div class="dq-quest" data-open="true"><div class="dq-quest-head"><button class="dq-quest-toggle" type="button"><span class="dq-quest-chevron"></span><span class="dq-quest-heading"><span class="dq-quest-title">First Quest</span><span class="dq-quest-meta">Quest 1</span></span></button><button class="dq-quest-quote" type="button">Q</button></div><div class="dq-quest-body" data-open="true"><div class="dq-quest-body-in">${rows(5)}</div></div></div>
<div class="dq-quest" data-open="true"><div class="dq-quest-head"><button class="dq-quest-toggle" type="button"><span class="dq-quest-chevron"></span><span class="dq-quest-heading"><span class="dq-quest-title">Second Quest</span><span class="dq-quest-meta">Quest 2</span></span></button><button class="dq-quest-quote" type="button">Q</button></div><div class="dq-quest-body" data-open="true"><div class="dq-quest-body-in">${rows(6, 6)}</div></div></div>
</div></div></div></div></div></div></div></div></body></html>`
}

async function launch(t) {
  if (!existsSync(DIST) || !readdirSync(DIST).some(f => /^index-.*\.css$/.test(f))) {
    t.skip('app/ui/dist/assets not built; run npm run build first')
    return null
  }
  let pw
  try {
    pw = await import('playwright-core')
  } catch {
    t.skip('playwright-core is unavailable')
    return null
  }
  try {
    return await pw.chromium.launch({ headless: true })
  } catch (error) {
    t.skip(`Chromium is unavailable: ${String(error?.message ?? error).split('\n')[0]}`)
    return null
  }
}

// Sample the same strip inside the sticky header at two scroll offsets. A mask or
// translucent header changes those pixels when the contrasting rows scroll beneath.
async function stickyPixelDiff(page, scrollSelector, headSelector, scrollA, scrollB) {
  await page.evaluate(([sel, top]) => { document.querySelector(sel).scrollTop = top }, [scrollSelector, scrollA])
  const shotA = (await page.screenshot()).toString('base64')
  await page.evaluate(([sel, top]) => { document.querySelector(sel).scrollTop = top }, [scrollSelector, scrollB])
  const shotB = (await page.screenshot()).toString('base64')
  return await page.evaluate(async ([a, b, headSelector]) => {
    const load = async (bytes) => {
      const img = new Image()
      img.src = 'data:image/png;base64,' + bytes
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0)
      return ctx.getImageData(0, 0, img.width, img.height)
    }
    const A = await load(a)
    const B = await load(b)
    const rect = document.querySelector(headSelector).getBoundingClientRect()
    const x0 = Math.round(rect.left + 12)
    const x1 = Math.round(rect.left + Math.min(rect.width - 12, 260))
    const y0 = Math.round(rect.top + 4)
    const y1 = Math.round(rect.top + Math.min(rect.height - 4, 36))
    let diff = 0
    let max = 0
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * A.width + x) * 4
        const d = Math.max(
          Math.abs(A.data[i] - B.data[i]),
          Math.abs(A.data[i + 1] - B.data[i + 1]),
          Math.abs(A.data[i + 2] - B.data[i + 2]),
        )
        if (d > 0) diff++
        if (d > max) max = d
      }
    }
    return { diff, max }
  }, [shotA, shotB, headSelector])
}

test('Quest sticky headers meet the real header/island bottom across desktop and DSH Web states', { timeout: 180000 }, async (t) => {
  const browser = await launch(t)
  if (!browser) return
  const dsh = await dshCss()
  try {
    const desktopCases = [
      { name: 'desktop default', viewport: { width: 1200, height: 800 }, opts: {}, expectHeader: 56 },
      { name: 'desktop custom background', viewport: { width: 1200, height: 800 }, opts: { bg: true }, expectHeader: 56, pixels: true },
      { name: 'desktop goal island', viewport: { width: 1200, height: 800 }, opts: { island: islandHtml({ goal: true }) }, expectHeader: 88.5 },
      { name: 'desktop extra pod island', viewport: { width: 1200, height: 800 }, opts: { island: islandHtml({ extra: true }) }, expectHeader: 94.5 },
      { name: 'desktop goal2 island', viewport: { width: 1200, height: 800 }, opts: { island: islandHtml({ goal: true, approval: true, extra: true }) }, expectHeader: 155.5 },
      { name: 'desktop two-extra island', viewport: { width: 1200, height: 800 }, opts: { island: islandHtml({ extra: true, extra2: true }) }, expectHeader: 131 },
      { name: 'desktop narrow', viewport: { width: 390, height: 844 }, opts: {}, expectHeader: 56 },
      { name: 'desktop narrow goal', viewport: { width: 390, height: 844 }, opts: { island: islandHtml({ goal: true, extra: true }) }, expectHeader: 125 },
    ]
    for (const item of desktopCases) {
      const page = await browser.newPage({ viewport: item.viewport })
      await page.setContent(desktopHtml(item.opts))
      const metrics = await page.evaluate(() => {
        const scroller = document.querySelector('.dsb-scroll')
        const head = document.querySelector('.dsb-head')
        const btHead = document.querySelector('.bt-head')
        const island = document.querySelector('.bt-island')
        const headerBottom = Math.max(head.getBoundingClientRect().bottom, btHead.getBoundingClientRect().bottom, island?.getBoundingClientRect().bottom ?? 0)
        const scrollerRect = scroller.getBoundingClientRect()
        scroller.scrollTop = 420
        const sticky = document.querySelector('.dsq-quest .dsq-head').getBoundingClientRect()
        const pill = document.querySelector('.bt-pill, .bt-goal-bar')
        const pillRect = pill.getBoundingClientRect()
        return {
          headerBottom,
          islandBottom: island?.getBoundingClientRect().bottom ?? null,
          stickyTop: sticky.top,
          scrollerTop: scrollerRect.top,
          scrollTop: scroller.scrollTop,
          beforeContent: getComputedStyle(head, '::before').content,
          headPosition: getComputedStyle(head).position,
          stickyVar: getComputedStyle(document.querySelector('.dsq-view')).getPropertyValue('--dsq-sticky-top').trim(),
          scrollPaddingTop: getComputedStyle(scroller).paddingTop,
          columnPaddingTop: getComputedStyle(document.querySelector('.dsb-column')).paddingTop,
          topbarHit: document.elementFromPoint(pillRect.left + pillRect.width / 2, pillRect.top + pillRect.height / 2)?.closest?.('.bt-pill, .bt-goal-bar') === pill,
        }
      })
      assert.equal(metrics.headPosition, 'relative', `${item.name}: Quest header participates in flow`)
      assert.equal(metrics.beforeContent, 'none', `${item.name}: no mask overlays the sticky header`)
      assert.equal(metrics.stickyVar, '0px', `${item.name}: sticky inset is relative to the scrollport top`)
      assert.equal(metrics.scrollPaddingTop, '0px', `${item.name}: scrollport has no top padding to offset sticky`)
      assert.equal(metrics.columnPaddingTop, '20px', `${item.name}: top clearance lives in the inner column`)
      assert.ok(Math.abs(metrics.headerBottom - item.expectHeader) <= 1, `${item.name}: header/island bottom ${metrics.headerBottom} ≈ ${item.expectHeader}`)
      assert.ok(Math.abs(metrics.stickyTop - metrics.headerBottom) <= 0.5, `${item.name}: sticky top ${metrics.stickyTop} equals header bottom ${metrics.headerBottom}`)
      assert.ok(Math.abs(metrics.scrollerTop - metrics.headerBottom) <= 0.5, `${item.name}: scrollport starts at header bottom`)
      assert.equal(metrics.topbarHit, true, `${item.name}: topbar control stays clickable`)
      if (item.pixels) {
        const px = await stickyPixelDiff(page, '.dsb-scroll', '.dsq-quest .dsq-head', 420, 660)
        assert.deepEqual(px, { diff: 0, max: 0 }, `${item.name}: sticky header pixels stay opaque while rows scroll beneath`)
      }
      await page.close()
    }

    const dshCases = [
      { name: 'DSH desktop default', viewport: { width: 1200, height: 800 }, opts: {}, expectHeader: 50 },
      { name: 'DSH desktop goal', viewport: { width: 1200, height: 800 }, opts: { island: islandHtml({ goal: true }) }, expectHeader: 82.5 },
      { name: 'DSH desktop goal2', viewport: { width: 1200, height: 800 }, opts: { island: islandHtml({ goal: true, extra: true }) }, expectHeader: 119 },
      { name: 'DSH mobile default', viewport: { width: 390, height: 844 }, opts: { mobile: true }, expectHeader: 60 },
      { name: 'DSH mobile goal', viewport: { width: 390, height: 844 }, opts: { mobile: true, island: islandHtml({ goal: true }) }, expectHeader: 92.5 },
    ]
    for (const item of dshCases) {
      const page = await browser.newPage({ viewport: item.viewport })
      await page.setContent(dshHtml({ css: dsh, ...item.opts }))
      const metrics = await page.evaluate(() => {
        const scroller = document.querySelector('.EvIC1a_scrollBody')
        const header = document.querySelector('.EvIC1a_header')
        const btHead = document.querySelector('.bt-head')
        const island = document.querySelector('.bt-island')
        const headerBottom = Math.max(header.getBoundingClientRect().bottom, btHead.getBoundingClientRect().bottom, island?.getBoundingClientRect().bottom ?? 0)
        scroller.scrollTop = 420
        const sticky = document.querySelector('.dq-quest .dq-quest-head').getBoundingClientRect()
        const pill = document.querySelector('.bt-pill, .bt-goal-bar')
        const pillRect = pill.getBoundingClientRect()
        return {
          headerBottom,
          stickyTop: sticky.top,
          scrollerTop: scroller.getBoundingClientRect().top,
          headerPosition: getComputedStyle(header).position,
          headerMinHeight: getComputedStyle(header).minHeight,
          beforeContent: getComputedStyle(header, '::before').content,
          stickyVar: getComputedStyle(document.querySelector('.dq-view')).getPropertyValue('--dq-quest-sticky-top').trim(),
          scrollPaddingTop: getComputedStyle(scroller).paddingTop,
          topbarHit: document.elementFromPoint(pillRect.left + pillRect.width / 2, pillRect.top + pillRect.height / 2)?.closest?.('.bt-pill, .bt-goal-bar') === pill,
        }
      })
      assert.equal(metrics.headerPosition, 'relative', `${item.name}: Quest header is in flow`)
      assert.equal(metrics.headerMinHeight, '0px', `${item.name}: header min-height does not pad the band`)
      assert.equal(metrics.beforeContent, 'none', `${item.name}: header mask is disabled in Quest flow layout`)
      assert.equal(metrics.stickyVar, '0px', `${item.name}: DSH sticky inset is scrollport-relative`)
      assert.equal(metrics.scrollPaddingTop, '0px', `${item.name}: DSH scrollport top padding does not shift sticky`)
      assert.ok(Math.abs(metrics.headerBottom - item.expectHeader) <= 1, `${item.name}: header/island bottom ${metrics.headerBottom} ≈ ${item.expectHeader}`)
      assert.ok(Math.abs(metrics.stickyTop - metrics.headerBottom) <= 0.5, `${item.name}: sticky top ${metrics.stickyTop} equals header bottom ${metrics.headerBottom}`)
      assert.ok(Math.abs(metrics.scrollerTop - metrics.headerBottom) <= 0.5, `${item.name}: scrollport starts at header bottom`)
      assert.equal(metrics.topbarHit, true, `${item.name}: topbar control stays clickable`)
      await page.close()
    }
  } finally {
    await browser.close()
  }
})
