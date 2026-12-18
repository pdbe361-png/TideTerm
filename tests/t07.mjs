import { desktop, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { testPaste } from './paste.mjs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'

const digest = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
await fixture(async (env) =>
  desktop(async function transfer(page) {
    const name = '中文 数据包.bin'
    const local = join(env.root, name),
      remoteDir = join(env.root, 'remote', '资料'),
      remote = join(remoteDir, name)
    const out = join(env.root, '下载.bin')
    const content = Buffer.alloc(100 * 1024 * 1024, 57)
    for (let i = 0; i < content.length; i += 4096) content.writeUInt32LE(i, i)
    writeFileSync(local, content)
    const sha = digest(local)
    const click = (s) => page.getByRole('button', { name: s, exact: true }).click()
    const status = (s) =>
      page.locator('.files [role=status]').filter({ hasText: s }).waitFor({ timeout: 120000 })
    const dir = async () => {
      await click('远程文件')
      await click('资料')
      await page.locator('.files input[aria-label=远程目录]').evaluate((el) => el.blur())
      await page.waitForFunction(() =>
        document.querySelector('.files input[aria-label=远程目录]').value.includes('资料'),
      )
    }
    const start = async (upload = true) => {
      if (upload) await click('上传文件')
      else await page.locator('.files').getByTitle(name, { exact: true }).click()
      await page.getByPlaceholder('填写完整路径或点击选择').fill(upload ? local : out)
      await click(upload ? '开始上传' : '开始下载')
    }
    const progress = () =>
      page.waitForFunction(() => document.querySelector('.files progress')?.value > 0)
    const parts = () => readdirSync(remoteDir).filter((n) => n.endsWith('.part')).length
    await login(page, env, 'password', true)
    await dir()
    await start()
    await progress()
    await page.locator('.tab.active .tiny').click()
    await page.getByText('文件正在传输，关闭会中断传输。').waitFor()
    await page.keyboard.press('Escape')
    await click('关闭文件面板')
    await page.getByText('文件传输中，请等待完成或先取消传输').waitFor()
    await click('取消传输')
    await status('已取消')
    assert.equal(existsSync(remote), false)
    assert.equal(parts(), 1)
    await page
      .locator('.transfer-alert')
      .getByText(/\.part/)
      .waitFor()
    await click('关闭传输提醒')
    console.log('T07 cancelled, only a .part file left')
    await start()
    await progress()
    await env.cmd('drop')
    await page.locator('.files').waitFor({ state: 'detached' })
    assert.equal(existsSync(remote), false)
    assert.equal(parts(), 2)
    await page
      .locator('.transfer-alert')
      .getByText(/\.part/)
      .waitFor()
    await click('关闭传输提醒')
    await page.locator('.tab.active .tiny').click()
    await click('确认关闭标签')
    await tasks(page, 1)
    await login(page, env)
    await dir()
    console.log('T07 disconnected, no truncated destination. Retrying upload')
    await start()
    await status('上传完成')
    await testPaste(page)
    assert.equal((await env.cmd('stats')).paste_ok, true)
    console.log('T05b upload then multi-line paste OK')
    assert.equal(digest(remote), sha)
    writeFileSync(local, 'do not overwrite')
    await start()
    await page.getByText('目标文件已存在', { exact: true }).waitFor()
    await click('取消')
    assert.equal(digest(remote), sha)
    writeFileSync(out, 'keep')
    await start(false)
    await click('取消')
    assert.equal(readFileSync(out, 'utf8'), 'keep')
    await start(false)
    await click('确认覆盖')
    await status('下载完成')
    assert.equal(digest(out), sha)
    assert.equal(parts(), 2)
    console.log('T07 round trip 100 MiB, conflicts, SHA256', sha)
  }),
)
