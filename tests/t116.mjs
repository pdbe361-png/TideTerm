import { desktop, output } from './desktop.mjs'
import { click, ipc, seed } from './ops.mjs'
import { mkdtempSync, cpSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const directory = mkdtempSync(join(tmpdir(), 'tideterm-safety-'))
let key, rows
await desktop(async function createSnapshots(p, dir) {
  rows = await seed(p, 3)
  await click(p, '稳定性诊断')
  await p.getByText('数据库与配置快照', { exact: true }).click()
  await click(p, '检查数据库')
  await p.getByText('当前数据库检查通过').waitFor()
  for (let i = 0; i < 5; i++) await ipc(p, 'config_snapshots', { op: 'create' })
  await click(p, '创建配置快照')
  await p.getByText('已创建加密快照').waitFor()
  const folder = join(dir, 'snapshots')
  assert.equal(readdirSync(folder).length, 5)
  key = await p.getByLabel('选择配置快照').inputValue()
  assert.ok(!readFileSync(join(folder, key + '.bin')).includes(rows[0].name))
  cpSync(folder, join(directory, 'snapshots'), { recursive: true })
  await click(p, '预览恢复')
  await p.getByText(/将新增 0 条会话/).waitFor()
  await assert.rejects(ipc(p, 'config_snapshots', { op: 'preview', key: '../tideterm.db' }))
})
const bad = join(directory, 'tideterm.db')
writeFileSync(bad, 'intentional-test-corruption', { flag: 'wx' })
await desktop(
  async function isolatedRecovery(p) {
    await output(p, '中文回显')
    await click(p, '原库检查失败 · 当前为隔离库 · 配置恢复')
    await click(p, '预览恢复')
    await p.getByText(/将新增 3 条会话/).waitFor()
    assert.deepEqual(await ipc(p, 'profiles'), [])
    await assert.rejects(ipc(p, 'config_snapshots', { op: 'apply', key, stamp: 'bad' }))
    await click(p, '确认恢复')
    await p.getByText(/已恢复 3 条会话/).waitFor()
    await click(p, '关闭诊断')
    await p.locator('.profile').nth(2).waitFor()
    assert.deepEqual(
      (await ipc(p, 'profiles')).map((x) => x.id),
      rows.map((x) => x.id),
    )
    writeFileSync(join(directory, 'snapshots', key + '.bin'), 'changed')
    await assert.rejects(ipc(p, 'config_snapshots', { op: 'preview', key }))
  },
  { directory },
)
assert.equal(readFileSync(bad, 'utf8'), 'intentional-test-corruption')
console.log(
  'T116 DB check, 5 encrypted snapshots, invalid DB isolated, preview before restore, tamper rejected, source unchanged OK',
)
