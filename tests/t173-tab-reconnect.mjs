import assert from 'node:assert/strict'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click } from './ops.mjs'

await fixture(async (env) => {
  await env.cmd('native')
  await desktop(
    async function tabCloseAndEnter(p) {
      await output(p, '中文回显')
      const tabs = p.locator('.tab')
      const ids = () => tabs.evaluateAll((nodes) => nodes.map((node) => node.dataset.tabId))
      const label = (id) => p.locator('[data-tab-id="' + id + '"] .tab-label')
      const menu = p.getByRole('menu', { name: '标签右键菜单' })
      const context = async (id, name) => {
        await label(id).click({ button: 'right' })
        await menu.getByRole('menuitem', { name, exact: true }).click()
      }
      const add = async () => {
        await click(p, '新建回显标签')
        await output(p, '中文回显')
        return (await ids()).at(-1)
      }
      const first = (await ids())[0]
      await context(first, '标签管理')
      await p.getByLabel('固定到左侧').check()
      await click(p, '应用更改')
      const left = await add()
      const anchor = await add()
      const right = await add()
      const protectedTab = await add()
      await click(p, '保护当前标签')
      const end = await add()
      await tasks(p, 6)

      await context(anchor, '关闭左侧标签')
      await p.getByRole('button', { name: '确认关闭 1 项' }).waitFor()
      await click(p, '取消')
      assert.deepEqual(await ids(), [first, left, anchor, right, protectedTab, end])
      await context(anchor, '关闭左侧标签')
      await click(p, '确认关闭 1 项')
      assert.deepEqual(await ids(), [first, anchor, right, protectedTab, end])
      await context(anchor, '关闭右侧标签')
      await click(p, '确认关闭 2 项')
      assert.deepEqual(await ids(), [first, anchor, protectedTab])
      await tasks(p, 3)
      await label(anchor).press('Shift+F10')
      await menu.getByRole('menuitem', { name: '关闭全部标签' }).click()
      await click(p, '确认关闭 1 项')
      assert.deepEqual(await ids(), [first, protectedTab])
      await tasks(p, 2)
      await click(p, '重开最近关闭的标签')
      await p.locator('.dormant:visible').waitFor()
      const dormant = (await ids()).at(-1)
      await context(dormant, '关闭离线标签')
      await click(p, '确认关闭 1 项')
      assert.deepEqual(await ids(), [first, protectedTab])

      await click(p, '终端设置')
      await click(p, '终端增强')
      await p.getByLabel('SSH 网络断线后自动重连').uncheck()
      await click(p, '保存设置')
      await login(p, env, 'password', true, false, true, '回车重连')
      const ssh = (await ids()).at(-1)
      const offline = p.locator('[data-tab-id="' + ssh + '"] .dot.offline')
      const online = p.locator('[data-tab-id="' + ssh + '"] .dot.online')
      const before = await env.cmd('stats')
      await env.cmd('dropNewest')
      await offline.waitFor()
      await tasks(p, 2)
      await p.locator('.tools').getByText('自动重连已关闭').waitFor()
      // Press Enter in the disconnected terminal pane, not on the reconnect toolbar.
      await p.locator('.terminal-host:visible .xterm-screen').click()
      await p.keyboard.press('Enter')
      await p.locator('form input[type=password]:visible').fill(env.password)
      await click(p, '登录')
      await online.waitFor()
      await output(p, 'TEST password READY')
      assert.equal((await env.cmd('stats')).auth, before.auth + 1)
      assert.equal((await env.cmd('stats')).typed, before.typed)

      await env.cmd('dropNewest')
      await offline.waitFor()
      await env.cmd('rejectNew')
      // Initial TCP/SSH failure still supports Enter on the focused tab title.
      const rejected = (await env.cmd('stats')).rejected
      await label(ssh).press('Enter')
      for (let i = 0; i < 40 && (await env.cmd('stats')).rejected <= rejected; i++)
        await p.waitForTimeout(100)
      assert.equal((await env.cmd('stats')).rejected, rejected + 1)
      await offline.waitFor()
      await env.cmd('acceptNew')
      await label(ssh).press('Enter')
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await online.waitFor()
      await output(p, 'TEST password READY')
      assert.equal((await env.cmd('stats')).auth, before.auth + 2)
      // Online Enter continues to reach the actual shell once.
      await p.locator('.terminal-host:visible .xterm-screen').click()
      await p.keyboard.press('Enter')
      await p.waitForTimeout(300)
      assert.equal((await env.cmd('stats')).typed, before.typed + 1)

      await context(ssh, '关闭当前标签')
      await p.locator('.close-guard').getByRole('button', { name: '确认关闭标签' }).click()
      await click(p, '重开最近关闭的标签')
      await p.locator('.dormant:visible').waitFor()
      await p.locator('.dormant:visible').focus()
      await p.keyboard.press('Enter')
      await p.locator('form input[type=password]:visible').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await tasks(p, 3)
      assert.equal((await env.cmd('stats')).auth, before.auth + 3)
      await label(protectedTab).click()
      await click(p, '解除标签保护')
      console.log(
        'T173 left/right/all/offline bulk close, pinned/protected tabs, cancel, retry Enter in terminal/tab/restored layout, online Enter passthrough OK',
      )
    },
    { graceful: true },
  )
})
