import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import { pathTo } from './files.mjs'
import { writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
await fixture(async (env) => {
  let directory
  const remote = join(env.root, 'remote'),
    local = join(env.root, 'downloads')
  mkdirSync(local)
  const bytes = Buffer.alloc(5 * 1024 * 1024, 42)
  const name = 'recovery-unique.bin',
    dest = join(remote, name),
    bad = 'broken.bin'
  writeFileSync(join(local, name), bytes)
  writeFileSync(join(remote, bad), bytes)
  const check = () => {
    const db = new DatabaseSync(join(directory, 'tideterm.db'), { readOnly: true })
    const rows = db.prepare('SELECT body FROM transfer_resume').all()
    db.close()
    for (const r of rows) assert.ok(!Buffer.from(r.body).includes(Buffer.from(name)))
    return rows.length
  }
  await desktop(
    async function saveTransfer(p, root) {
      directory = root
      await login(p, env, 'password', true, false, true, 'recovery')
      await click(p, '远程文件')
      await click(p, '双栏文件管理')
      await pathTo(p, '本地', local)
      await env.cmd('slowFiles')
      async function pause() {
        await p.waitForFunction(() => document.querySelector('.files progress')?.value > 1024 * 512)
        await click(p, '暂停传输')
      }
      await p
        .locator('.directory.local')
        .getByRole('button', { name: '上传 ' + name, exact: true })
        .click()
      await click(p, '开始上传')
      await pause()
      await p.locator('.task[data-status=paused]').first().waitFor()
      await p
        .locator('.directory:not(.local)')
        .getByRole('button', { name: '下载 ' + bad, exact: true })
        .click()
      await p.getByPlaceholder('填写完整路径或点击选择').fill(join(local, bad))
      await click(p, '开始下载')
      await pause()
      await p.locator('.task[data-status=paused]').nth(1).waitFor()
      assert.equal(check(), 2)
    },
    { graceful: true },
  )
  assert.ok(!existsSync(dest))
  const broken = join(
    local,
    readdirSync(local).find((n) => n.endsWith('.part')),
  )
  const content = readFileSync(broken)
  content[0] ^= 255
  writeFileSync(broken, content)
  await env.cmd('fastFiles')
  await desktop(
    async function restoreTransfer(p) {
      await p
        .locator('.profile')
        .filter({ hasText: 'recovery' })
        .locator('button')
        .first()
        .dblclick()
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await click(p, '远程文件')
      await p.getByText('续传记录 · 2', { exact: true }).waitFor()
      assert.equal(await p.locator('dialog[aria-label=核对中断传输]').isVisible(), false)
      await click(p, '续传记录 · 2')
      assert.ok(!existsSync(dest))
      assert.equal(await p.locator('.task').count(), 0)
      const restore = (file) =>
        p.locator('dialog article').filter({ hasText: file }).getByText('核对并续传').click()
      await env.cmd('offsetReset')
      await restore(name)
      await p.locator('.task[data-status=done]').waitFor({ timeout: 30000 })
      assert.ok((await env.cmd('offsets')).write[0] > 0)
      assert.ok(readFileSync(dest).equals(bytes))
      await click(p, '续传记录 · 1')
      await restore(bad)
      await p.locator('.task[data-status=failed]').filter({ hasText: '校验失败' }).waitFor()
      assert.equal(check(), 0)
      assert.ok(!existsSync(join(local, bad)))
      assert.ok(readFileSync(broken).equals(content))
      console.log(
        'T109 paused upload and download, encrypted metadata, restart, manual resume at nonzero offset, corrupted part blocked and records cleared OK',
      )
    },
    { directory, graceful: true },
  )
})
