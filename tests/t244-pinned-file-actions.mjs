import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { filesTest, pathTo } from './files.mjs'
import { click } from './ops.mjs'

await filesTest(async ({ p, remote, local, start }) => {
  writeFileSync(join(remote, 'pinned.txt'), 'fixture')
  writeFileSync(join(local, 'local-pinned.txt'), 'fixture')
  await start()
  await pathTo(p, '本地', local)
  const check = async (pane, name) => {
    const row = pane.locator('.row').filter({ has: p.getByRole('button', { name, exact: true }) })
    await row.waitFor()
    const entry = pane.locator('.entries')
    const metrics = () =>
      row.evaluate((el) => {
        const container = el.closest('.entries')
        const table = el.closest('.file-table')
        const actions = el.querySelector('.row-actions').getBoundingClientRect()
        const header = table.querySelector('.column-label').getBoundingClientRect()
        const file = el.querySelector('.file-name').getBoundingClientRect()
        const right = container.getBoundingClientRect().left + container.clientWidth
        return {
          actionRight: actions.right,
          headerRight: header.right,
          right,
          filename: file.left,
          scroll: container.scrollLeft,
          max: container.scrollWidth - container.clientWidth,
        }
      })
    await pane.getByRole('separator', { name: '调整列宽 名称', exact: true }).press('ArrowRight')
    await entry.evaluate((el) => {
      el.scrollLeft = 0
    })
    const initial = await metrics()
    assert.ok(initial.max > 25, 'test requires horizontal overflow')
    for (const fraction of [0.35, 0.7, 1, 0]) {
      await entry.evaluate((el, part) => {
        el.scrollLeft = (el.scrollWidth - el.clientWidth) * part
      }, fraction)
      const current = await metrics()
      assert.ok(Math.abs(current.actionRight - current.headerRight) < 2, JSON.stringify(current))
      assert.ok(Math.abs(current.right - current.actionRight) <= 5, JSON.stringify(current))
      assert.ok(Math.abs(current.actionRight - initial.actionRight) <= 5, JSON.stringify(current))
      if (fraction)
        assert.ok(
          current.filename < initial.filename - 15,
          'file data moves beneath pinned actions',
        )
    }
    return row
  }
  const remotePane = p.locator('.directory:not(.local):visible')
  const localPane = p.locator('.directory.local:visible')
  await check(localPane, 'local-pinned.txt')
  await check(remotePane, 'pinned.txt')
  await click(p, '双栏文件管理')
  const remoteRow = await check(remotePane, 'pinned.txt')
  await remoteRow.getByRole('button', { name: '操作 pinned.txt', exact: true }).click()
  await p.getByRole('dialog', { name: '远程文件操作' }).waitFor()
  await click(p, '取消')
  console.log(
    'T244 local/remote actions and header pinned during horizontal scrolling; action usable in single pane',
  )
})
