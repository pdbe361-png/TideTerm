import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fixture, login } from './fixture.mjs'
import { desktop } from './desktop.mjs'
import { click, eventually, ipc } from './ops.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-editor-250-'))
const program = join(directory, 'Programs', 'Microsoft VS Code')
mkdirSync(program, { recursive: true })
writeFileSync(join(program, 'Code.exe'), 'fixture editor')
await fixture(async (env) => {
  const clean = join(env.root, 'remote', 'a-clean.txt')
  const conflicting = join(env.root, 'remote', 'z-conflict.txt')
  const original = Array.from({ length: 320 }, (_, i) => 'fixture line ' + i)
  const remote = original.slice(),
    local = original.slice()
  remote[2] = 'remote first'
  local[2] = 'local first'
  remote[280] = 'remote last'
  local[280] = 'local last'
  writeFileSync(clean, 'clean fixture')
  writeFileSync(conflicting, original.join('\n'))
  await desktop(
    async function editorNavigation(p) {
      const state = (name, status) =>
        eventually(
          async () =>
            (await ipc(p, 'external_edit_list')).find(
              (row) => row.path.endsWith('/' + name) && row.status === status,
            ),
          name + ': ' + status,
          30_000,
        )
      await click(p, '终端设置')
      await click(p, '文件管理')
      await p.getByLabel('本地编辑器', { exact: true }).selectOption('vscode')
      await click(p, '保存设置')
      await login(p, env, 'password', true, false, true, 'Editor fixture')
      await click(p, '远程文件')
      const list = p.locator('.directory:not(.local):visible')
      await list.getByRole('button', { name: 'a-clean.txt', exact: true }).dblclick()
      await state('a-clean.txt', 'editing')
      await list.getByRole('button', { name: 'z-conflict.txt', exact: true }).dblclick()
      const edited = await state('z-conflict.txt', 'editing')
      writeFileSync(conflicting, remote.join('\n'))
      writeFileSync(edited.localPath, local.join('\n'))
      await state('z-conflict.txt', 'conflict')
      await click(p, '外部编辑')
      const center = p.getByRole('dialog', { name: '外部编辑' })
      const rows = center.locator('.external-edit-row')
      await eventually(async () => (await rows.count()) === 2, 'editor center refreshed')
      assert.equal(await rows.count(), 2)
      assert.match(await rows.first().innerText(), /z-conflict\.txt/)
      const search = center.getByLabel('搜索外部编辑文件')
      const filter = center.getByLabel('筛选编辑状态')
      await search.fill('a-clean')
      assert.equal(await rows.count(), 1)
      await filter.selectOption('attention')
      await center.getByText('没有符合筛选条件的编辑文件。', { exact: true }).waitFor()
      await search.fill('')
      await filter.selectOption('dirty')
      assert.equal(await rows.count(), 1)
      await rows.first().getByRole('button', { name: '对比远程版本' }).click()
      const diff = center.locator('.edit-compare')
      await diff.getByText('remote first', { exact: true }).waitFor()
      await diff.getByText('local first', { exact: true }).waitFor()
      assert.equal(await diff.getByText('remote last', { exact: true }).count(), 0)
      await diff.getByRole('button', { name: '下一处差异' }).click()
      await diff.getByText('remote last', { exact: true }).waitFor()
      await diff.getByText('local last', { exact: true }).waitFor()
      await diff.getByRole('button', { name: '上一处差异' }).click()
      await diff.getByText('remote first', { exact: true }).waitFor()
      assert.equal(readFileSync(conflicting, 'utf8'), remote.join('\n'))
      await click(p, '确认使用本地版本')
      await state('z-conflict.txt', 'synced')
      assert.equal(readFileSync(conflicting, 'utf8'), local.join('\n'))
      await filter.selectOption('all')
      await search.fill('a-clean')
      await rows.first().getByRole('button', { name: '定位编辑会话' }).click()
      await center.waitFor({ state: 'detached' })
      await list.waitFor()
      assert.match(await p.locator('.tab.active').innerText(), /Editor fixture/)
      console.log(
        'T250 external editing filters, conflict priority, independent change hunks and session navigation OK',
      )
    },
    { directory },
  )
})
