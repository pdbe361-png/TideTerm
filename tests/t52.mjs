import { desktop, output } from './desktop.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
let directory
const open = (p) => p.keyboard.press('Control+Shift+h')
const opt = (p) => p.getByLabel('在此目标保存命令历史')
const rows = (p) => p.locator('.journal .row')
await desktop(async function enable(p, root) {
  directory = root
  await output(p, '中文回显')
  await open(p)
  assert.equal(await opt(p).isChecked(), false)
  await opt(p).check()
  await p.getByLabel('历史保留期限').selectOption('30')
  await click(p, '确认期限')
  await p.waitForFunction(() => document.querySelector('[aria-label=历史保留期限]').value === '30')
  await click(p, '关闭历史管理')
  await click(p, '命令栏')
  const input = p.getByLabel('命令输入')
  for (const text of ['pwd', 'pwd', 'uname', 'echo --token test']) {
    await input.fill(text)
    await input.press('Enter')
    await output(p, text)
  }
  await click(p, '命令历史管理')
  await rows(p).first().waitFor()
  assert.equal(await rows(p).count(), 2)
  assert.match(await rows(p).first().innerText(), /uname/)
  await click(p, '按频率排序')
  assert.match(await rows(p).first().innerText(), /pwd[\s\S]+2 次/)
  await rows(p).first().getByLabel('收藏命令').click()
  await p.getByLabel('取消收藏命令').waitFor()
  await rows(p).first().getByLabel('备注分类').click()
  await p.locator('.journal form input').first().fill('日常')
  await p.locator('.journal form input').last().fill('查看当前目录')
  await click(p, '保存备注')
  await p.getByText('日常 · 查看当前目录').waitFor()
  await p.screenshot({ path: 'test-results/journal.png' })
  console.log('T53 frequency, recent first, opt in and sensitive input OK')
})
await desktop(
  async function persistedHistory(p) {
    await output(p, '中文回显')
    await click(p, '命令历史管理')
    assert.equal(await opt(p).isChecked(), true)
    assert.equal(await p.getByLabel('历史保留期限').inputValue(), '30')
    await click(p, '清理全部目标')
    await click(p, '取消')
    console.log('T72 period persisted, clear all cancellation OK')
    await click(p, '仅收藏')
    await p.getByPlaceholder('搜索命令、备注或分类').fill('目录')
    await p.getByLabel('历史分类').selectOption('日常')
    assert.equal(await rows(p).count(), 1)
    assert.match(await rows(p).innerText(), /2 次/)
    await click(p, '填入')
    assert.equal(await p.getByLabel('命令输入').inputValue(), 'pwd')
    assert.doesNotMatch(await p.locator('.xterm-rows').innerText(), /pwd/)
    await open(p)
    await click(p, '取消收藏命令')
    await p.locator('.journal .star').waitFor({ state: 'detached' })
    await rows(p).first().getByLabel('删除历史').click()
    await p.waitForFunction(() => document.querySelectorAll('.journal .row').length === 1)
    await opt(p).uncheck()
    await click(p, '清空当前目标历史')
    await click(p, '确认清空')
    await rows(p).first().waitFor({ state: 'detached' })
    assert.equal(
      (await ipc(p, 'journal', { scope: 'echo', request: { op: 'read' } })).entries.length,
      0,
    )
    console.log('T52 T58 restart, recall without execution, notes, filters, star and deletion OK')
  },
  { directory },
)
