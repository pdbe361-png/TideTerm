import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { back, center, click, eventually, ipc } from './ops.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-auto-editor-217-'))
const code = join(directory, 'Programs', 'Microsoft VS Code')
mkdirSync(code, { recursive: true })
writeFileSync(join(code, 'Code.exe'), 'fixture editor')
const files = (p) => p.locator('.directory:not(.local):visible')
const edits = (p) => ipc(p, 'external_edit_list')
async function status(p, token, state, dirty) {
  return eventually(
    async () =>
      (await edits(p)).find(
        (row) =>
          row.token === token &&
          row.status === state &&
          (dirty === undefined || row.dirty === dirty),
      ),
    `external edit ${state}`,
  )
}
async function content(path, expected) {
  for (let i = 0; i < 100 && readFileSync(path, 'utf8') !== expected; i++) await delay(100)
  assert.equal(readFileSync(path, 'utf8'), expected)
}

await fixture(async (env) => {
  const a = join(env.root, 'remote', 'auto-config.yaml')
  const b = join(env.root, 'remote', 'auto-service.conf')
  writeFileSync(a, 'port: 22\r\n')
  writeFileSync(b, 'service=old\n')
  await env.cmd('autoOwner')
  let offlineCopy
  await desktop(
    async function automaticExternalEdits(p) {
      await output(p, '中文回显')
      await click(p, '终端设置')
      await click(p, '文件管理')
      assert.equal(await p.getByLabel('远程文件激活操作').inputValue(), 'external')
      assert.equal(await p.getByLabel('本地编辑器保存后自动回传').isChecked(), true)
      await p.getByLabel('本地编辑器', { exact: true }).selectOption('vscode')
      await click(p, '保存设置')
      await login(p, env, 'password', true, false, true, 'Auto edit fixture')
      await click(p, '远程文件')
      const item = (name) => files(p).getByRole('button', { name, exact: true })
      await item('auto-config.yaml').click()
      assert.equal((await edits(p)).length, 0)
      await item('auto-config.yaml').dblclick()
      await eventually(async () => (await edits(p)).length === 1, 'first external edit')
      const [first] = await edits(p)
      assert.equal(await p.locator('.text-editor').count(), 0)
      assert.equal(basename(first.localPath), 'auto-config.yaml')
      assert.equal(readFileSync(first.localPath, 'utf8'), 'port: 22\r\n')
      await item('auto-config.yaml').dblclick()
      await delay(200)
      assert.equal((await edits(p)).length, 1)

      // Simulate a VS Code atomic replacement. No TideTerm save or return-to-window step.
      const temporary = first.localPath + '.save-fixture'
      writeFileSync(temporary, 'port: 23\n')
      renameSync(temporary, first.localPath)
      await content(a, 'port: 23\n')
      await status(p, first.token, 'synced', false)
      const listing = await ipc(p, 'ls_remote', { id: first.target, path: '/' })
      const attrs = listing.items.find((file) => file.name === 'auto-config.yaml')
      assert.equal(attrs.uid, 1201)
      assert.equal(attrs.gid, 1202)
      assert.equal(attrs.permissions & 0o777, 0o640)

      // If the server refuses ownership changes, leave the original untouched.
      await env.cmd('denyOwner')
      writeFileSync(first.localPath, 'port: 24\n')
      const denied = await status(p, first.token, 'error', true)
      assert.equal(denied.reason, 'owner')
      assert.equal(readFileSync(a, 'utf8'), 'port: 23\n')
      await env.cmd('allowOwner')
      await ipc(p, 'external_edit_retry', { token: first.token })
      await content(a, 'port: 24\n')
      await status(p, first.token, 'synced', false)
      await click(p, '关闭文件面板')
      writeFileSync(first.localPath, 'port: 24\n')
      await delay(100)
      writeFileSync(first.localPath, 'port: 25\n')
      await content(a, 'port: 25\n')
      await status(p, first.token, 'synced', false)

      // File saves remain local while the application is locked.
      const master = 'fixture-only-auto-edit-217'
      await center(p, '应用锁定')
      await p.getByLabel('启用主密码').check()
      await p.getByLabel('设置主密码', { exact: true }).fill(master)
      await p.getByLabel('确认新主密码', { exact: true }).fill(master)
      await click(p, '保存安全设置')
      await p.getByRole('status').filter({ hasText: '安全设置已保存' }).waitFor({ timeout: 15000 })
      await back(p)
      await click(p, '锁定应用')
      const lock = p.getByRole('dialog', { name: 'TideTerm 已锁定' })
      await lock.waitFor()
      writeFileSync(first.localPath, 'port: 26\n')
      await delay(1900)
      assert.equal(readFileSync(a, 'utf8'), 'port: 25\n')
      await lock.getByLabel('主密码').fill(master)
      await lock.getByRole('button', { name: '解锁', exact: true }).click()
      await lock.waitFor({ state: 'hidden' })
      await content(a, 'port: 26\n')
      await status(p, first.token, 'synced', false)
      await center(p, '应用锁定')
      await p.getByLabel('启用主密码').uncheck()
      await p.getByLabel('当前主密码').fill(master)
      await click(p, '保存安全设置')
      await p.getByRole('status').filter({ hasText: '安全设置已保存' }).waitFor({ timeout: 15000 })
      await back(p)

      await click(p, '远程文件')
      await files(p)
        .locator('.row')
        .filter({ hasText: 'auto-service.conf' })
        .locator('[data-column=modified]')
        .dblclick()
      await eventually(async () => (await edits(p)).length === 2, 'second external edit')
      const second = (await edits(p)).find((row) => row.token !== first.token)
      writeFileSync(first.localPath, 'port: 27\n')
      writeFileSync(second.localPath, 'service=new\r\n')
      await Promise.all([content(a, 'port: 27\n'), content(b, 'service=new\r\n')])
      await status(p, first.token, 'synced', false)
      await status(p, second.token, 'synced', false)

      // An independent remote edit must block automatic replacement.
      writeFileSync(a, 'port: 99\n')
      writeFileSync(first.localPath, 'port: local-draft\n')
      await status(p, first.token, 'conflict', true)
      assert.equal(readFileSync(a, 'utf8'), 'port: 99\n')
      await click(p, '外部编辑')
      await p.locator('.external-edit-center').waitFor()
      const row = p.locator(`[data-edit-token="${first.token}"]`)
      await row.locator('[data-edit-status=conflict]').waitFor()
      await p.screenshot({ path: 'test-results/phase115-auto-edit.png' })
      await row.getByRole('button', { name: '重新核对并同步' }).click()
      await delay(1600)
      assert.equal(readFileSync(a, 'utf8'), 'port: 99\n')
      await row.getByRole('button', { name: '结束并保留草稿' }).click()
      await row.waitFor({ state: 'detached' })
      assert.equal(existsSync(first.localPath), false)
      await click(p, '关闭外部编辑')
      await click(p, '编辑 auto-config.yaml')
      await click(p, '恢复外部草稿')
      await p.getByText('远程版本已变化，只能复制草稿。').waitFor()
      await click(p, '关闭')
      await click(p, '放弃修改')

      // Do not bind an old external copy to a replacement connection automatically.
      await env.cmd('drop')
      await status(p, second.token, 'offline', false)
      offlineCopy = second.localPath
      writeFileSync(offlineCopy, 'service=offline-draft\n')
      await status(p, second.token, 'offline', true)
      assert.equal(readFileSync(b, 'utf8'), 'service=new\r\n')
      console.log(
        'T217/T218 direct VS Code open, atomic saves, owner/mode retention and refusal, hidden panel, lock pause, multiple files, remote conflict and offline preservation OK',
      )
    },
    { directory },
  )

  assert.ok(existsSync(offlineCopy), 'registered local copy survives unexpected application exit')
  await desktop(
    async function recoveredAutomaticDraft(p) {
      assert.equal(existsSync(offlineCopy), false)
      const db = new DatabaseSync(join(directory, 'tideterm.db'), { readOnly: true })
      try {
        const blobs = db.prepare('SELECT body FROM edit_drafts').all()
        assert.equal(blobs.length, 2)
        assert.ok(
          blobs.every((row) => !Buffer.from(row.body).includes(Buffer.from('offline-draft'))),
        )
      } finally {
        db.close()
      }
      await p
        .locator('.profile')
        .filter({ hasText: 'Auto edit fixture' })
        .locator('button')
        .first()
        .dblclick()
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await click(p, '远程文件')
      await click(p, '编辑 auto-service.conf')
      await click(p, '恢复外部草稿')
      await p.getByText('已恢复本机草稿，请对比后保存。').waitFor()
      await p.getByText('+ service=offline-draft', { exact: true }).waitFor()
      assert.equal(readFileSync(b, 'utf8'), 'service=new\r\n')
      console.log(
        'T218 offline and abnormal-exit draft encrypted, recoverable after restart without uploading to a new connection',
      )
    },
    { directory, graceful: true },
  )
})
