import { filesTest } from './files.mjs'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await filesTest(async ({ p, start, local, remote, press }) => {
  const data = Buffer.alloc(384 * 1024, 38)
  for (const name of ['rate.bin', 'cancel.bin']) writeFileSync(join(local, name), data)
  await start()
  await press('传输中心')
  await p.getByLabel('单任务限速').fill('128')
  await press('应用限速')
  await p.getByText('128 KiB/s', { exact: true }).waitFor()
  await press('关闭传输中心')
  const send = async (name) => {
    await p
      .locator('.directory.local')
      .getByRole('button', { name: '上传 ' + name, exact: true })
      .click()
    await press('开始上传')
    await p.waitForFunction(() => document.querySelector('.files progress')?.value > 0)
  }
  const t = Date.now()
  await send('rate.bin')
  await p.locator('.tab-label').first().click()
  await press('传输中心')
  await press('暂停')
  await p.locator('article[data-state=paused]').waitFor()
  assert.ok(!existsSync(join(remote, 'rate.bin')))
  await press('继续')
  await p.locator('article[data-state=running]').waitFor()
  await p.screenshot({ path: 'test-results/v8-center.png' })
  await p.locator('article[data-state=done]').waitFor()
  assert.ok(Date.now() - t >= 2900)
  assert.ok(readFileSync(join(remote, 'rate.bin')).equals(data))
  await press('定位会话')
  await send('cancel.bin')
  await press('传输中心')
  await press('取消任务')
  await p.locator('article[data-state=cancelled]').waitFor()
  assert.ok(!existsSync(join(remote, 'cancel.bin')))
  console.log(
    'T108 rate limit 384 KiB at 128 KiB/s, background pause, resume, locate and cancel OK',
  )
})
