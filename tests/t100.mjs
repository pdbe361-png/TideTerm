import { filesTest } from './files.mjs'
import { mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await filesTest(async ({ p, start, press, remote, local }) => {
  mkdirSync(join(remote, '历史目录'))
  for (const base of [local, remote])
    for (const name of ['.invisible', 'b-log', 'a-log'])
      writeFileSync(join(base, name), name === 'b-log' ? '12345' : 'a')
  await start()
  for (const side of ['本地', '远程']) {
    const pane = p.locator(side === '本地' ? '.directory.local' : '.directory:not(.local)')
    assert.equal(await pane.getByTitle('.invisible').count(), 0)
    await p.getByLabel('显示' + side + '隐藏文件').check()
    await pane.getByTitle('.invisible').waitFor()
    await p.getByLabel(side + '排序').selectOption('size')
    await p.getByLabel(side + '文件筛选').fill('-log')
    await p.getByLabel('全选' + side + '文件').check()
    assert.equal(await pane.locator('.entries input:checked').count(), 2)
    assert.match(await pane.locator('.row').first().innerText(), /b-log/)
    await p.getByLabel(side + '文件筛选').fill('a-log')
    assert.equal(await pane.locator('.entries input:checked').count(), 1)
    await p.getByLabel(side + '文件筛选').fill('')
  }
  await press('历史目录')
  const at = (path) =>
    p.waitForFunction((v) => document.querySelector('input[aria-label=远程目录]').value === v, path)
  await at('/历史目录')
  await press('收藏当前目录')
  await press('关闭文件面板')
  await press('远程文件')
  await at('/历史目录')
  assert.equal(await p.getByLabel('收藏当前目录').getAttribute('aria-pressed'), 'true')
  await press('关闭文件面板')
  renameSync(join(remote, '历史目录'), join(remote, '改名目录'))
  await press('远程文件')
  await at('/')
  console.log(
    'T100 both panels sorting, hidden, filtered selection, favorite, restore and missing folder fallback OK',
  )
})
