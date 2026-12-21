import { filesTest } from './files.mjs'
import { join } from 'node:path'
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { configureTransfers } from './transfer-settings.mjs'

await filesTest(async ({ p, local, remote, env, start, press }) => {
  const data = randomBytes(8 * 1024 * 1024)
  const name = '断点.bin',
    target = join(remote, name)
  const output = join(local, '下载结果.bin')
  const broken = '断线.bin',
    tamper = '校验.bin',
    pending = '排队.txt'
  writeFileSync(join(local, pending), 'waiting')
  for (const n of [name, broken, tamper]) writeFileSync(join(local, n), data)
  await start()
  // This case deliberately exercises the serial mode and its pending item.
  await configureTransfers(p, { perSession: 1 })
  const slow = async () => env.cmd('slowFiles')
  const pause = async () => {
    await p.waitForFunction(() => document.querySelector('.files progress')?.value > 1024 * 1024)
    await press('暂停传输')
    await p.locator('.task[data-status=paused]').waitFor()
  }
  const again = async (dir) => {
    await env.cmd('fastFiles')
    await env.cmd('offsetReset')
    await press('续传')
    await p.locator('.task[data-status=done]').waitFor({ timeout: 35000 })
    const offsets = (await env.cmd('offsets'))[dir]
    console.log('T43 first ' + dir + ' offset', offsets[0])
    assert.ok(offsets[0] > 0)
    await press('清记录')
  }
  const upload = async (filename) => {
    await slow()
    await p
      .locator('.directory.local')
      .getByRole('button', { name: '上传 ' + filename, exact: true })
      .click()
    await press('开始上传')
  }
  const download = async (file) => {
    await slow()
    await p
      .locator('.directory:not(.local)')
      .getByRole('button', { name: '下载 ' + name, exact: true })
      .click()
    await p.getByPlaceholder('填写完整路径或点击选择').fill(file)
    await press('开始下载')
    await pause()
  }
  const parts = (folder) => readdirSync(folder).filter((n) => n.endsWith('.part'))
  await upload(name)
  await pause()
  assert.ok(!existsSync(target))
  assert.equal(parts(remote).length, 1)
  await p.screenshot({ path: 'test-results/resume-demo.png' })
  await again('write')
  assert.ok(readFileSync(target).equals(data))
  assert.equal(parts(remote).length, 0)
  await download(output)
  assert.ok(!existsSync(output))
  await again('read')
  assert.ok(readFileSync(output).equals(data))
  assert.equal(parts(local).length, 0)

  await upload(tamper)
  await pause()
  const uploadedPart = join(remote, parts(remote)[0])
  const changedPrefix = readFileSync(uploadedPart)
  changedPrefix[0] ^= 255
  writeFileSync(uploadedPart, changedPrefix)
  await env.cmd('fastFiles')
  await press('续传')
  await p.locator('.task[data-status=failed]').filter({ hasText: '校验失败' }).waitFor()
  assert.ok(!existsSync(join(remote, tamper)))
  assert.equal(readFileSync(uploadedPart)[0], changedPrefix[0])
  await press('关闭传输提醒')
  await press('清记录')
  const altered = join(local, '临时损坏.bin')
  await download(altered)
  const temp = join(local, parts(local)[0])
  const bytes = readFileSync(temp)
  bytes[0] ^= 255
  writeFileSync(temp, bytes)
  await press('续传')
  await p.locator('.task[data-status=failed]').filter({ hasText: '校验失败' }).waitFor()
  assert.ok(!existsSync(altered))
  assert.ok(readFileSync(temp).equals(bytes))
  await press('关闭传输提醒')
  await press('清记录')
  const changed = join(local, '已变化.bin')
  await download(changed)
  writeFileSync(target, 'source changed')
  await press('续传')
  await p.locator('.task[data-status=failed]').filter({ hasText: '源文件已变化' }).waitFor()
  assert.ok(!existsSync(changed))
  await press('关闭传输提醒')
  await press('清记录')
  console.log(
    'T43 rejected corrupted upload and download prefixes and changed source without publishing',
  )
  await upload(broken)
  await p.waitForFunction(() => document.querySelector('.files progress')?.value > 2 * 1024 * 1024)
  await p
    .locator('.directory.local')
    .getByRole('button', { name: '上传 ' + pending, exact: true })
    .click()
  await press('加入队列')
  await p.locator('.task[data-status=waiting]').waitFor()
  await env.cmd('drop')
  await p.locator('.files').waitFor({ state: 'detached' })
  await press('关闭传输提醒')
  assert.ok(!existsSync(join(remote, broken)))
  await p.locator('form input[type=password]').fill(env.password)
  await press('登录')
  await again('write')
  assert.ok(readFileSync(join(remote, broken)).equals(data))
  await p.locator('.task[data-status=waiting]').waitFor()
  assert.ok(!existsSync(join(remote, pending)))
  await press('继续队列')
  await p.locator('.task[data-status=done]').filter({ hasText: pending }).waitFor()
  assert.equal(readFileSync(join(remote, pending), 'utf8'), 'waiting')
  console.log('T43 retained pending item remained paused across disconnect and manual resume')
  console.log(
    'T43 pause upload, pause download and disconnect/reconnect in same tab resumed byte-for-byte OK',
  )
})
