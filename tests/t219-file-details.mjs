import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, eventually, ipc } from './ops.mjs'
import { pathTo } from './files.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-details-219-'))
const local = join(directory, 'local')
mkdirSync(local)
const rows = ['detail-old.js', 'detail-new.json', 'detail-middle.md']
function populate(path) {
  for (const [i, name] of rows.entries()) {
    const file = join(path, name)
    writeFileSync(file, 'x'.repeat([25, 5, 15][i]))
    const time = new Date(Date.UTC(2024, 0, [1, 3, 2][i]))
    utimesSync(file, time, time)
  }
}
populate(local)
const remote = (p) => p.locator('.directory:not(.local):visible')
const names = (pane) =>
  pane
    .locator('.row .file-name')
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
async function filter(p, side) {
  await p.getByLabel(side + '文件筛选').fill('detail-')
}

await fixture(async (env) => {
  populate(join(env.root, 'remote'))
  await desktop(
    async function detailedFiles(p) {
      await login(p, env, 'password', true, false, true, 'Details fixture')
      await click(p, '远程文件')
      const pane = remote(p)
      await pane.getByRole('button', { name: rows[0], exact: true }).waitFor()
      await click(p, '放大文件面板')
      await p.locator('.workspace-dock.full-file').waitFor()
      await filter(p, '远程')
      assert.equal(await pane.getByRole('columnheader').count(), 7)
      const row = pane.locator('.row').filter({ hasText: rows[0] })
      const originalTime = new Date(Date.UTC(2024, 0, 1))
      const displayDate = `${originalTime.getFullYear()}-${String(originalTime.getMonth() + 1).padStart(2, '0')}-${String(originalTime.getDate()).padStart(2, '0')}`
      assert.ok(
        (await row.locator('[data-column=modified]').innerText()).startsWith(displayDate + ' '),
      )
      assert.equal(await row.locator('[data-column=type]').innerText(), 'JavaScript')
      assert.equal(await row.locator('[data-column=size]').innerText(), '25 B')
      assert.match(await row.locator('[data-column=permissions]').innerText(), /^-[rwx-]{9}$/)
      assert.notEqual(await row.locator('[data-column=owner]').innerText(), '—')
      assert.notEqual(await row.locator('[data-column=group]').innerText(), '—')
      const modified = pane
        .locator('.column-header')
        .getByRole('button', { name: '修改时间', exact: true })
      await modified.click()
      assert.deepEqual(await names(pane), [rows[0], rows[2], rows[1]])
      await modified.click()
      assert.deepEqual(await names(pane), [rows[1], rows[2], rows[0]])
      await p.screenshot({ path: 'test-results/phase115-file-details.png' })
      await click(p, '关闭文件面板')
      await click(p, '远程文件')
      await p.locator('.workspace-dock.full-file').waitFor()
      assert.equal(await p.getByLabel('远程排序').inputValue(), 'modified')
      await p.getByLabel('远程紧凑列表').click()
      assert.equal(await pane.locator('.column-header').count(), 0)
      await p.getByLabel('远程详细列表').click()
      await pane.locator('.column-header').waitFor()
      await click(p, '双栏文件管理')
      await pathTo(p, '本地', local)
      await filter(p, '本地')
      await p.getByLabel('本地排序').selectOption('size')
      assert.deepEqual(await names(p.locator('.directory.local:visible')), [
        rows[0],
        rows[2],
        rows[1],
      ])
      assert.equal(await p.getByLabel('远程排序').inputValue(), 'modified')
      await p.getByLabel('本地紧凑列表').click()
      await eventually(async () => {
        const state = await ipc(p, 'workspace_preferences')
        return (
          state.filesRemoteView?.sort === 'modified' &&
          state.filesLocalView?.sort === 'size' &&
          !state.filesLocalView.details &&
          state.filesRemoteView.details &&
          state.filesExpanded
        )
      }, 'saved file view preferences')
      console.log(
        'T219/T220 native details, columns, remote metadata, header sort in both directions, full-size single pane and separate local preferences OK',
      )
    },
    { directory, graceful: true },
  )

  await desktop(
    async function restoredFileView(p) {
      await output(p, '中文回显')
      const state = await ipc(p, 'workspace_preferences')
      assert.deepEqual(state.filesRemoteView, { details: true, sort: 'modified' })
      assert.deepEqual(state.filesLocalView, { details: false, sort: 'size' })
      assert.equal(state.filesExpanded, true)
      await p
        .locator('.profile')
        .filter({ hasText: 'Details fixture' })
        .locator('button')
        .first()
        .dblclick()
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await click(p, '远程文件')
      await remote(p).locator('.column-header').waitFor()
      assert.equal(await p.getByLabel('远程排序').inputValue(), 'modified')
      assert.equal(await p.getByLabel('本地排序').inputValue(), 'size')
      assert.equal(await p.locator('.directory.local .column-header').count(), 0)
      console.log('T220 local and remote view/sort preferences persist after restart')
    },
    { directory, graceful: true },
  )
})
