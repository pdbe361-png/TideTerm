import { filesTest, pathTo } from './files.mjs'
import { join } from 'node:path'
import {
  mkdirSync,
  symlinkSync,
  readFileSync,
  writeFileSync,
  existsSync,
  statSync,
  readdirSync,
} from 'node:fs'
import assert from 'node:assert/strict'

await filesTest(async ({ p, local, remote, env, start, press }) => {
  const input = join(local, '发布目录'),
    output = join(env.root, '接收')
  const empty = join('配置', '空目录'),
    file = join('配置', '样例.conf')
  mkdirSync(join(input, empty), { recursive: true })
  mkdirSync(output)
  writeFileSync(join(input, file), '端口 = 2222\n')
  writeFileSync(join(input, 'zero'), '')
  await start()
  const plan = p.getByRole('dialog', { name: '批量传输预览' })
  const ready = async () => plan.getByText(/2 个文件 · 3 个目录/).waitFor()
  const done = () =>
    p.waitForFunction(() => document.querySelectorAll('.task[data-status=done]').length === 5)
  await p.getByLabel('选择本地 发布目录').check()
  await press('上传所选')
  await ready()
  await p.screenshot({ path: 'test-results/tree-preview.png' })
  await press('取消')
  assert.ok(!existsSync(join(remote, '发布目录')))
  await press('上传所选')
  await ready()
  await press('确认加入队列')
  await done()
  await press('清记录')
  const check = (root) => {
    assert.ok(statSync(join(root, '发布目录', empty)).isDirectory())
    assert.equal(readFileSync(join(root, '发布目录', file), 'utf8'), '端口 = 2222\n')
    assert.equal(statSync(join(root, '发布目录', 'zero')).size, 0)
  }
  check(remote)
  await pathTo(p, '本地', output)
  await p.getByLabel('选择远程 发布目录').check()
  await press('下载所选')
  await ready()
  await press('确认加入队列')
  await done()
  check(output)
  await press('清记录')
  const newdir = join(env.root, 'junction-test'),
    elsewhere = join(env.root, 'unchanged')
  mkdirSync(newdir)
  mkdirSync(elsewhere)
  await pathTo(p, '本地', newdir)
  await p.getByLabel('选择远程 发布目录').check()
  await press('下载所选')
  await ready()
  symlinkSync(elsewhere, join(newdir, '发布目录'), 'junction')
  await press('确认加入队列')
  await p.waitForFunction(() => document.querySelectorAll('.task[data-status=failed]').length === 5)
  assert.deepEqual(readdirSync(elsewhere), [])
  await press('清记录')
  let base = join(local, 'deep')
  for (let i = 0; i < 33; i++) base = join(base, 'd')
  mkdirSync(base, { recursive: true })
  await pathTo(p, '本地', local)
  await p.getByLabel('选择本地 deep').check()
  await press('上传所选')
  await plan.getByText(/最多 32 层/).waitFor()
  assert.ok(await plan.getByRole('button', { name: '确认加入队列' }).isDisabled())
  await press('取消')
  assert.ok(!existsSync(join(remote, 'deep')))
  console.log(
    'T42 bidirectional tree, empty directories, zero-byte, cancel preview, destination junction and depth limits OK',
  )
})
