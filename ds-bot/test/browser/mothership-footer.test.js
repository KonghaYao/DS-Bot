import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

// The shell's footer is a flex row. The slot itself has no box, so its children
// compete for the full sidebar width (or the much narrower collapsed rail).
const sidebar = readFileSync(new URL('../../src/client/sidebar.js', import.meta.url), 'utf8')
const css = sidebar.match(/^export const RETURN_CSS = `([^`]+)`/m)?.[1]
assert.ok(css)

test('Classic mode keeps Bot return, reconnect and the Mothership account accessible in both sidebar widths', async t => {
  const executablePath = process.env.BROWSER_EXECUTABLE_PATH
  const browser = await chromium.launch({ headless: true, executablePath }).catch(error => {
    if (executablePath || !error.message.includes("doesn't exist")) throw error
    return chromium.launch({ headless: true, channel: 'chrome' })
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  for (const wide of [true, false]) {
    await page.setContent(`<!doctype html><html data-mothership-appearance><style>
      ${css}
      .foot { display:flex }
      .ms-dsh-footer { flex:1; min-width:0; display:flex; flex-direction:column }
      .ms-dsh-footer button, .settings { height:36px; width:100% }
      .account { min-height:56px }
      .bt-mark { width:20px }
    </style>
    <div style="width:${wide ? '264px' : '42px'}"><div class="foot"><div data-slot="sidebar.footer.action" style="display:contents">
      <button class="bt-return"><span class="bt-mark"></span>${wide ? '<span class="bt-return-name">返回 DS Bot</span>' : ''}</button>
      <div class="ms-dsh-footer">
        <button class="reconnect" hidden>${wide ? '重新连接' : '↻'}</button>
        <button class="account">${wide ? 'Test<br>云端工作台' : 'L'}</button>
      </div>
    </div></div><button class="settings">${wide ? '设置' : '⚙'}</button></div></html>`)
    for (const offline of [false, true, false]) {
      await page.locator('.reconnect').evaluate((el, visible) => { el.hidden = !visible }, offline)
      const foot = await page.locator('.foot').boundingBox()
      const rows = await page.locator('button:visible').all()
      assert.equal(rows.length, offline ? 4 : 3)
      let bottom = foot.y
      for (const row of rows) {
        const box = await row.boundingBox()
        assert.ok(box.y >= bottom, 'footer rows do not overlap')
        assert.equal(box.x, foot.x)
        assert.equal(box.width, foot.width)
        await row.click({ trial: true, timeout: 2000 })
        bottom = box.y + box.height
      }
    }
    await page.evaluate(() => document.documentElement.removeAttribute('data-mothership-appearance'))
    assert.equal(await page.locator('.foot').evaluate(el => getComputedStyle(el).flexDirection), 'row')
    await page.evaluate(() => document.documentElement.setAttribute('data-mothership-appearance', ''))
    await page.locator('.bt-return').evaluate(el => el.remove())
    assert.equal(await page.locator('.foot').evaluate(el => getComputedStyle(el).flexDirection), 'row')
  }
})
