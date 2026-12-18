import assert from 'node:assert/strict'
import { desktop, tasks, output } from './desktop.mjs'
import { fixture } from './fixture.mjs'
import { seed, click, ipc, back } from './ops.mjs'

await fixture(async (env) => {
  await env.cmd('native')
  await desktop(
    async function desktopProfileSelection(p) {
      const rows = await seed(p, 5, env.port)
      const third = (await ipc(p, 'profiles')).find((profile) => profile.id === rows[2].id)
      await ipc(p, 'save_profile', {
        profile: { ...third, meta: { ...third.meta, note: '筛选唯一目标' } },
        expected: third,
      })
      await p.reload()
      const row = (i) => p.locator('#profile-' + rows[i].id)
      const button = (i) => row(i).locator('button').first()
      const selected = async () =>
        new Set(
          await p
            .locator('.saved .profile.selected')
            .evaluateAll((nodes) => nodes.map((el) => el.dataset.profile)),
        )
      const ids = (...indices) => new Set(indices.map((i) => rows[i].id))
      const menu = p.getByRole('menu', { name: '会话右键菜单' })
      const action = (name) => menu.getByRole('menuitem', { name, exact: true }).click()
      const saved = () => ipc(p, 'profiles')
      const choose = async (first, second) => {
        await button(first).click()
        await button(second).click({ modifiers: ['Control'] })
      }
      await output(p, '中文回显')
      await button(0).click()
      assert.deepEqual(await selected(), ids(0))
      await button(2).click({ modifiers: ['Control'] })
      assert.deepEqual(await selected(), ids(0, 2))
      await button(4).click({ modifiers: ['Shift'] })
      assert.deepEqual(await selected(), ids(2, 3, 4))
      await button(0).click({ modifiers: ['Control', 'Shift'] })
      assert.deepEqual(await selected(), ids(0, 1, 2, 3, 4))
      await button(4).press('Escape')
      assert.deepEqual(await selected(), ids())
      await button(0).press('Control+a')
      assert.equal((await selected()).size, 5)
      await button(0).press('Escape')
      await button(0).click()
      await button(0).press('Shift+ArrowDown')
      assert.deepEqual(await selected(), ids(0, 1))
      await p.locator('.profile-filter input').fill('筛选唯一目标')
      await row(0).waitFor({ state: 'hidden' })
      await row(1).waitFor({ state: 'hidden' })
      await row(2).waitFor()
      assert.deepEqual(await selected(), ids())
      await p.locator('.profile-filter input').clear()
      await row(0).waitFor()
      assert.equal(await p.locator('.tab').count(), 1)
      await tasks(p, 1)
      assert.equal((await env.cmd('stats')).auth, 0)

      await choose(0, 2)
      await button(2).click({ button: 'right' })
      assert.deepEqual(await selected(), ids(0, 2))
      await action('批量收藏')
      await click(p, '确认加入收藏')
      await p.getByText('已更新 2 个会话', { exact: true }).waitFor()
      assert.deepEqual(
        new Set((await saved()).filter((row) => row.favorite).map((row) => row.id)),
        ids(0, 2),
      )
      await back(p)
      await choose(1, 3)
      await button(3).click({ button: 'right' })
      await action('批量置顶')
      await click(p, '确认批量置顶')
      await p.getByText('已更新 2 个会话', { exact: true }).waitFor()
      assert.deepEqual(
        new Set((await saved()).filter((row) => row.meta?.pin).map((row) => row.id)),
        ids(1, 3),
      )
      await back(p)
      await choose(0, 2)
      await button(0).click({ button: 'right' })
      await action('批量移动分组')
      await p.getByPlaceholder('目标分组，留空为未分组').fill('其他/测试')
      await click(p, '预览操作')
      await click(p, '确认移动分组')
      await p.getByText('已更新 2 个会话', { exact: true }).waitFor()
      assert.deepEqual(
        new Set((await saved()).filter((row) => row.group === '其他/测试').map((row) => row.id)),
        ids(0, 2),
      )
      await back(p)
      await choose(3, 4)
      await button(4).click({ button: 'right' })
      await action('批量删除会话')
      await click(p, '取消')
      assert.equal((await saved()).length, rows.length)
      await click(p, '预览操作')
      await click(p, '确认批量删除')
      await p.getByText('已移入回收站 2 条会话', { exact: true }).waitFor()
      assert.deepEqual(new Set((await saved()).map((row) => row.id)), ids(0, 1, 2))
      assert.deepEqual(new Set((await ipc(p, 'trash')).map((item) => item.profile.id)), ids(3, 4))
      await back(p)

      await click(p, '会话管理')
      const library = p.locator('.library')
      const libRow = (i) => library.locator('[data-library-profile="' + rows[i].id + '"]')
      const libSelected = () => library.locator('.line.selected').count()
      await libRow(0).locator('strong').click()
      await libRow(1)
        .locator('strong')
        .click({ modifiers: ['Control'] })
      assert.equal(await libSelected(), 2)
      await libRow(1).locator('strong').click({ button: 'right' })
      await library.getByRole('menuitem', { name: '批量打开只读连接', exact: true }).waitFor()
      await action('批量打开只读连接')
      assert.match(await p.locator('.ops-center h3').innerText(), /2 个目标/)
      await click(p, '取消')
      assert.equal(await p.locator('.tab').count(), 1)
      await back(p)
      await click(p, '会话管理')
      await libRow(2).locator('strong').dblclick()
      await p.getByText('信任并保存', { exact: true }).click()
      await p.locator('form input[type=password]:visible').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      assert.equal(await p.locator('.tab').count(), 2)
      await choose(0, 1)
      await button(1).click({ button: 'right' })
      await action('批量打开只读连接')
      await click(p, '确认批量只读连接')
      await p.waitForFunction(() => document.querySelectorAll('.tab').length === 4)
      const newNames = await p.locator('.tab-label .truncate').allTextContents()
      assert.ok(newNames.includes('节点 1 · 只读') && newNames.includes('节点 2 · 只读'))
      for (const name of ['节点 1 · 只读', '节点 2 · 只读']) {
        await p.locator('.tab').filter({ hasText: name }).locator('.tab-label').click()
        await p.locator('form input[type=password]:visible').fill(env.password)
        await click(p, '登录')
        await output(p, 'TEST password READY')
      }
      await tasks(p, 4)
      assert.equal((await env.cmd('stats')).auth, 3)
      // One more direct double-click creates just one new connection.
      await button(2).dblclick()
      await p.locator('form input[type=password]:visible').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await tasks(p, 5)
      await choose(0, 1)
      await button(1).press('Enter')
      await p.getByText('批量连接 · 2 个目标', { exact: true }).waitFor()
      await click(p, '确认批量连接')
      await p.waitForFunction(() => document.querySelectorAll('.tab').length === 7)
      for (const name of ['节点 1', '节点 2']) {
        await p
          .locator('.tab-label .truncate')
          .filter({ hasText: new RegExp('^' + name + '$') })
          .click()
        await p.locator('form input[type=password]:visible').fill(env.password)
        await click(p, '登录')
        await output(p, 'TEST password READY')
      }
      await tasks(p, 7)
      assert.equal((await env.cmd('stats')).auth, 6)
      console.log(
        'T172 selection, Ctrl/Shift/keyboard ranges, filter, context batch favorites/pinning/group/trash, Library, ordinary/read-only batch and double-click SSH OK',
      )
    },
    { graceful: true },
  )
})
