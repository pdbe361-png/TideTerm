import { desktop } from './desktop.mjs'
import { seed, click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
await desktop(async function recycle(p) {
  const [a] = await seed(p, 1)
  const row = p.locator('#profile-' + a.id)
  await row.hover()
  await row.locator('[title="删除"]').click()
  await click(p, '确认删除')
  await row.waitFor({ state: 'detached' })
  await click(p, '会话管理')
  await click(p, '回收站')
  await click(p, '永久删除')
  await click(p, '取消')
  await click(p, '恢复')
  await p.getByText('回收站为空').waitFor()
  assert.equal((await ipc(p, 'profiles'))[0].id, a.id)
  assert.equal((await ipc(p, 'profiles'))[0].remember, false)
  console.log('T89 recycle, cancel purge and same id restoration OK')
})
