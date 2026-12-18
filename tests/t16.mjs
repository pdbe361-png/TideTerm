import { desktop, output } from './desktop.mjs'
import assert from 'node:assert/strict'
await desktop(async function highlight(p) {
  await output(p, '中文回显')
  await p.locator('.xterm-screen').click()
  await p.keyboard.insertText('日志 ERROR 警告 SUCCESS')
  await output(p, '日志 ERROR 警告 SUCCESS')
  assert.equal(await p.locator('[data-match]').count(), 0)
  const toggle = p.getByLabel('日志高亮')
  await toggle.click()
  for (const kind of ['error', 'warn', 'good'])
    await p
      .locator('[data-match=' + kind + ']')
      .first()
      .waitFor({ state: 'attached' })
  const r = await p
    .locator('[data-match]')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x))
  assert.ok(new Set(r).size === 3)
  await toggle.click()
  await p.locator('[data-match]').first().waitFor({ state: 'detached' })
  await output(p, '日志 ERROR 警告 SUCCESS')
  console.log('T16 Chinese and English status matches, distinct cells, cleanup OK')
})
