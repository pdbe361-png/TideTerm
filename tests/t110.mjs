import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click } from './ops.mjs'
import { pathTo } from './files.mjs'
import { DatabaseSync } from 'node:sqlite'
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await fixture(async (env) => {
  const file = 'after-stop.bin',
    local = join(env.root, 'local'),
    remote = join(env.root, 'remote', file)
  mkdirSync(local)
  const content = Buffer.alloc(4 * 1024 * 1024, 135)
  writeFileSync(join(local, file), content)
  let directory
  await desktop(async function interrupted(p, root) {
    directory = root
    await login(p, env, 'password', true, false, true, 'saved')
    await click(p, '传输中心')
    await p.getByLabel('单任务限速').fill('512')
    await click(p, '应用限速')
    await click(p, '关闭传输中心')
    await click(p, '远程文件')
    await click(p, '双栏文件管理')
    await pathTo(p, '本地', local)
    await click(p, file)
    await click(p, '开始上传')
    await p.waitForFunction(() => document.querySelector('.files progress')?.value > 512 * 1024)
    const db = new DatabaseSync(join(root, 'tideterm.db'), { readOnly: true })
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transfer_resume').get().n, 1)
    db.close()
    // desktop() ends only its own disposable test process without a graceful shutdown.
  })
  await desktop(
    async function afterStop(p) {
      await login(p, env, 'password', false, false, true, 'other')
      await click(p, '远程文件')
      await click(p, '续传记录')
      await p.getByText(/当前会话没有待恢复/).waitFor()
      await click(p, '关闭')
      await click(p, '关闭文件面板')
      await p.locator('.profile').filter({ hasText: 'saved' }).locator('button').first().dblclick()
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await click(p, '远程文件')
      await click(p, '续传记录 · 1')
      assert.ok(!existsSync(remote))
      await env.cmd('offsetReset')
      await click(p, '核对并续传')
      await p.locator('.task[data-status=done]').waitFor({ timeout: 30000 })
      assert.ok((await env.cmd('offsets')).write[0] > 0)
      assert.ok(readFileSync(remote).equals(content))
      for (let i = 0; i < 12; i++) {
        await click(p, '关闭文件面板')
        await click(p, '远程文件')
        await click(p, '资料')
        await p.waitForFunction(
          () => document.querySelector('[aria-label=远程目录]').value === '/资料',
        )
        await click(p, '上级目录')
        await p.getByTitle(file, { exact: true }).waitFor()
        await click(p, '传输中心')
        await p.locator('article[data-state=done]').waitFor()
        assert.equal(await p.locator('article[data-state=done]').count(), 1)
        await click(p, '定位会话')
      }
      assert.equal((await env.cmd('stats')).active, 2)
      console.log(
        'T110 abrupt stop recovery, identical endpoint with different profile isolated, 12 panel/navigation/transfer-center cycles OK',
      )
    },
    { directory, graceful: true },
  )
})
