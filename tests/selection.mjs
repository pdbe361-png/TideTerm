import { desktop, output } from './desktop.mjs'
import { center, click } from './ops.mjs'
import assert from 'node:assert/strict'

await desktop(async function selection(p) {
  await output(p, '中文回显')
  await p.locator('.xterm-screen').click()
  await p.keyboard.insertText('unselected-text')
  await p.keyboard.press('Enter')
  await p.keyboard.insertText('connection refused')
  await output(p, 'connection refused')
  const row = await p
    .locator('.xterm-rows > div')
    .filter({ hasText: 'connection refused' })
    .boundingBox()
  await p.mouse.move(row.x + 1, row.y + row.height / 2)
  await p.mouse.down()
  await p.mouse.move(row.x + 270, row.y + row.height / 2, { steps: 8 })
  await p.mouse.up()
  await center(p, '日志分析')
  await click(p, '读取终端')
  await p
    .getByText(/终端选区/)
    .first()
    .waitFor()
  assert.equal(await p.locator('.log-row').count(), 1)
  assert.match(await p.locator('.log-row').innerText(), /connection refused/)
  await click(p, 'AI 辅助')
  await p.getByLabel('仅本次启用').check()
  await click(p, '读取终端选区')
  const text = await p.getByLabel('错误信息').inputValue()
  assert.ok(text.includes('connection refused') && !text.includes('unselected-text'))
  await click(p, '本地分析')
  await p.getByText('连接被拒绝', { exact: true }).waitFor()
  console.log(
    'Selection only, other terminal lines excluded from both logs and offline diagnosis OK',
  )
})
