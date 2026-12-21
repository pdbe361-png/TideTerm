import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, mkdirSync, mkdtempSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click, eventually, ipc } from './ops.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-editor-236-'))
const program = join(directory, 'Programs', 'Microsoft VS Code')
mkdirSync(program, { recursive: true })
writeFileSync(join(program, 'Code.exe'), 'fixture editor')
const files = (p) => p.locator('.directory:not(.local):visible')
const editList = (p) => ipc(p, 'external_edit_list')
const state = (p, name, status) =>
  eventually(
    async () =>
      (await editList(p)).find((row) => row.path.endsWith('/' + name) && row.status === status),
    `${name}: ${status}`,
    30_000,
  )
const exactContent = (path, text) =>
  eventually(() => readFileSync(path, 'utf8') === text, 'remote content', 45_000)
const rowFor = (p, row) => p.locator(`[data-edit-token="${row.token}"]`)
await fixture(async (env) => {
  const big = join(env.root, 'remote', 'large-edit.log'),
    small = join(env.root, 'remote', 'merge.yaml')
  const original = 'original line\n'.repeat(240_000)
  const edited = 'saved line\n'.repeat(270_000)
  const restored = 'large retained fixture line\n'.repeat(125_000)
  writeFileSync(big, original)
  writeFileSync(small, 'port: 22\n')
  let formerCopy
  await desktop(
    async function externalConflictAndReconnect(p) {
      await click(p, '终端设置')
      await click(p, '文件管理')
      await p.getByLabel('本地编辑器', { exact: true }).selectOption('vscode')
      await click(p, '保存设置')
      await login(p, env, 'password', true, false, true, 'Edit reconnect fixture')
      await click(p, '远程文件')
      await files(p).getByRole('button', { name: 'large-edit.log', exact: true }).dblclick()
      const large = await state(p, 'large-edit.log', 'editing')
      assert.equal(readFileSync(large.localPath, 'utf8'), original)
      writeFileSync(large.localPath, edited)
      await exactContent(big, edited)
      await state(p, 'large-edit.log', 'synced')
      await files(p).getByRole('button', { name: 'merge.yaml', exact: true }).dblclick()
      const smallEdit = await state(p, 'merge.yaml', 'editing')
      writeFileSync(small, 'port: 50\n')
      writeFileSync(smallEdit.localPath, 'port: 60\n')
      await state(p, 'merge.yaml', 'conflict')
      await click(p, '外部编辑')
      const row = rowFor(p, smallEdit)
      await row.getByRole('button', { name: '对比远程版本', exact: true }).click()
      await p.locator('.edit-compare').getByText('port: 50', { exact: true }).waitFor()
      await p.locator('.edit-compare').getByText('port: 60', { exact: true }).waitFor()
      writeFileSync(small, 'port: 51\n')
      await click(p, '确认使用本地版本')
      await p.getByText('远程文件已发生修改，请先对比远程和本地版本。', { exact: true }).waitFor()
      assert.equal(readFileSync(small, 'utf8'), 'port: 51\n')
      await click(p, '返回')
      await row.getByRole('button', { name: '对比远程版本', exact: true }).click()
      await p.locator('.edit-compare').getByText('port: 51', { exact: true }).waitFor()
      await click(p, '确认使用本地版本')
      await state(p, 'merge.yaml', 'synced')
      assert.equal(readFileSync(small, 'utf8'), 'port: 60\n')
      await click(p, '关闭外部编辑')
      await env.cmd('drop')
      await state(p, 'merge.yaml', 'offline')
      writeFileSync(smallEdit.localPath, 'port: 61\n')
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      assert.equal(readFileSync(small, 'utf8'), 'port: 60\n')
      await click(p, '外部编辑')
      await row.getByRole('button', { name: '恢复编辑连接', exact: true }).click()
      const recovered = await state(p, 'merge.yaml', 'synced')
      assert.notEqual(recovered.target.connectionId, smallEdit.target.connectionId)
      assert.equal(readFileSync(small, 'utf8'), 'port: 61\n')
      await click(p, '关闭外部编辑')
      await env.cmd('drop')
      await state(p, 'large-edit.log', 'offline')
      formerCopy = large.localPath
      writeFileSync(formerCopy, restored)
      await eventually(
        async () => (await editList(p)).some((row) => row.token === large.token && row.dirty),
        'offline large draft',
      )
      assert.equal(readFileSync(big, 'utf8'), edited)
      console.log(
        'T236 large UTF-8 automatic upload, stale conflict preview blocked, explicit conflict resolution and new-generation rebinding OK',
      )
    },
    { directory },
  )
  assert.ok(existsSync(formerCopy))
  await desktop(
    async function restoreLargeExternalDraft(p) {
      await output(p, '中文回显')
      assert.ok(!existsSync(formerCopy))
      const db = new DatabaseSync(join(directory, 'tideterm.db'), { readOnly: true })
      try {
        const drafts = db.prepare('SELECT body FROM edit_drafts').all()
        assert.ok(drafts.some((row) => row.body.length > 1024 * 1024))
        assert.ok(
          drafts.every(
            (row) => !Buffer.from(row.body).includes(Buffer.from('large retained fixture line')),
          ),
        )
      } finally {
        db.close()
      }
      await p
        .locator('.profile')
        .filter({ hasText: 'Edit reconnect fixture' })
        .locator('button')
        .first()
        .dblclick()
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await click(p, '远程文件')
      await files(p).getByRole('button', { name: 'large-edit.log', exact: true }).dblclick()
      const prompt = p.getByRole('dialog', { name: '恢复外部草稿', exact: true })
      await prompt.waitFor()
      await prompt.getByRole('button', { name: '取消', exact: true }).click()
      assert.equal(readFileSync(big, 'utf8'), edited)
      await files(p).getByRole('button', { name: 'large-edit.log', exact: true }).dblclick()
      await prompt.getByRole('button', { name: '恢复草稿并打开', exact: true }).click()
      const row = await state(p, 'large-edit.log', 'synced')
      assert.equal(readFileSync(row.localPath, 'utf8'), restored)
      assert.equal(readFileSync(big, 'utf8'), restored)
      await ipc(p, 'external_edit_finish', { token: row.token })
      console.log(
        'T236 encrypted draft larger than 1 MiB survived process restart, explicit restore then verified upload passed',
      )
    },
    { directory, graceful: true },
  )
})
