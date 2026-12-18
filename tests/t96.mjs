import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'
await desktop(async function advancedSearch(p) {
  for (const label of ['Blue 云端 A.B', 'bluebird 云端 AxB', 'unrelated ' + 'a'.repeat(60) + '!']) {
    if (!label.startsWith('Blue')) await click(p, '新建回显标签')
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.insertText(label)
    await output(p, label.slice(0, 8))
  }
  await p.keyboard.press('Control+Shift+f')
  const field = p.getByPlaceholder('查找终端内容')
  const search = async (text) => {
    await field.fill(text)
    await click(p, '跨标签查找')
  }
  const result = p.locator('.found-tabs')
  await click(p, '整词匹配')
  await search('Blue')
  await result.getByText(/1 个匹配标签/).waitFor()
  await search('A.B')
  await result.getByText(/1 个匹配标签/).waitFor()
  await click(p, '正则表达式')
  await search('[')
  await result.getByText(/正则表达式无效/).waitFor()
  await click(p, '整词匹配')
  await search('(a+)+$')
  await result.getByText(/超时/).waitFor()
  await search('(aa+)+$')
  await field.fill('Blue')
  assert.equal(await result.count(), 0)
  await search('Blue\\s+云端')
  await result.getByText(/1 个匹配标签/).waitFor()
  await result.locator('button').click()
  await output(p, 'Blue 云端')
  await p.getByLabel('查找结果').filter({ hasText: '1 / 1' }).waitFor()
  console.log('T96 literal word, Unicode regexp, invalid, timeout, cancellation and jump OK')
})
