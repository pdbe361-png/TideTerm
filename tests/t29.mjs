import { desktop, output } from './desktop.mjs'
import { center, click, back } from './ops.mjs'
import assert from 'node:assert/strict'
await desktop(async function analysis(p) {
  await output(p, '中文回显')
  await p.locator('.xterm-screen').click()
  // The initial echo prompt and subsequent prompts have different glyphs.
  await p.keyboard.press('Enter')
  for (const text of [
    'ERROR db-77 <b>down</b>',
    '警告 cache',
    'ERROR db-77 <b>down</b>',
    'SUCCESS healthy',
  ]) {
    await p.keyboard.insertText(text)
    await p.keyboard.press('Enter')
  }
  await output(p, 'SUCCESS healthy')
  const press = (n) => click(p, n)
  await center(p, '日志分析')
  assert.equal(await p.locator('.log-row').count(), 0)
  await press('读取终端')
  await press('错误日志')
  const lines = p.locator('.log-row')
  assert.equal(await lines.count(), 2)
  assert.equal(await lines.locator('code b').count(), 0)
  await p.getByLabel('仅看重复内容').check()
  assert.equal(await lines.count(), 1)
  assert.match(await lines.innerText(), /×2/)
  await p.getByLabel('仅看重复内容').uncheck()
  await press('全部日志')
  await p.getByPlaceholder('搜索当前日志').fill('CACHE')
  assert.equal(await lines.count(), 1)
  assert.match(await lines.innerText(), /警告/)
  await p.getByPlaceholder('搜索当前日志').fill('')
  await press('成功日志')
  assert.equal(await lines.count(), 1)
  await press('清除快照')
  assert.equal(await lines.count(), 0)
  await back(p)
  await center(p, '日志分析')
  assert.equal(await lines.count(), 0)
  console.log(
    'T29 real xterm snapshot, severity, repeated lines, literal markup, search and cleanup OK',
  )
})
