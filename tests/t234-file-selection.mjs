import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { filesTest } from './files.mjs'
import { click } from './ops.mjs'

await filesTest(async ({ p, local, remote, start }) => {
  const names = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt']
  for (const name of names) {
    writeFileSync(join(local, name), 'local ' + name)
    writeFileSync(join(remote, name), 'remote ' + name)
  }
  await start()
  const left = p.locator('.directory.local:visible'),
    right = p.locator('.directory:not(.local):visible')
  const nameButton = (pane, name) => pane.getByRole('button', { name, exact: true })
  const selected = (pane) =>
    pane
      .locator('.row input:checked')
      .evaluateAll((inputs) =>
        inputs.map((input) => input.getAttribute('aria-label').split(' ').at(-1)),
      )
  const checkbox = (pane, side, name) =>
    pane.getByLabel('选择' + side + ' ' + name, { exact: true })
  await checkbox(left, '本地', 'a.txt').check()
  await checkbox(left, '本地', 'c.txt').check()
  assert.deepEqual(await selected(left), ['a.txt', 'c.txt'])
  await checkbox(left, '本地', 'c.txt').click({ modifiers: ['Shift'] })
  assert.deepEqual(await selected(left), ['c.txt'])
  await checkbox(left, '本地', 'c.txt').uncheck()
  assert.deepEqual(await selected(left), [])
  await nameButton(left, 'a.txt').click()
  assert.deepEqual(await selected(left), ['a.txt'])
  await nameButton(left, 'c.txt').click({ modifiers: ['Control'] })
  assert.deepEqual(await selected(left), ['a.txt', 'c.txt'])
  await nameButton(left, 'e.txt').click({ modifiers: ['Shift'] })
  assert.deepEqual(await selected(left), ['c.txt', 'd.txt', 'e.txt'])
  await nameButton(left, 'a.txt').click({ modifiers: ['Control', 'Shift'] })
  assert.deepEqual(await selected(left), names)
  await nameButton(left, 'b.txt').click({ button: 'right' })
  const menu = p.getByRole('menu', { name: '本地文件右键菜单' })
  await menu.getByText('复制所选路径', { exact: true }).waitFor()
  await menu.getByText('上传所选', { exact: true }).click()
  const preview = p.getByRole('dialog', { name: '批量传输预览' })
  await preview.getByText(/5 个文件/).waitFor()
  await preview.getByRole('button', { name: '取消', exact: true }).click()
  assert.deepEqual(await selected(left), names)
  await nameButton(right, 'c.txt').click()
  await nameButton(right, 'c.txt').press('Shift+ArrowDown')
  assert.deepEqual(await selected(right), ['c.txt', 'd.txt'])
  await nameButton(right, 'd.txt').press('Control+a')
  assert.equal((await selected(right)).length, 6)
  await right.getByRole('button', { name: '下载所选', exact: true }).click()
  await preview.getByText(/5 个文件 · 1 个目录/).waitFor()
  await preview.getByRole('button', { name: '取消', exact: true }).click()
  await click(p, '双栏文件管理')
  await nameButton(right, 'a.txt').click()
  await nameButton(right, 'c.txt').click({ modifiers: ['Control'] })
  await right.getByText('已选 2', { exact: true }).waitFor()
  await nameButton(right, 'a.txt').click({ button: 'right' })
  await p
    .getByRole('menu', { name: '远程文件右键菜单' })
    .getByText('下载所选', { exact: true })
    .waitFor()
  await p.keyboard.press('Escape')
  await nameButton(right, 'a.txt').press('F2')
  assert.equal(await p.getByRole('dialog', { name: '远程文件操作' }).count(), 0)
  await nameButton(right, 'a.txt').click()
  await nameButton(right, 'a.txt').press('F2')
  await p.getByRole('dialog', { name: '远程文件操作' }).waitFor()
  await p
    .getByRole('dialog', { name: '远程文件操作' })
    .getByRole('button', { name: '取消', exact: true })
    .click()
  console.log(
    'T234 local/remote Ctrl, Shift, combined range, keyboard, selected context menu, batch preview and safe single-file rename in both layouts',
  )
})
