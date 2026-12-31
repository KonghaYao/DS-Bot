import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright-core'
import { CONVERSATION_CSS } from '../../src/client/styles.js'

test('a prefilled composer keeps its last line through IME preedit, cancellation and commit', async t => {
  const executablePath = process.env.BROWSER_EXECUTABLE_PATH
  const browser = await chromium.launch({ headless: true, executablePath }).catch(error => {
    if (executablePath || !error.message.includes("doesn't exist")) throw error
    return chromium.launch({ headless: true, channel: 'chrome' })
  })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent(`<!doctype html><style>
    ${CONVERSATION_CSS}
    [data-bt-composer] { position:fixed; bottom:0; width:340px }
    [data-bt-composer-input] { white-space:pre-wrap; line-height:24px; width:100% }
    p { margin:0 }
  </style><div data-bt-composer><div data-bt-composer-input contenteditable="true"><p><span data-lexical-text="true"></span></p></div></div>`)
  const input = page.locator('[data-bt-composer-input]')
  const draft = '运行 Lightflow 工作流\n请补充参数。\n\n'
  await input.evaluate((el, text) => {
    const span = el.querySelector('span')
    // Lexical places a temporary zero-width space at the caret during IME input.
    span.textContent = text
    el.addEventListener('compositionstart', () => {
      span.firstChild.appendData('\u200b')
      window.getSelection().collapse(span.firstChild, text.length)
    })
    el.addEventListener('compositionend', () => {
      if (span.firstChild.data.endsWith('\u200b')) span.firstChild.deleteData(span.firstChild.length - 1, 1)
    })
    el.focus()
    window.getSelection().collapse(span.firstChild, text.length)
  }, draft)
  const bounds = await input.boundingBox()
  assert.equal(bounds.height, 4 * 24)
  const session = await page.context().newCDPSession(page)
  for (const text of ['n', 'ni', '', 'ni']) {
    await session.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    assert.deepEqual(await input.boundingBox(), bounds, 'position and height stay fixed during composition')
  }
  await session.send('Input.insertText', { text: '你' })
  assert.deepEqual(await input.boundingBox(), bounds)
  assert.equal(await input.textContent(), draft + '你')

  // A native line break already has a managed BR. Do not give it two rows.
  await input.evaluate(el => { el.innerHTML = '<p><span data-lexical-text="true">你好</span><br><br data-lexical-managed-linebreak="true"></p>' })
  assert.equal((await input.boundingBox()).height, 2 * 24)
  await input.evaluate(el => { el.innerHTML = '<p><span data-lexical-text="true">你好</span></p>' })
  assert.equal((await input.boundingBox()).height, 24)
})
