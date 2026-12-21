import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { filesTest } from './files.mjs'
import { click } from './ops.mjs'

await filesTest(async ({ p, remote, env, start }) => {
  const folder = join(remote, 'chmod-tree')
  mkdirSync(join(folder, 'sub'), { recursive: true })
  for (const name of ['a.txt', 'sub/b.txt', 'denied', 'link'])
    writeFileSync(join(folder, name), 'fixture')
  await env.cmd('modeFixture')
  await start()
  const dialog = p.getByRole('dialog', { name: '远程文件操作' })
  const open = async () => {
    await click(p, '操作 chmod-tree')
    await dialog.getByText(/属主 UID/).waitFor()
    await click(p, '修改权限')
    await dialog.getByLabel('权限数字', { exact: true }).fill('750')
    await dialog.getByLabel('包含所有子文件', { exact: true }).check()
    await dialog.getByLabel('包含所有子目录（使用目录权限）', { exact: true }).check()
    await dialog.getByLabel('子文件权限', { exact: true }).fill('640')
    await click(p, '预览操作')
    await dialog.getByText('目录 2 · 750', { exact: true }).waitFor()
    await dialog.getByText('文件 3 · 640', { exact: true }).waitFor()
    await dialog.getByText('跳过 1', { exact: true }).waitFor()
  }
  await open()
  assert.deepEqual((await env.cmd('modeStats')).changes, [])
  await click(p, '返回')
  await click(p, '取消')
  assert.deepEqual((await env.cmd('modeStats')).changes, [])
  await open()
  writeFileSync(join(folder, 'a.txt'), 'changed after review')
  await click(p, '确认修改权限')
  await dialog.getByText(/目录或文件已变化/).waitFor()
  assert.deepEqual((await env.cmd('modeStats')).changes, [])
  await click(p, '取消')
  await open()
  await click(p, '确认修改权限')
  await dialog.getByText('批量权限修改结果').waitFor()
  await dialog.getByText('已修改 4', { exact: true }).waitFor()
  await dialog.getByText('失败 1', { exact: true }).waitFor()
  await dialog.getByText('/chmod-tree/denied', { exact: true }).waitFor()
  const result = await env.cmd('modeStats')
  assert.equal(result.modes['chmod-tree'], 0o750)
  assert.equal(result.modes['chmod-tree/sub'], 0o750)
  assert.equal(result.modes['chmod-tree/a.txt'], 0o640)
  assert.equal(result.modes['chmod-tree/sub/b.txt'], 0o640)
  assert.equal(result.modes['chmod-tree/denied'], 0o600)
  assert.ok(!result.changes.some((name) => name.endsWith('/link')))
  assert.ok(
    result.changes.indexOf('/chmod-tree/sub/b.txt') < result.changes.indexOf('/chmod-tree/sub'),
  )
  assert.equal(result.changes.at(-1), '/chmod-tree')
  await dialog.getByRole('button', { name: '关闭', exact: true }).click()
  await dialog.waitFor({ state: 'detached' })
  console.log(
    'T245 recursive chmod, separate modes, cancellation, stale preview, skipped link, denied entry and children-first order OK',
  )
})
