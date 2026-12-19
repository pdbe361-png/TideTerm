import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { filesTest } from './files.mjs'

await filesTest(async ({ p, start, remote, press }) => {
  writeFileSync(join(remote, 'double-click.txt'), 'editable fixture')
  await start()
  const file = p.getByRole('button', { name: 'double-click.txt', exact: true })
  await file.click()
  assert.equal(await p.locator('.text-editor').count(), 0)
  assert.equal(await p.getByRole('dialog', { name: '传输路径' }).count(), 0)
  await file.dblclick()
  await p.getByRole('heading', { name: '远程编辑', exact: true }).waitFor()
  assert.equal(await p.getByLabel('远程文本').inputValue(), 'editable fixture')
  await press('关闭')
  await press('下载 double-click.txt')
  const download = p.getByRole('dialog', { name: '传输路径' })
  await download.waitFor()
  await download.getByRole('button', { name: '取消', exact: true }).click()
  console.log(
    'T201 single selection, default double-click remote edit and explicit download remain available',
  )
})
