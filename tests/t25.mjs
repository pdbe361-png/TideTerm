import { desktop, tasks } from './desktop.mjs'
import { fixture } from './fixture.mjs'
import { center, click, seed, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function batch(p) {
    const rows = await seed(p, 3, env.port)
    await center(p, '批量操作')
    const press = (name) => click(p, name)
    const select = async () => {
      await p.getByLabel('选择 节点 1').check()
      await p.getByLabel('选择 节点 2').check()
    }
    await select()
    await p.getByPlaceholder(/目标分组/).fill('研发')
    await press('预览操作')
    await press('取消')
    assert.deepEqual(await ipc(p, 'profiles'), rows)
    await press('预览操作')
    await ipc(p, 'save_profile', { profile: { ...rows[1], favorite: true } })
    await press('确认移动分组')
    await p.getByText(/数据已变化/).waitFor()
    assert.equal((await ipc(p, 'profiles'))[0].group, rows[0].group)
    await press('预览操作')
    await press('确认移动分组')
    await p.getByText('已更新 2 个会话').waitFor()
    assert.deepEqual(
      (await ipc(p, 'profiles')).map((i) => i.group),
      ['研发', '研发', '测试分组'],
    )
    await p.getByLabel('批量动作').selectOption('star')
    await press('选中结果')
    await press('预览操作')
    await press('确认加入收藏')
    await p.getByText('已更新 3 个会话').waitFor()
    assert.ok((await ipc(p, 'profiles')).every((i) => i.favorite))
    await p.getByLabel('批量动作').selectOption('connect')
    await select()
    await press('预览操作')
    assert.equal((await env.cmd('stats')).active, 0)
    await press('确认批量连接')
    await tasks(p, 3)
    await p.waitForFunction(() => document.querySelectorAll('.pane .endpoint').length === 2)
    assert.equal((await env.cmd('stats')).active, 2)
    for (let i = 0; i < 2; i++) {
      await p.locator('.tab.active .tiny').click()
      await press('确认关闭标签')
    }
    await tasks(p, 1)
    console.log(
      'T25 preview cancellation, stale selection rollback, atomic group/favorites and opt-in SSH tabs OK',
    )
  }),
)
