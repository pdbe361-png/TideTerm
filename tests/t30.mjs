import { desktop, tasks, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
await fixture(async (env) => {
  let directory
  await desktop(
    async function layoutSave(p, root) {
      directory = root
      await login(p, env, 'password', true, false, true, 'layout-test')
      await click(p, '垂直分屏')
      await p.getByRole('separator', { name: '调整分屏比例' }).press('ArrowLeft')
      await center(p, '工作区')
      await p.getByPlaceholder('工作区名称').fill('工作台')
      await click(p, '保存当前布局')
      await p.getByText(/2 个标签 · 左右分屏 45%/).waitFor()
      await p.getByLabel('启动时恢复 工作台').check()
      await p.waitForFunction(
        async () =>
          !!(await window.__TAURI_INTERNALS__.invoke('startup_workspace', { select: null })),
      )
      const rows = await ipc(p, 'ops_list')
      assert.equal(JSON.stringify(rows).includes('127.0.0.1'), false)
    },
    { graceful: true },
  )
  await desktop(
    async function layoutRestore(p) {
      await p.locator('.dormant').first().waitFor()
      await tasks(p, 0)
      assert.equal(await p.locator('.dormant:visible').count(), 2)
      assert.equal(
        await p.locator('.terminal-area').evaluate((el) => el.style.getPropertyValue('--ratio')),
        '45%',
      )
      assert.equal((await env.cmd('stats')).active, 0)
      await click(p, '连接会话')
      await p.locator('input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await tasks(p, 1)
      const id = randomUUID(),
        row = (await ipc(p, 'profiles'))[0]
      await ipc(p, 'ops_put', {
        item: {
          id,
          rev: 0,
          name: '20 tabs',
          detail: {
            kind: 'layout',
            tabs: Array(20).fill('ssh:' + row.id),
            active: 4,
            split: [],
            axis: 'vertical',
            ratio: 50,
          },
        },
      })
      await ipc(p, 'startup_workspace', { select: id })
    },
    { directory, graceful: true },
  )
  await desktop(
    async function layoutMany(p) {
      await p.waitForFunction(() => document.querySelectorAll('.dormant').length === 20)
      await delay(350)
      await tasks(p, 0)
      assert.equal((await env.cmd('stats')).active, 0)
      await center(p, '工作区')
      await click(p, '删除工作区 20 tabs')
      await click(p, '确认删除')
      await p.getByText('20 tabs', { exact: true }).waitFor({ state: 'hidden' })
      assert.equal(await ipc(p, 'startup_workspace', { select: null }), '')
      await click(p, '离线恢复')
      assert.equal(await p.locator('.tab').count(), 22)
      await tasks(p, 0)
      console.log(
        'T30 saved split 45%, restart, one explicit connect, restore 20 offline tabs, delete, append OK',
      )
    },
    { directory },
  )
})
