import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, eventually, ipc } from './ops.mjs'
import { pathTo } from './files.mjs'

await fixture(async (env) => {
  const directory = mkdtempSync(join(tmpdir(), 'TideTerm-file-columns-'))
  const local = join(env.root, 'local')
  mkdirSync(local)
  for (let n = 0; n < 2500; n++) writeFileSync(join(local, `item-${n}.txt`), String(n))
  writeFileSync(join(env.root, 'remote', 'remote.txt'), 'fixture')
  let remoteView, localView
  const prefs = async (p) => ipc(p, 'workspace_preferences')
  await desktop(
    async function configurableFileColumns(p) {
      await login(p, env, 'password', true, false, true, 'Column custom fixture')
      await click(p, '远程文件')
      const remote = p.locator('.directory:not(.local):visible')
      await remote.getByRole('button', { name: 'remote.txt', exact: true }).waitFor()
      await remote.getByRole('button', { name: '远程列设置', exact: true }).click()
      await remote.getByLabel('显示列 权限', { exact: true }).uncheck()
      await remote.getByRole('button', { name: '向前移动列 大小', exact: true }).click()
      await remote
        .getByRole('group', { name: '远程自定义列' })
        .getByRole('button', { name: '关闭', exact: true })
        .click()
      remoteView = await eventually(async () => {
        const data = (await prefs(p)).filesRemoteView
        return data.hiddenColumns?.includes('permissions') && data.columns?.[2] === 'size'
          ? data
          : undefined
      }, 'remote reordered and hidden columns')
      assert.equal(await remote.locator('.column-header [data-column=permissions]').count(), 0)
      assert.deepEqual(
        await remote
          .locator('.column-header [data-column]')
          .evaluateAll((rows) => rows.map((row) => row.dataset.column)),
        ['name', 'modified', 'size', 'type', 'owner', 'group'],
      )
      await click(p, '双栏文件管理')
      await pathTo(p, '本地', local)
      const pane = p.locator('.directory.local:visible')
      await pane.getByRole('button', { name: 'item-0.txt', exact: true }).waitFor()
      assert.ok((await pane.locator('.row').count()) < 100)
      assert.equal(await pane.locator('.file-table').getAttribute('aria-rowcount'), '2501')
      await pane.getByRole('button', { name: 'item-0.txt', exact: true }).press('End')
      await pane.getByRole('button', { name: 'item-2499.txt', exact: true }).waitFor()
      assert.ok(
        await pane
          .getByRole('button', { name: 'item-2499.txt', exact: true })
          .evaluate((node) => node === document.activeElement),
      )
      await pane.getByRole('button', { name: 'item-2499.txt', exact: true }).press('Shift+ArrowUp')
      await pane.getByText('已选 2', { exact: true }).waitFor()
      await pane.getByLabel('本地文件筛选', { exact: true }).fill('item-1234.txt')
      await pane.getByRole('button', { name: 'item-1234.txt', exact: true }).waitFor()
      await pane.getByText('已选 0', { exact: true }).waitFor()
      await pane.getByRole('button', { name: '本地列设置', exact: true }).click()
      await pane.getByLabel('显示列 所有者', { exact: true }).uncheck()
      localView = await eventually(async () => {
        const data = (await prefs(p)).filesLocalView
        return data.hiddenColumns?.includes('owner') ? data : undefined
      }, 'local independent columns')
      assert.deepEqual((await prefs(p)).filesRemoteView, remoteView)
      await pane
        .getByRole('group', { name: '本地自定义列' })
        .getByRole('button', { name: '关闭', exact: true })
        .click()
      console.log(
        'T235 2500 file listing bounded DOM, keyboard End and range, filter, column visibility/order and independent preferences',
      )
    },
    { directory, graceful: true },
  )
  await desktop(
    async function restoredFileColumns(p) {
      await output(p, '中文回显')
      assert.deepEqual((await prefs(p)).filesLocalView, localView)
      assert.deepEqual((await prefs(p)).filesRemoteView, remoteView)
      console.log('T235 native column preferences persisted across restart')
    },
    { directory, graceful: true },
  )
})
