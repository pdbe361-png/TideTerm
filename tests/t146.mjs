import { desktop, output } from './desktop.mjs'
import { click, seed, center, back, ipc } from './ops.mjs'
import assert from 'node:assert/strict'

await desktop(async function aggregateHistory(p) {
  const profiles = await seed(p, 5)
  profiles[1].name = profiles[0].name
  profiles[1].group = '测试分组/子组'
  profiles[2].group = ''
  profiles[3].group = '其他'
  for (const row of profiles) await ipc(p, 'save_profile', { profile: row })
  await p.reload()
  await output(p, '中文回显')
  await center(p)
  await click(p, '新建项目')
  await p.getByLabel('项目名称').fill('历史验收项目')
  await p.getByLabel('选择 节点 1', { exact: true }).first().check()
  await p.getByLabel('选择 节点 3').check()
  await click(p, '保存项目')
  await p.getByText(/2 台 ·/).waitFor()
  await back(p)
  const key = (row) => JSON.stringify([row.id, row.host, row.port, row.user, row.jumpId])
  for (const [i, row] of profiles.entries()) {
    const scope = key(row)
    await ipc(p, 'journal', { scope, request: { op: 'enable' } })
    await ipc(p, 'journal', { scope, request: { op: 'hit', command: 'echo same' } })
    await ipc(p, 'journal', { scope, request: { op: 'hit', command: 'echo source' + i } })
  }
  await click(p, '命令历史管理')
  const dialog = p.locator('.journal')
  const rows = dialog.locator('.row')
  const server = p.getByLabel('历史服务器')
  await server.waitFor()
  assert.equal(await server.inputValue(), 'echo')
  await p.getByLabel('历史分组').selectOption('测试分组')
  await p.waitForFunction(() => document.querySelectorAll('.journal .row').length === 6)
  assert.equal(await server.inputValue(), '__matched_history__')
  assert.equal(await dialog.locator('.row code').filter({ hasText: 'echo same' }).count(), 3)
  assert.equal(await dialog.locator('.origin').count(), 6)
  assert.equal(
    await dialog.getByRole('button', { name: '填入', exact: true }).first().isEnabled(),
    false,
  )
  const target = rows.filter({ hasText: 'echo source1' })
  await target.getByLabel('收藏命令').click()
  await target.getByLabel('取消收藏命令').waitFor()
  await target.getByLabel('删除历史').click()
  await target.waitFor({ state: 'detached' })
  const d = await ipc(p, 'journal', { scope: key(profiles[0]), request: { op: 'read' } })
  assert.equal(d.entries.length, 2)
  await p.getByLabel('历史项目').selectOption({ label: '历史验收项目' })
  await p.waitForFunction(() => document.querySelectorAll('.journal .row').length === 2)
  await p.getByLabel('历史分组').selectOption({ label: '未分组' })
  await dialog.locator('code').filter({ hasText: 'echo source2' }).waitFor()
  assert.equal(await server.inputValue(), key(profiles[2]))
  await p.getByLabel('历史项目').selectOption('')
  await server.waitFor()
  assert.equal(await server.inputValue(), key(profiles[2]))
  assert.equal(await server.locator('option').count(), 1)
  await p.getByLabel('历史分组').selectOption({ label: '全部分组' })
  await server.selectOption('__matched_history__')
  await p.waitForFunction(() => document.querySelectorAll('.journal .row').length === 9)
  await p.getByPlaceholder('搜索命令、备注或分类').fill('echo source4')
  assert.equal(await rows.count(), 1)
  await p.screenshot({ path: 'test-results/093-history.png' })
  console.log(
    'T146 aggregate group/subgroup and project, ungrouped, source isolation and search OK',
  )
})
