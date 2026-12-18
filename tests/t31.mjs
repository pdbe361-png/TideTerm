import { desktop, tasks } from './desktop.mjs'
import { center, ipc, click, seed } from './ops.mjs'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
let data, file
await desktop(
  async function exportConfig(p, root) {
    const rows = await seed(p, 85)
    const first = { ...rows[0], auth: 'key', keyPath: 'C:/private/test-hidden.pem', remember: true }
    await ipc(p, 'save_profile', { profile: first })
    await ipc(p, 'save_profile', { profile: { ...rows[1], jumpId: first.id } })
    const put = (detail) =>
      ipc(p, 'ops_put', { item: { id: randomUUID(), name: 'item-' + detail.kind, detail, rev: 0 } })
    await put({ kind: 'project', members: rows.map((r) => r.id) })
    await put({
      kind: 'layout',
      tabs: ['ssh:' + rows[1].id],
      split: [],
      axis: 'vertical',
      ratio: 50,
      active: 0,
    })
    await put({ kind: 'script', body: 'echo NEVER-EXPORT' })
    await ipc(p, 'save_snippet', {
      item: { id: randomUUID(), name: 'fixture-snippet', body: 'echo NEVER-EXPORT' },
    })
    await center(p, '配置备份')
    await click(p, '另存为备份')
    await p.getByText('已创建备份 · 85 个会话').waitFor()
    file = join(root, 'fixture-backup.json')
    const raw = readFileSync(file, 'utf8')
    assert.doesNotMatch(raw, /NEVER-EXPORT|test-hidden|known_hosts|fingerprint|中文回显/)
    data = JSON.parse(raw)
    assert.equal(data.items.length, 2)
    assert.equal(data.profiles[0].remember, false)
    await click(p, '另存为备份')
    await p.getByText(/文件已存在/).waitFor()
    assert.equal(readFileSync(file, 'utf8'), raw)
  },
  { graceful: true },
)
await desktop(async function importConfig(p) {
  const press = (n) => click(p, n)
  await center(p, '配置备份')
  const pick = p.getByLabel('选择配置备份')
  const invalid = structuredClone(data)
  invalid.profiles.at(-1).keyPath = 'fake.pem'
  await pick.setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(invalid)),
  })
  await press('预览恢复')
  await p.getByText(/备份格式无效/).waitFor()
  await assert.rejects(
    ipc(p, 'restore_backup', { text: JSON.stringify(invalid), includeCode: false, apply: true }),
  )
  assert.deepEqual(await ipc(p, 'profiles'), [])
  await pick.setInputFiles(file)
  await press('预览恢复')
  await p.getByText(/新增 85 个会话/).waitFor()
  assert.deepEqual(await ipc(p, 'profiles'), [])
  await press('取消')
  assert.deepEqual(await ipc(p, 'profiles'), [])
  await pick.setInputFiles(file)
  await press('预览恢复')
  await press('确认恢复')
  await p.getByText(/已恢复 85 个会话/).waitFor()
  assert.deepEqual(await ipc(p, 'profiles'), data.profiles)
  assert.deepEqual(await ipc(p, 'ops_list'), data.items)
  await pick.setInputFiles(file)
  await press('预览恢复')
  await p.getByText(/新增 0 个会话/).waitFor()
  assert.ok(await p.getByText('确认恢复').isDisabled())
  await tasks(p, 1)
  console.log(
    'T31 85 profiles, jump links, project/layout, exclusions, no overwrite, malformed tail rollback, cancel, restore and dedup OK',
  )
})
