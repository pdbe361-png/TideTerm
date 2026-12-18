import { filesTest } from './files.mjs'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await filesTest(async ({ p, start, press, remote }) => {
  const file = (name) => join(remote, name)
  writeFileSync(file('before.txt'), 'before')
  await start()
  const job = async (name, op, dest, review = true) => {
    await press(name ? '操作 ' + name : '新建远程项目')
    if (name) await p.getByText(/属主 UID/).waitFor()
    await press(op)
    if (dest) await p.getByLabel('操作目标').fill(dest)
    if (review) await press('预览操作')
  }
  const confirm = async (op) => {
    await press('确认' + op)
    await p.getByRole('dialog', { name: '远程文件操作' }).waitFor({ state: 'detached' })
  }
  await job('', '新建目录', '子目录')
  await confirm('新建目录')
  await job('', '新建文件', '空文件')
  await confirm('新建文件')
  await job('空文件', '重命名', 'renamed')
  await confirm('重命名')
  await job('renamed', '移动', '/子目录/a')
  await confirm('移动')
  assert.ok(existsSync(file('子目录/a')))
  await job('子目录', '删除')
  await press('确认删除')
  await p.getByText(/目录非空/).waitFor()
  await press('取消')
  await job('before.txt', '复制文件', '/copied')
  await confirm('复制文件')
  assert.equal(readFileSync(file('copied'), 'utf8'), 'before')
  await job('copied', '修改权限', null, false)
  await p.getByLabel('权限数字').fill('640')
  await p.getByLabel('组写').check()
  assert.equal(await p.getByLabel('权限数字').inputValue(), '660')
  await press('预览操作')
  await confirm('修改权限')
  await job('copied', '删除')
  await p.getByText('权限 660').waitFor()
  await press('返回')
  await press('取消')
  assert.ok(existsSync(file('copied')))
  await job('before.txt', '删除')
  writeFileSync(file('before.txt'), 'change')
  await press('确认删除')
  await p.getByText(/源文件已变化/).waitFor()
  await press('取消')
  assert.equal(readFileSync(file('before.txt'), 'utf8'), 'change')
  await job('copied', '删除')
  await confirm('删除')
  assert.equal(existsSync(file('copied')), false)
  console.log(
    'T102 CRUD move copy mode UID/GID, nonempty and stale delete blocked, cancel preserved data',
  )
})
