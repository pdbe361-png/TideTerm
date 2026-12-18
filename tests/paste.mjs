import assert from 'node:assert/strict'
import { output } from './desktop.mjs'

export async function injectPaste(page, text = 'pwd\npwd') {
  await page.locator('.terminal-host:visible textarea').evaluate((el, t) => {
    const data = new DataTransfer()
    data.setData('text/plain', t)
    el.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  }, text)
}
export async function testPaste(page) {
  const count = () =>
    page
      .locator('.terminal-host:visible .xterm-rows')
      .evaluate((el) => (el.textContent.match(/pwd/g) ?? []).length)
  const before = await count()
  await injectPaste(page)
  await page.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await count(), before)
  await injectPaste(page)
  await page.getByText('确认粘贴', { exact: true }).click()
  await output(page, 'pwd')
  await page.waitForFunction(
    (n) =>
      [...document.querySelectorAll('.terminal-host')].some(
        (el) =>
          el.clientHeight &&
          (el.querySelector('.xterm-rows').textContent.match(/pwd/g) || []).length === n,
      ),
    before + 2,
  )
  const idx = await page
    .locator('.tab')
    .evaluateAll((ts) => ts.findIndex((t) => t.classList.contains('active')))
  await injectPaste(page)
  await page.locator('.tab:not(.active) .tab-label').first().click()
  assert.equal(await page.getByText('确认粘贴', { exact: true }).count(), 0)
  await page.locator('.tab-label').nth(idx).click()
  assert.equal(await count(), before + 2)
}
