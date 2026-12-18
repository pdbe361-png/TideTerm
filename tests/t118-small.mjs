import { filesTest } from './files.mjs'
import { writeFileSync, readFileSync, mkdirSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
const run = async (index) =>
  filesTest(async ({ p, start, press, local, remote }) => {
    const dirs = Array.from({ length: 5 }, (_, i) => 'bucket-' + index + '-' + i)
    for (const dir of dirs) {
      mkdirSync(join(local, dir))
      for (let i = 0; i < 500; i++) writeFileSync(join(local, dir, i + '.txt'), dir + ' 文件 ' + i)
    }
    await start()
    for (const dir of dirs) {
      await p.getByLabel('选择本地 ' + dir).check()
      await press('上传所选')
      await press('确认加入队列')
      await p.waitForFunction(
        () =>
          document.querySelector('.task[data-status=failed]') ||
          document.querySelectorAll('.task[data-status=done]').length === 501,
        undefined,
        { timeout: 600000 },
      )
      assert.equal(await p.locator('.task[data-status=failed]').count(), 0)
      assert.equal(readdirSync(join(remote, dir)).length, 500)
      for (let i = 0; i < 500; i++)
        assert.equal(readFileSync(join(remote, dir, i + '.txt'), 'utf8'), dir + ' 文件 ' + i)
      await press('清记录')
      console.log('T118', dir, 500, 'uploaded and checked')
    }
  })
const results = await Promise.allSettled([0, 1, 2, 3].map(run))
for (const r of results) if (r.status === 'rejected') throw r.reason
console.log('T118 10000 small files, four isolated sessions, 20 batches, exact contents OK')
