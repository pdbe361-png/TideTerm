import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'
await desktop(async function across(p) {
  for (const label of ['Blue 云端', 'blue 本机', '其他']) {
    if (label !== 'Blue 云端') await click(p, '新建回显标签')
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.insertText(label)
    await output(p, label)
  }
  await p.keyboard.press('Control+Shift+f')
  const field = p.getByPlaceholder('查找终端内容')
  await field.fill('Blue')
  await click(p, '跨标签查找')
  await p.getByText(/2 个匹配标签/).waitFor()
  await click(p, '区分大小写')
  assert.equal(await p.locator('.found-tabs').count(), 0)
  await click(p, '跨标签查找')
  await p.getByText(/1 个匹配标签/).waitFor()
  await p.locator('.found-tabs button').click()
  await output(p, 'Blue 云端')
  await p.getByLabel('查找结果').filter({ hasText: '1 / 1' }).waitFor()
  assert.equal(await field.inputValue(), 'Blue')
  await click(p, '跨标签查找')
  await field.fill('other')
  assert.equal(await p.locator('.found-tabs').count(), 0)
  console.log('T71 across tabs, case-sensitive, selected tab match and query cancellation OK')
})
