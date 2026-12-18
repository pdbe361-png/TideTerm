import { desktop, tasks } from './desktop.mjs'
import { seed, click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
await desktop(async function hierarchy(p) {
  const rows = await seed(p, 4)
  const profile = (i) => p.locator('#profile-' + rows[i].id)
  await profile(0).hover()
  await profile(0).locator('[title="编辑"]').click()
  await p.getByPlaceholder('未分组').fill('云/北京/web')
  await p.getByText('会话资料与环境').click()
  await p.getByLabel('负责人').fill('示例团队')
  await p.getByLabel('所属环境').selectOption('生产')
  await p.getByLabel('备注', { exact: true }).fill('对账服务')
  await click(p, '仅保存')
  await p.locator('[data-group="云/北京/web"]').waitFor()
  const filter = p.getByPlaceholder('搜索会话、地址或分组')
  await filter.fill('对账 示例团队')
  assert.equal(await p.locator('.saved .profile').count(), 1)
  await filter.fill('')
  await profile(2).dragTo(profile(1), { targetPosition: { x: 15, y: 4 } })
  await p.waitForFunction(
    (id) => document.querySelector('[data-group="测试分组"] .profile').dataset.profile === id,
    rows[2].id,
  )
  await profile(3).dragTo(p.locator('[data-group="云/北京"]>summary'))
  await p.locator('[data-group="云/北京"]>#profile-' + rows[3].id).waitFor()
  await click(p, '会话管理')
  await p.getByLabel('管理分组').selectOption('云')
  await p.getByLabel('选择所列会话').check()
  await p.getByLabel('批量修改值').fill('总部')
  await click(p, '预览修改')
  await click(p, '返回')
  assert.equal((await ipc(p, 'profiles'))[0].group, '云/北京/web')
  await click(p, '预览修改')
  await click(p, '确认修改')
  await p.getByText('已更新 2 条会话').waitFor()
  await click(p, '关闭会话管理')
  await p.reload()
  await p.locator('[data-group="总部/北京/web"]').waitFor()
  const after = await ipc(p, 'profiles')
  assert.equal(after[0].meta.env, '生产')
  assert.deepEqual(
    after.map((t) => t.id),
    rows.map((t) => t.id),
  )
  assert.equal(
    await p.locator('[data-group="测试分组"] .profile').first().getAttribute('data-profile'),
    rows[2].id,
  )
  await tasks(p, 1)
  assert.equal(await ipc(p, 'active_tasks'), 1)
  await p.screenshot({ path: 'test-results/session-tree.png' })
  console.log(
    'T86 T87 folders, metadata search, drag ordering, reparent, bulk preview and restart OK',
  )
})
