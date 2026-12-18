import { filesTest, pathTo } from './files.mjs'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await filesTest(async ({ p, local, remote, start, press }) => {
  mkdirSync(join(local, '本地子目录'))
  writeFileSync(join(local, '本地子目录', '样本.txt'), '本地中文')
  await start()
  const home = p.getByLabel('本地目录', { exact: true })
  const server = p.getByLabel('远程目录', { exact: true })
  await press('本地子目录')
  await p.getByTitle('样本.txt', { exact: true }).waitFor()
  assert.equal(await server.inputValue(), '/')
  await press('资料')
  await p.waitForFunction(() => document.querySelector('[aria-label=远程目录]').value === '/资料')
  assert.equal(await home.inputValue(), join(local, '本地子目录'))
  await pathTo(p, '本地', join(local, 'missing'))
  assert.equal(await home.inputValue(), join(local, '本地子目录'))
  await p.getByText(/无法打开本地目录/).waitFor()
  await press('刷新本地目录')
  await press('样本.txt')
  await press('开始上传')
  await p.locator('.files [role=status]').filter({ hasText: '上传完成' }).waitFor()
  assert.equal(readFileSync(join(remote, '资料', '样本.txt'), 'utf8'), '本地中文')
  await press('本地上级目录')
  await p.locator('.directory.local .entries').getByRole('button', { name: '本地子目录', exact:true }).waitFor()
  assert.equal(await home.inputValue(), local)
  await press('上级目录')
  await p.getByRole('button', { name: '资料', exact: true }).waitFor()
  assert.equal(await server.inputValue(), '/')
  await press('双栏文件管理')
  assert.equal(await home.count(), 0)
  console.log(
    'T39 dual navigation, invalid directory rollback, single upload and return to compact panel OK',
  )
})
