import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, eventually, ipc } from './ops.mjs'
import { pathTo } from './files.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-file-widths-225-'))
const local = join(directory, 'local')
mkdirSync(local)
writeFileSync(join(local, 'local-width.txt'), 'fixture')
const remote = (p) => p.locator('.directory:not(.local):visible')
const localPane = (p) => p.locator('.directory.local:visible')
const handle = (pane, label) =>
  pane.getByRole('separator', { name: '调整列宽 ' + label, exact: true })
const column = (pane, key) => pane.locator(`.column-header [data-column=${key}]`)
const width = (pane, key) => column(pane, key).evaluate((el) => el.offsetWidth)
const view = async (p, side = 'Remote') =>
  (await ipc(p, 'workspace_preferences'))[`files${side}View`]

await fixture(async (env) => {
  const longName = 'a-long-file-name-for-testing-automatic-column-fit-and-resize.txt'
  writeFileSync(join(env.root, 'remote', longName), 'fixture')
  let remoteWidths, localWidths
  await desktop(
    async function adjustableColumns(p) {
      await login(p, env, 'password', true, false, true, 'Column resize fixture')
      await click(p, '远程文件')
      const pane = remote(p)
      await pane.getByRole('button', { name: longName, exact: true }).waitFor()
      const initial = await width(pane, 'name')
      const separator = handle(pane, '名称')
      await separator.scrollIntoViewIfNeeded()
      const bounds = await separator.boundingBox()
      await p.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      await p.mouse.down()
      await p.mouse.move(bounds.x + bounds.width / 2 - 65, bounds.y + bounds.height / 2, {
        steps: 9,
      })
      await p.mouse.up()
      await eventually(async () => (await view(p)).widths?.name, 'saved drag width')
      const shrunk = await width(pane, 'name')
      assert.ok(shrunk < initial - 20 && shrunk >= 96)
      assert.equal(await column(pane, 'name').getAttribute('aria-sort'), 'ascending')
      assert.equal(
        await pane
          .locator('.row .file-name')
          .first()
          .evaluate((el) => el.offsetWidth),
        shrunk,
      )
      await click(p, '放大文件面板')
      assert.equal(await width(pane, 'name'), shrunk)

      await handle(pane, '名称').dblclick()
      await eventually(
        async () => (await view(p)).widths?.name > shrunk + 80,
        'auto-fit long file name',
      )
      const fitted = await width(pane, 'name')
      assert.ok(fitted > shrunk + 80)
      await handle(pane, '修改时间').press('ArrowLeft')
      await eventually(async () => (await view(p)).widths?.modified, 'keyboard resize')
      const modified = await width(pane, 'modified')
      await column(pane, 'modified').getByRole('button').click()
      assert.equal(await column(pane, 'modified').getAttribute('aria-sort'), 'ascending')
      assert.equal(await width(pane, 'modified'), modified)

      await handle(pane, '名称').press('Home')
      await eventually(async () => !(await view(p)).widths?.name, 'reset individual width')
      assert.equal((await view(p)).widths.modified, modified)
      await column(pane, 'modified').click({ button: 'right' })
      await p.getByText('恢复默认列宽', { exact: true }).click()
      await eventually(async () => !(await view(p)).widths, 'reset all widths')

      await handle(pane, '名称').press('ArrowLeft')
      await handle(pane, '大小').press('ArrowRight')
      remoteWidths = await eventually(async () => {
        const widths = (await view(p)).widths
        return widths?.name && widths?.size ? widths : undefined
      }, 'two remote column widths')
      await p.screenshot({ path: 'test-results/phase116-file-widths.png' })
      await click(p, '双栏文件管理')
      await pathTo(p, '本地', local)
      const localList = localPane(p)
      await localList.getByRole('button', { name: 'local-width.txt', exact: true }).waitFor()
      await handle(localList, '名称').press('ArrowRight')
      localWidths = await eventually(
        async () => (await view(p, 'Local')).widths,
        'independent local width',
      )
      assert.deepEqual((await view(p)).widths, remoteWidths)
      assert.equal(await width(localList, 'name'), localWidths.name)
      console.log(
        'T225 drag in narrow panel, auto-fit, keyboard resize/reset, sorting, and local/remote width independence OK',
      )
    },
    { directory, graceful: true },
  )
  await desktop(
    async function rememberedColumnWidths(p) {
      await output(p, '中文回显')
      assert.deepEqual((await view(p)).widths, remoteWidths)
      assert.deepEqual((await view(p, 'Local')).widths, localWidths)
      await p
        .locator('.profile')
        .filter({ hasText: 'Column resize fixture' })
        .locator('button')
        .first()
        .dblclick()
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await click(p, '远程文件')
      await column(remote(p), 'name').waitFor()
      await column(localPane(p), 'name').waitFor()
      assert.equal(await width(remote(p), 'name'), remoteWidths.name)
      assert.equal(await width(remote(p), 'size'), remoteWidths.size)
      assert.equal(await width(localPane(p), 'name'), localWidths.name)
      console.log('T226 adjusted column widths restored independently after restart')
    },
    { directory, graceful: true },
  )
})
