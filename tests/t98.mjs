import { chromium } from 'playwright-core'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { fixture, login } from './fixture.mjs'
import { desktop, requestNativeClose, output, tasks } from './desktop.mjs'
import { ipc, click } from './ops.mjs'
import assert from 'node:assert/strict'
const socket = createServer()
const childPort = await new Promise((resolve) =>
  socket.listen(0, '127.0.0.1', () => resolve(socket.address().port)),
)
await new Promise((resolve) => socket.close(resolve))
await fixture(async (env) => {
  await env.cmd('native')
  await desktop(
    async function twoWindows(p, root, app) {
      await login(p, env, 'password', true, false, true, '双窗目标')
      const [original] = await ipc(p, 'profiles')
      // Both windows use independent terminal state and the same durable layout.
      await p.getByRole('separator', { name: '调整侧栏尺寸' }).press('ArrowRight')
      await click(p, '命令历史管理')
      await p.getByLabel('命令历史停靠位置').selectOption('bottom')
      await p.waitForFunction(async () => {
        const state = await window.__TAURI_INTERNALS__.invoke('workspace_preferences')
        return state.sidebarWidth === 251 && state.history.side === 'bottom' && state.history.open
      })
      await click(p, '标签管理')
      await p.getByRole('button', { name: /在独立窗口打开离线副本/ }).waitFor()
      await click(p, '关闭标签管理')
      await assert.rejects(ipc(p, 'open_window', { id: randomUUID() }))
      const pid = await ipc(p, 'open_window', { id: original.id })
      assert.ok(pid && pid !== app.pid)
      let browser,
        child,
        closed = false
      try {
        for (let i = 0; i < 70 && !browser; i++) {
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
        child = ctx.pages()[0] ?? (await ctx.waitForEvent('page', { timeout: 8000 }))
        child.setDefaultTimeout(8500)
        await child.locator('.dormant').getByText('双窗目标').waitFor()
        await child.locator('[data-docked-panel=history]:visible').waitFor()
        assert.equal(await child.getByLabel('命令历史停靠位置').inputValue(), 'bottom')
        assert.equal(
          await child
            .getByRole('separator', { name: '调整侧栏尺寸' })
            .getAttribute('aria-valuenow'),
          '251',
        )
        await Promise.all([
          p.getByRole('separator', { name: '调整侧栏尺寸' }).press('ArrowRight'),
          child.getByLabel('命令历史停靠位置').selectOption('right'),
        ])
        await p.waitForFunction(async () => {
          const state = await window.__TAURI_INTERNALS__.invoke('workspace_preferences')
          return state.sidebarWidth === 267 && state.history.side === 'right'
        })
        await tasks(child, 0)
        await tasks(p, 2)
        assert.equal((await env.cmd('stats')).auth, 1)
        await click(child, '连接会话')
        await child.locator('form input[type=password]').fill(env.password)
        await click(child, '登录')
        await output(child, 'TEST password READY')
        const type = async (page, text) => {
          await page.locator('.xterm-screen:visible').click()
          await page.keyboard.type(text)
          await output(page, text)
        }
        await type(child, 'child-input')
        await type(p, 'primary-input')
        assert.doesNotMatch(await child.locator('.xterm-rows:visible').innerText(), /primary-input/)
        assert.doesNotMatch(await p.locator('.xterm-rows:visible').innerText(), /child-input/)
        assert.equal((await env.cmd('stats')).active, 2)
        await ipc(child, 'save_profile', {
          profile: { ...original, name: '另一窗口修改' },
          expected: original,
        })
        await assert.rejects(
          ipc(p, 'save_profile', { profile: { ...original, group: '旧窗口' }, expected: original }),
        )
        assert.equal((await ipc(p, 'profiles'))[0].name, '另一窗口修改')
        requestNativeClose({ pid })
        await child.locator('.window-guard').getByRole('button', { name: '确认退出' }).click()
        for (let i = 0; i < 80 && !child.isClosed(); i++) await delay(100)
        closed = child.isClosed()
        assert.ok(closed)
        await tasks(p, 2)
        await type(p, 'still-open')
        assert.equal((await env.cmd('stats')).active, 1)
        console.log(
          'T98 own processes, detached offline entry, shared layout restored and merged, independent SSH and input, stale edit blocked, single native close OK',
        )
      } finally {
        if (!closed) {
          try {
            requestNativeClose({ pid })
            await child
              ?.locator('.window-guard')
              .getByRole('button', { name: '确认退出' })
              .click({ timeout: 2200 })
          } catch {}
        }
        await browser?.close().catch(() => {})
      }
    },
    { childPort },
  )
})
