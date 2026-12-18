import { filesTest } from './files.mjs'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'
import assert from 'node:assert/strict'
import { click, ipc } from './ops.mjs'

await filesTest(async ({ p, start, press, remote, local }) => {
  const source = join(remote, '运维', '日志')
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, 'notice.txt'), 'safe content')
  mkdirSync(join(local, '本地目录'))
  writeFileSync(join(local, '本地目录', 'local.txt'), 'local data')
  await start()
  const r = p.locator('.directory:not(.local)'),
    l = p.locator('.directory.local')
  const file = (pane, name) => pane.locator('.entries').getByTitle(name, { exact: true })
  const at = (side, path) =>
    p.waitForFunction(
      ([label, value]) =>
        document.querySelector('input[aria-label="' + label + '目录"]').value === value,
      [side, path],
    )
  const right = async (pane, name, label) => {
    await file(pane, name).click({ button: 'right' })
    const menu = p.getByRole('menu', { name: label + '文件右键菜单' })
    await menu.waitFor()
    return menu
  }
  await file(r, '运维').click()
  await at('远程', '/运维')
  await file(r, '日志').click()
  await at('远程', '/运维/日志')
  const rTrail = p.getByRole('navigation', { name: '远程路径面包屑' })
  assert.deepEqual(await rTrail.locator('button').allTextContents(), ['/', '运维', '日志'])
  await rTrail.getByRole('button', { name: '远程转到 运维' }).click()
  await at('远程', '/运维')
  await file(l, '本地目录').click()
  await at('本地', join(local, '本地目录'))
  const lTrail = p.getByRole('navigation', { name: '本地路径面包屑' })
  await lTrail.getByRole('button', { name: '本地转到 ' + basename(local), exact: true }).click()
  await at('本地', local)
  await file(r, '日志').click()
  await at('远程', '/运维/日志')
  await p.evaluate(() => {
    window.fileCopies = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (value) => window.fileCopies.push(value) },
    })
  })
  let menu = await right(r, 'notice.txt', '远程')
  await menu.getByRole('menuitem', { name: '复制完整路径' }).click()
  await p.waitForFunction(() => window.fileCopies.includes('/运维/日志/notice.txt'))
  menu = await right(r, 'notice.txt', '远程')
  await menu.getByRole('menuitem', { name: '删除', exact: true }).click()
  const dialog = p.getByRole('dialog', { name: '远程文件操作' })
  await dialog.getByText(/属主 UID/).waitFor()
  await dialog.getByRole('button', { name: '预览操作' }).click()
  await dialog.getByRole('button', { name: '确认删除' }).waitFor()
  await dialog.getByRole('button', { name: '返回' }).click()
  await dialog.getByRole('button', { name: '取消' }).click()
  assert.equal(readFileSync(join(source, 'notice.txt'), 'utf8'), 'safe content')
  menu = await right(r, 'notice.txt', '远程')
  await menu.getByRole('menuitem', { name: '重命名' }).click()
  await dialog.getByText(/属主 UID/).waitFor()
  await dialog.getByLabel('操作目标').fill('renamed.txt')
  await dialog.getByRole('button', { name: '预览操作' }).click()
  await dialog.getByRole('button', { name: '确认重命名' }).click()
  await file(r, 'renamed.txt').waitFor()
  assert.ok(!existsSync(join(source, 'notice.txt')))
  assert.equal(readFileSync(join(source, 'renamed.txt'), 'utf8'), 'safe content')
  menu = await right(l, '本地目录', '本地')
  assert.equal(await menu.getByRole('menuitem', { name: '删除', exact: true }).count(), 0)
  await p.keyboard.press('Escape')
  await press('终端设置')
  await press('文件管理')
  await p.getByLabel('目录打开方式').selectOption('double')
  await p.getByLabel('文件激活方式').selectOption('double')
  await p.getByLabel('远程文件激活操作').selectOption('edit')
  await p.getByLabel('本地文件激活操作').selectOption('select')
  await press('保存设置')
  await p.locator('.preferences').waitFor({ state: 'hidden' })
  await rTrail.getByRole('button', { name: '远程转到 运维' }).click()
  await at('远程', '/运维')
  await file(r, '日志').click()
  assert.equal(await p.getByLabel('远程目录', { exact: true }).inputValue(), '/运维')
  await file(r, '日志').dblclick()
  await at('远程', '/运维/日志')
  await file(r, 'renamed.txt').click()
  assert.equal(await p.getByRole('dialog', { name: '传输路径' }).count(), 0)
  assert.equal(await p.getByTitle('关闭编辑器').count(), 0)
  await file(r, 'renamed.txt').dblclick()
  await p.getByTitle('关闭编辑器').waitFor()
  await p.getByTitle('关闭编辑器').click()
  await p.getByTitle('关闭编辑器').waitFor({ state: 'hidden' })
  await file(l, '本地目录').dblclick()
  await at('本地', join(local, '本地目录'))
  await file(l, 'local.txt').dblclick()
  assert.ok(await p.getByLabel('选择本地 local.txt').isChecked())
  assert.equal(await p.getByRole('dialog', { name: '传输路径' }).count(), 0)
  await l.getByLabel('上传 local.txt', { exact: true }).click()
  const transfer = p.getByRole('dialog', { name: '传输路径' })
  await transfer.waitFor()
  await transfer.getByRole('button', { name: '取消' }).click()
  assert.ok(!existsSync(join(source, 'local.txt')))
  const pref = JSON.parse(await ipc(p, 'terminal_preferences'))
  assert.equal(pref.fileActivation, 'double')
  assert.equal(pref.remoteFileAction, 'edit')
  menu = await right(r, 'renamed.txt', '远程')
  await p.screenshot({ path: 'test-results/094-file-menu.png' })
  await p.keyboard.press('Escape')
  console.log(
    'T156 POSIX/local breadcrumbs, copied exact path, remote delete preview cancel, rename, single/double action, local selection and transfer guard OK',
  )
})
