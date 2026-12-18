import { filesTest } from './files.mjs'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
await filesTest(async ({ p, start, press, remote }) => {
  const file = (name) => join(remote, name)
  const body = '第一行\nError 重要信息'
  writeFileSync(file('log.txt'), body)
  writeFileSync(file('资料/next.txt'), 'ERROR 测试')
  writeFileSync(file('binary.bin'), 'error\0secret')
  await start()
  await press('内容搜索')
  await p.getByLabel('查找文件内容').fill('error')
  await press('搜索内容')
  await p.getByText(/匹配 1 行/).waitFor()
  await p.getByLabel('包含子目录').check()
  await press('搜索内容')
  await p.getByText(/匹配 2 行/).waitFor()
  await p.getByText('/log.txt · 第 2 行').click()
  assert.equal(await p.getByLabel('远程文本').inputValue(), body)
  await press('关闭')
  const zip = async (source, op, target) => {
    await press('操作 ' + source)
    await p.getByText(/属主 UID/).waitFor()
    await press(op)
    if (target) await p.getByLabel('操作目标').fill(target)
    await press('预览操作')
    await press('确认' + op)
  }
  await zip('log.txt', '压缩 Gzip')
  await p.getByTitle('log.txt.gz', { exact: true }).waitFor()
  assert.equal(gunzipSync(readFileSync(file('log.txt.gz'))).toString(), body)
  await zip('log.txt.gz', '解压 Gzip')
  await p.getByText('目标已存在，未覆盖').waitFor()
  await press('取消')
  await zip('log.txt.gz', '解压 Gzip', '/restored.txt')
  await p.getByTitle('restored.txt', { exact: true }).waitFor()
  assert.equal(readFileSync(file('restored.txt'), 'utf8'), body)
  console.log('T103 recursive search, binary skip, result open, gzip roundtrip and collision OK')
})
