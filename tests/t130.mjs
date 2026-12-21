import { filesTest } from './files.mjs'
import { join } from 'node:path'
import { mkdirSync, writeFileSync, truncateSync, symlinkSync, existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
await filesTest(async ({ p, start, local, remote, press }) => {
  const dir = join(local, 'list')
  mkdirSync(dir)
  for (let i = 0; i < 10000; i += 40)
    await Promise.all(
      Array.from({ length: 40 }, (_, j) => writeFile(join(dir, 'small-' + (i + j)), String(i + j))),
    )
  mkdirSync(join(local, 'conflict'))
  writeFileSync(join(remote, 'conflict'), 'keep')
  symlinkSync(dir, join(local, 'skip'), 'junction')
  writeFileSync(join(remote, 'extra.bin'), 'extra')
  const large = join(local, 'sparse.bin')
  writeFileSync(large, '')
  truncateSync(large, 513 * 1024 * 1024)
  await start()
  await press('目录同步')
  const box = p.locator('.compare')
  await press('比较目录')
  await press('取消比较')
  await box.getByText('已取消', { exact: true }).waitFor()
  assert.equal(await box.locator('[data-kind]').count(), 0)
  const started = Date.now()
  await press('比较目录')
  await box.getByText(/已比较 [1-9]/).waitFor({ timeout: 90000 })
  await box.getByText(/待传输 10002 项/).waitFor({ timeout: 120000 })
  assert.equal(await box.locator('[data-kind]').count(), 100)
  assert.equal(await box.locator('[data-kind=skip]').count(), 2)
  await press('下一页')
  await box.getByText(/差异 2 \/ 101 页/).waitFor()
  await press('上一页')
  await press('删除远程 extra.bin')
  await press('保留文件')
  assert.ok(existsSync(join(remote, 'extra.bin')))
  await box.getByRole('button', { name: '传输差异项', exact: true }).waitFor()
  console.log(
    'T130 cancel, 10000 entries + 513 MiB SHA256, pages, link & type collision skipped, delete declined OK',
    Date.now() - started,
    'ms',
  )
})
