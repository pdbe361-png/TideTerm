import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { filesTest, pathTo } from './files.mjs'
import { click, eventually } from './ops.mjs'

await filesTest(async ({ p, remote, env, start }) => {
  writeFileSync(join(remote, 'bulk-a.txt'), 'A fixture')
  writeFileSync(join(remote, 'bulk-b.txt'), 'B fixture')
  const tree = join(remote, 'owner-tree')
  mkdirSync(join(tree, 'sub'), { recursive: true })
  writeFileSync(join(tree, 'a.txt'), 'owner A')
  writeFileSync(join(tree, 'sub', 'b.txt'), 'owner B')
  mkdirSync(join(remote, 'link-target'))
  writeFileSync(join(remote, 'link-target', 'app.log'), 'alert fixture keyword\n')
  writeFileSync(join(remote, 'link-target', 'other.txt'), 'alert fixture keyword\n')
  await env.cmd('fileLink /owner-tree/skip-link /link-target')
  await env.cmd('fileLink /shortcut /link-target')
  await env.cmd('fileLink /broken /missing-directory')
  await start()
  const pane = p.locator('.directory:not(.local):visible')
  const button = (name) => pane.getByRole('button', { name, exact: true })
  const right = async (name, operation) => {
    await button(name).click({ button: 'right' })
    await p.getByRole('menuitem', { name: operation, exact: true }).click()
  }
  await button('bulk-a.txt').click()
  await button('bulk-b.txt').click({ modifiers: ['Control'] })
  await right('bulk-b.txt', '批量重命名')
  const rename = p.getByRole('dialog', { name: '批量重命名' })
  await rename.getByLabel('名称前缀').fill('done-')
  await rename.getByRole('button', { name: '应用命名规则' }).click()
  await click(p, '预览批量操作')
  await rename.getByRole('button', { name: '确认批量操作' }).waitFor()
  assert.ok(existsSync(join(remote, 'bulk-a.txt')) && existsSync(join(remote, 'bulk-b.txt')))
  writeFileSync(join(remote, 'done-bulk-a.txt'), 'collision fixture')
  await click(p, '确认批量操作')
  await rename.getByRole('alert').waitFor()
  assert.equal(readFileSync(join(remote, 'done-bulk-a.txt'), 'utf8'), 'collision fixture')
  assert.ok(existsSync(join(remote, 'bulk-b.txt')))
  unlinkSync(join(remote, 'done-bulk-a.txt'))
  await click(p, '预览批量操作')
  await click(p, '确认批量操作')
  await rename.getByRole('status').filter({ hasText: '已修改 2' }).waitFor()
  await click(p, '完成')
  await button('done-bulk-a.txt').waitFor()
  assert.equal(readFileSync(join(remote, 'done-bulk-a.txt'), 'utf8'), 'A fixture')
  assert.equal(readFileSync(join(remote, 'done-bulk-b.txt'), 'utf8'), 'B fixture')
  assert.ok(!existsSync(join(remote, 'bulk-a.txt')))
  console.log(
    'T263 batch rename selected rows, conflict recheck, no overwrite and exact contents verified',
  )

  await right('owner-tree', '修改所有者和所属组')
  const owner = p.getByRole('dialog', { name: '修改所有者和所属组' })
  await owner.getByLabel('新的属主 UID').fill('1234')
  await owner.getByLabel('新的所属组 GID').fill('2345')
  await owner.getByLabel('递归修改目录和其中的文件').check()
  await click(p, '预览批量操作')
  await owner.getByText(/文件 2.*目录 2.*跳过 1/).waitFor()
  assert.deepEqual((await env.cmd('ownerStats')).owners, {})
  await env.cmd('denyOwner')
  await click(p, '确认批量操作')
  await owner.getByRole('status').filter({ hasText: '失败 4' }).waitFor()
  await click(p, '完成')
  await env.cmd('allowOwner')
  await right('owner-tree', '修改所有者和所属组')
  await owner.getByLabel('新的属主 UID').fill('1234')
  await owner.getByLabel('新的所属组 GID').fill('2345')
  await owner.getByLabel('递归修改目录和其中的文件').check()
  await click(p, '预览批量操作')
  await owner.getByRole('button', { name: '确认批量操作' }).waitFor()
  await click(p, '确认批量操作')
  await owner.getByRole('status').filter({ hasText: '已修改 4' }).waitFor()
  const changed = (await env.cmd('ownerStats')).owners
  assert.deepEqual(Object.keys(changed).sort(), [
    'owner-tree',
    'owner-tree/a.txt',
    'owner-tree/sub',
    'owner-tree/sub/b.txt',
  ])
  assert.ok(Object.values(changed).every((v) => v[0] === 1234 && v[1] === 2345))
  await click(p, '完成')
  console.log(
    'T263 recursive UID/GID scope preview, skipped symbolic link, denied result and children-first ownership verified',
  )

  await button('broken').dblclick()
  const link = p.getByRole('dialog', { name: '符号链接目标' })
  await link.getByRole('alert').waitFor()
  assert.ok(await link.getByRole('button', { name: '打开链接目标' }).isDisabled())
  await link.getByRole('button', { name: '取消' }).click()
  await button('shortcut').dblclick()
  await link.getByText('/link-target · 目录', { exact: true }).waitFor()
  await link.getByRole('button', { name: '打开链接目标' }).click()
  await button('app.log').waitFor()
  assert.equal(await p.getByLabel('远程目录', { exact: true }).inputValue(), '/link-target')
  await pathTo(p, '远程', '/')
  await right('link-target', '搜索远端日志')
  const search = p
    .locator('.file-modal')
    .filter({ has: p.getByRole('heading', { name: '搜索远端日志' }) })
  assert.match(await search.getByLabel('文件过滤').inputValue(), /\*\.log/)
  await search.getByLabel('查找文件内容').fill('fixture keyword')
  await search.getByRole('button', { name: '搜索内容' }).click()
  await search.getByText('/link-target/app.log', { exact: false }).first().waitFor()
  assert.equal(await search.getByText('/link-target/other.txt', { exact: false }).count(), 0)
  await click(p, '关闭搜索')
  console.log(
    'T263 link target confirmation, broken-link guard, canonical navigation and remote log filter verified',
  )
})
