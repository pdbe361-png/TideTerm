import { filesTest } from './files.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
await filesTest(async ({ p, local, remote, env, start, press }) => {
  const names = ['large.bin', '取消.txt', '继续.txt']
  const content = Buffer.alloc(12 * 1024 * 1024, 37)
  names.forEach((n, i) => writeFileSync(join(local, n), i ? n : content))
  await start()
  await env.cmd('slowFiles')
  const add = async (name, label = '加入队列') => {
    await p
      .locator('.directory.local')
      .getByRole('button', { name: '上传 ' + name, exact: true })
      .click()
    await press(label)
  }
  await add(names[0], '开始上传')
  await p.waitForFunction(() => document.querySelector('.files progress')?.value > 0)
  await press('暂停队列')
  await add(names[1])
  await add(names[2])
  assert.equal(await p.locator('.task[data-status=waiting]').count(), 2)
  await p.locator('.task').filter({ hasText: names[1] }).getByText('取消排队').click()
  await press('取消传输')
  await p.waitForFunction(
    () => document.querySelectorAll('.task[data-status=cancelled]').length === 2,
  )
  await press('关闭传输提醒')
  assert.ok(names.every((n) => !existsSync(join(remote, n))))
  await env.cmd('fastFiles')
  await press('继续队列')
  await p.locator('.task[data-status=done]').filter({ hasText: names[2] }).waitFor()
  assert.equal(readFileSync(join(remote, names[2]), 'utf8'), names[2])
  await p.locator('.task').filter({ hasText: names[0] }).getByText('重试').click()
  await p
    .locator('.task[data-status=done]')
    .filter({ hasText: names[0] })
    .waitFor({ timeout: 30000 })
  assert.ok(readFileSync(join(remote, names[0])).equals(content))
  assert.ok(!existsSync(join(remote, names[1])))
  await press('清记录')
  assert.equal(await p.locator('.task').count(), 0)
  console.log(
    'T40 serial queue, pause after active, cancel pending and active, continue, retry from start, clear OK',
  )
})
