import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { desktop, output } from './desktop.mjs'
import { click, center, back, ipc, eventually } from './ops.mjs'

await desktop(async function batchTargetSets(p) {
  await output(p, '中文回显')
  const profiles = [
    ['Node A', 'Region/Primary', '生产', 'web db'],
    ['Node B', 'Region/Secondary', '生产', 'cache'],
    ['Node C', 'Other', '测试', 'web'],
  ].map(([name, group, env, tags]) => ({
    id: randomUUID(),
    name,
    group,
    host: '127.0.0.1',
    port: 2222,
    user: 'fixture',
    auth: 'password',
    keyPath: '',
    remember: false,
    favorite: false,
    blocked: false,
    jumpId: '',
    meta: { env, tags, note: '', owner: '', expires: '', pin: false },
  }))
  for (const profile of profiles) await ipc(p, 'save_profile', { profile })
  await ipc(p, 'ops_put', {
    item: {
      id: randomUUID(),
      name: 'Fixture project',
      rev: 0,
      detail: { kind: 'project', members: profiles.slice(0, 2).map((v) => v.id) },
    },
  })
  await p.reload()
  await center(p, '批量运维')
  const target = p.locator('.batch-targets')
  await target.getByLabel('限定项目').selectOption({ label: 'Fixture project' })
  await target.getByLabel('限定环境').selectOption('生产')
  await target.getByLabel('限定标签').selectOption('web')
  await target.getByLabel('选择 Node A').waitFor()
  assert.equal(await target.locator('.target-row').count(), 1)
  await target.getByRole('button', { name: '选中结果', exact: true }).click()
  await target.getByLabel('目标集名称').fill('Fixture web group')
  await target.getByRole('button', { name: '保存目标集', exact: true }).click()
  await target.getByText('目标集已保存', { exact: true }).waitFor()
  const saved = (await ipc(p, 'batch_catalog_list'))[0]
  assert.deepEqual(saved.detail.members, [profiles[0].id])
  await assert.rejects(
    ipc(p, 'batch_catalog_put', {
      item: {
        ...saved,
        id: randomUUID(),
        rev: 0,
        detail: { kind: 'targets', members: ['missing-fixture'] },
      },
    }),
    /stale/,
  )
  await back(p)
  await center(p, '批量运维')
  await target.getByLabel('已保存目标集').selectOption({ label: 'Fixture web group' })
  assert.equal(await target.getByLabel('选择 Node A').isChecked(), true)
  assert.equal(await target.getByLabel('选择 Node B').isChecked(), false)
  await target.getByLabel('筛选批量目标').fill('Node C')
  await target.getByRole('button', { name: '选中结果', exact: true }).click()
  await target.getByRole('button', { name: '保存目标集', exact: true }).click()
  await eventually(
    async () => (await ipc(p, 'batch_catalog_list'))[0]?.rev === 2,
    'updated target set',
  )
  assert.deepEqual((await ipc(p, 'batch_catalog_list'))[0].detail.members, [
    profiles[0].id,
    profiles[2].id,
  ])
  assert.equal((await ipc(p, 'profiles')).length, 3)
  console.log(
    'T255 project/tag/environment filters, cross-search selection, encrypted revisioned target set and stale-profile guard OK',
  )
})
