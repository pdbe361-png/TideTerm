import { filesTest, pathTo } from './files.mjs'
import { ipc } from './ops.mjs'
import { join } from 'node:path'
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
await filesTest(async ({ p, local, remote, start, press, env }) => {
  const files = ['A 中文.txt', 'B.bin', 'C.txt']
  const dest = join(env.root, '下载位置')
  mkdirSync(dest)
  files.forEach((n, i) => writeFileSync(join(local, n), Buffer.alloc(i * 4000, 31 + i)))
  writeFileSync(join(remote, files[1]), 'existing')
  await start()
  const preview = p.getByRole('dialog', { name: '批量传输预览' })
  const ready = async (n) =>
    p.waitForFunction((n) => document.querySelectorAll('.manifest>div').length === n, n)
  const waitDone = (n) =>
    p.waitForFunction((n) => document.querySelectorAll('.task[data-status=done]').length === n, n)
  await p.getByLabel('全选本地文件').check()
  await press('上传所选')
  await ready(3)
  assert.match(await preview.innerText(), /3 个文件/)
  await press('取消')
  assert.equal(await p.locator('.task').count(), 0)
  assert.ok(!existsSync(join(remote, files[0])))
  await press('上传所选')
  await ready(3)
  await press('确认加入队列')
  await p.getByText('目标文件已存在', { exact: true }).waitFor()
  await press('取消')
  await waitDone(2)
  assert.equal(readFileSync(join(remote, files[1]), 'utf8'), 'existing')
  assert.equal(await p.locator('.task[data-status=cancelled]').count(), 1)
  await p.locator('.task[data-status=cancelled]').getByText('重试').click()
  await p.getByText('目标文件已存在', { exact: true }).waitFor()
  await press('确认覆盖')
  await waitDone(3)
  await press('清记录')
  await pathTo(p, '本地', dest)
  await press('刷新目录')
  for (const name of files) await p.getByLabel('选择远程 ' + name, { exact: true }).check()
  await press('下载所选')
  await ready(3)
  await press('确认加入队列')
  await waitDone(3)
  files.forEach((n) => assert.ok(readFileSync(join(dest, n)).equals(readFileSync(join(local, n)))))
  await p.screenshot({ path: 'test-results/files-demo.png' })
  assert.equal((await env.cmd('stats')).active, 1)
  assert.equal((await ipc(p, 'profiles')).length, 1)
  console.log(
    'T41 preview cancel, 3 uploads, skip, retry with explicit overwrite, 3 downloads, empty/Unicode/binary roundtrip OK',
  )
})
