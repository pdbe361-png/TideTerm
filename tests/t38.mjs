import { desktop, tasks, output, requestNativeClose } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import { activeNumber } from './tabs.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

await fixture((a) =>
  fixture((b) =>
    desktop(async function switching(p, dir, app) {
      await login(p, a, 'password', true, false, true, '订单服务')
      await login(p, b, 'password', true, false, true, '订单服务')
      const profiles = await ipc(p, 'profiles')
      const select = async (text) => {
        await p.keyboard.press('Control+Shift+k')
        const input = p.getByRole('combobox', { name: '搜索已打开的标签' })
        await input.fill(text)
        await input.press('Enter')
      }
      const focused = () =>
        p.waitForFunction(() => document.activeElement?.matches('.terminal-host textarea'))
      await click(p, '保护当前标签')
      await click(p, '垂直分屏')
      await p.locator('.pane.selected .xterm-screen').click()
      await p.keyboard.press('Control+Shift+k')
      await p.keyboard.press('Escape')
      await focused()
      await p.keyboard.insertText('marker-B-771')
      await output(p, 'marker-B-771')
      await select(':' + a.port)
      assert.equal(await activeNumber(p), 2)
      await focused()
      await p.keyboard.insertText('marker-A-772')
      await output(p, 'marker-A-772')
      const verifyRoutes = async () => {
        const records = await p.locator('.terminal-host .xterm-rows').allTextContents()
        assert.deepEqual(
          records
            .map((body, i) => (body.includes('marker-B-771') ? i : -1))
            .filter((i) => i !== -1),
          [2],
        )
        assert.deepEqual(
          records
            .map((body, i) => (body.includes('marker-A-772') ? i : -1))
            .filter((i) => i !== -1),
          [1],
        )
      }
      await verifyRoutes()
      await click(p, '退出分屏')
      for (let i = 3; i < 20; i++) await click(p, '新建回显标签')
      await tasks(p, 20)
      await output(p, '中文回显')
      for (let i = 0; i < 200; i++) {
        await p.keyboard.press(i < 100 ? 'Control+Tab' : 'Control+Shift+Tab')
        const expected = (i < 100 ? i % 20 : 19 - ((i - 100 + 1) % 20)) + 1
        assert.equal(await activeNumber(p), expected)
        if (i % 20 === 0) await focused()
      }
      await select('#3')
      await focused()
      await p.keyboard.press('Control+d')
      await output(p, 'CTRL_D_OK')
      assert.equal((await a.cmd('stats')).ctrl, 0)
      assert.equal((await b.cmd('stats')).ctrl, 1)
      await verifyRoutes()
      await click(p, '定位已保存会话')
      assert.equal(
        await p.locator('.profile.located').getAttribute('id'),
        'profile-' + profiles[1].id,
      )
      requestNativeClose(app)
      const guard = p.locator('.window-guard')
      await guard.waitFor()
      assert.equal(await guard.locator('.guard-target').count(), 20)
      await p.screenshot({ path: 'test-results/exit-demo.png' })
      await a.cmd('drop')
      await guard.getByRole('alert').waitFor()
      assert.ok(await guard.getByRole('button', { name: '确认退出' }).isDisabled())
      await p.keyboard.press('Escape')
      await select('#2')
      const field = p.locator('.pane:visible input[type=password]')
      await field.waitFor()
      await p.waitForFunction(() => document.activeElement?.matches('input[type=password]'))
      await p.keyboard.press('Control+Tab')
      await focused()
      await p.keyboard.press('Control+Shift+p')
      await p.getByLabel('命令输入').waitFor()
      await p.keyboard.press('Control+Shift+p')
      await p.getByLabel('命令输入').waitFor({ state: 'detached' })
      await p.keyboard.press('Control+Shift+Tab')
      await p.waitForFunction(() => document.activeElement?.matches('input[type=password]'))
      await field.fill(a.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await tasks(p, 20)
      assert.equal((await a.cmd('stats')).active, 1)
      assert.equal((await b.cmd('stats')).active, 1)
      const log = readFileSync(join(dir, 'diagnostics.log'), 'utf8')
      for (const secret of ['marker-B-771', 'marker-A-772', '订单服务', a.password, b.password])
        assert.ok(!log.includes(secret))
      assert.deepEqual(await ipc(p, 'profiles'), profiles)
      console.log(
        'T38: 20 active tabs, 200 switches, split endpoint and Ctrl+D routing, stale exit after drop, auth focus and reconnect OK',
      )
    }),
  ),
)
