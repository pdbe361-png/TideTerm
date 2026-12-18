import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { writeFileSync, unlinkSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, login } from './fixture.mjs'
import { desktop, output, tasks } from './desktop.mjs'
import { center, ipc, back } from './ops.mjs'

const master = 'fixture-only-master-168'
const socket = createServer()
const childPort = await new Promise((resolve) =>
  socket.listen(0, '127.0.0.1', () => resolve(socket.address().port)),
)
await new Promise((resolve) => socket.close(resolve))
const lock = (page) => page.getByRole('dialog', { name: 'TideTerm 已锁定' })
async function unlock(page, password = master) {
  await lock(page).getByLabel('主密码', { exact: true }).fill(password)
  await lock(page).getByRole('button', { name: '解锁', exact: true }).click()
  if (password === master) await lock(page).waitFor({ state: 'hidden', timeout: 15000 })
}
let directory
await fixture(async (env) => {
  await env.cmd('native')
  await desktop(
    async function applicationLock168(page, root) {
      directory = root
      await login(page, env, 'password', true, false, true, '锁定测试连接')
      const [profile] = await ipc(page, 'profiles')
      await center(page, '应用锁定')
      await page.getByLabel('启用主密码').check()
      await page.getByLabel('设置主密码', { exact: true }).fill(master)
      await page.getByLabel('确认新主密码', { exact: true }).fill(master)
      await page.getByRole('button', { name: '保存安全设置' }).click()
      await page
        .getByRole('status')
        .filter({ hasText: '安全设置已保存' })
        .waitFor({ timeout: 15000 })
      assert.equal((await ipc(page, 'security_status')).enabled, true)
      await back(page)

      const pid = await ipc(page, 'open_window', { id: profile.id })
      let browser, child
      try {
        for (let i = 0; i < 80 && !browser; i++) {
          try {
            browser = await chromium.connectOverCDP('http://127.0.0.1:' + childPort, {
              timeout: 1000,
            })
          } catch {
            await delay(150)
          }
        }
        assert.ok(browser)
        const ctx = browser.contexts()[0]
        child = ctx.pages()[0] ?? (await ctx.waitForEvent('page'))
        await lock(child).waitFor()
        assert.equal(
          await child.locator('.shell').count(),
          0,
          'protected startup must not mount terminal',
        )
        await assert.rejects(ipc(child, 'profiles'), /locked/)
        await unlock(child)
        await child.locator('.dormant').getByText('锁定测试连接').waitFor()

        await page.getByLabel('锁定应用', { exact: true }).click()
        await lock(page).waitFor()
        await lock(child).waitFor({ timeout: 6000 })
        assert.equal(await page.locator('.shell').isVisible(), false)
        await tasks(page, 2)
        await assert.rejects(ipc(page, 'profiles'), /locked/)
        await assert.rejects(ipc(page, 'open_window', { id: profile.id }), /locked/)
        await assert.rejects(ipc(child, 'profiles'), /locked/)
        assert.equal((await env.cmd('stats')).active, 1)
        await unlock(page, 'incorrect-master')
        await lock(page).getByRole('alert').waitFor({ timeout: 15000 })
        await unlock(page)
        await lock(child).waitFor()
        await tasks(page, 2)
        await output(page, 'TEST password READY')
        await unlock(child)

        writeFileSync(join(root, 'simulate-away'), '')
        await lock(page).waitFor({ timeout: 6000 })
        await lock(child).waitFor({ timeout: 6000 })
        unlinkSync(join(root, 'simulate-away'))
        await unlock(page)
        await child.locator('.app-lock').getByRole('button', { name: '退出应用' }).click()
        await child
          .locator('.app-lock')
          .getByRole('button', { name: '确认退出' })
          .click()
          .catch(() => {})
        for (let i = 0; i < 60 && !child.isClosed(); i++) await delay(100)
        assert.ok(child.isClosed())
        await tasks(page, 2)
      } finally {
        if (child && !child.isClosed()) {
          try {
            await child.evaluate(() =>
              window.__TAURI_INTERNALS__.invoke('plugin:window|destroy', { label: 'main' }),
            )
          } catch {}
        }
        await browser?.close().catch(() => {})
        try {
          process.kill(pid)
        } catch {}
      }
    },
    { childPort, graceful: true },
  )
})
await desktop(
  async function restartLock168(page) {
    assert.equal(await page.locator('.shell').count(), 0)
    await assert.rejects(ipc(page, 'profiles'), /locked/)
    await unlock(page)
    await page.locator('.shell').waitFor()
    assert.equal((await ipc(page, 'profiles')).length, 1)
    await center(page, '应用锁定')
    await page.getByLabel('启用主密码').uncheck()
    await page.getByLabel('当前主密码').fill(master)
    await page.getByRole('button', { name: '保存安全设置' }).click()
    await page.getByRole('status').filter({ hasText: '安全设置已保存' }).waitFor({ timeout: 15000 })
    assert.equal((await ipc(page, 'security_status')).enabled, false)
    await back(page)
  },
  { directory, lockedStart: true, graceful: true },
)
console.log(
  'T168 salted master password, startup gate, shared-window lock, live SSH continuity, wrong password, simulated away, disable/restart OK',
)
