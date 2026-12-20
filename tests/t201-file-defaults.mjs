import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { filesTest } from './files.mjs'
import { eventually, ipc } from './ops.mjs'

await filesTest(async ({ p, start, remote, press }) => {
  writeFileSync(join(remote, 'double-click.txt'), 'editable fixture')
  await start()
  const file = p.getByRole('button', { name: 'double-click.txt', exact: true })
  await file.click()
  assert.equal(await p.locator('.text-editor').count(), 0)
  assert.equal(await p.getByRole('dialog', { name: '传输路径' }).count(), 0)
  await file.dblclick()
  await eventually(async () => (await ipc(p, 'external_edit_list')).length === 1, 'external edit')
  assert.equal(await p.locator('.text-editor').count(), 0)
  const [edit] = await ipc(p, 'external_edit_list')
  assert.equal(edit.path, '/double-click.txt')
  await ipc(p, 'external_edit_finish', { token: edit.token })
  await press('编辑 double-click.txt')
  await p.getByRole('heading', { name: '远程编辑', exact: true }).waitFor()
  assert.equal(await p.getByLabel('远程文本').inputValue(), 'editable fixture')
  await press('关闭')
  await press('下载 double-click.txt')
  const download = p.getByRole('dialog', { name: '传输路径' })
  await download.waitFor()
  await download.getByRole('button', { name: '取消', exact: true }).click()
  console.log(
    'T201 single selection, direct external double-click, built-in edit and explicit download OK',
  )
})
