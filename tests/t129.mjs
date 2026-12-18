import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
await fixture((a) =>
  fixture(async (b) => {
    const src = join(a.root, 'remote'),
      dst = join(b.root, 'remote'),
      bytes = Buffer.alloc(3 * 1024 * 1024, 91)
    writeFileSync(join(src, 'unique129.bin'), bytes)
    mkdirSync(join(src, 'folder'))
    for (const n of ['blocked', 'good']) writeFileSync(join(src, 'folder', n), n)
    let directory
    function query(sql) {
      const db = new DatabaseSync(join(directory, 'tideterm.db'))
      try {
        db.exec('PRAGMA busy_timeout=5000')
        return db.prepare(sql).all()
      } finally {
        db.close()
      }
    }
    const records = () => query('select body from transfer_resume')
    await desktop(async function pending92(p, root) {
      directory = root
      await login(p, a, 'password', true, false, true, 'source129')
      await login(p, b, 'password', true, false, true, 'dest129')
      await p.locator('.tab-label').nth(1).click()
      const press = (n) => click(p, n)
      await press('远程文件')
      async function transfer(file, dest) {
        await press('操作 ' + file)
        await press('跨服务器传输')
        await p.getByLabel('目标服务器').selectOption({ index: 1 })
        await p.getByLabel('操作目标').fill('/' + dest)
        await press('预览操作')
        await press('确认跨服务器传输')
      }
      await b.cmd('slowFiles')
      await transfer('unique129.bin', 'target129.bin')
      await p.waitForFunction(() => document.querySelector('.files progress')?.value > 262144)
      await press('暂停队列')
      await press('暂停传输')
      await p.locator('.task[data-status=paused]').waitFor()
      await transfer('folder', 'folder')
      await transfer('unique129.bin', 'expired')
      await transfer('unique129.bin', 'clear')
      for (let i = 0; i < 40 && records().length < 6; i++)
        await new Promise((resolve) => setTimeout(resolve, 80))
      assert.equal(records().length, 6)
      for (const r of records()) assert.ok(!Buffer.from(r.body).includes(Buffer.from('unique129')))
    })
    query(
      'UPDATE transfer_resume SET updated=unixepoch()-700000 WHERE rowid=(SELECT rowid FROM transfer_resume ORDER BY rowid LIMIT 1 OFFSET 4)',
    )
    mkdirSync(join(dst, 'folder'))
    writeFileSync(join(dst, 'folder', 'blocked'), 'keep')
    await b.cmd('fastFiles')
    await desktop(
      async function batch92(p) {
        const press = (n) => click(p, n)
        async function connect(name, env) {
          await p.locator('.profile').filter({ hasText: name }).locator('button').first().dblclick()
          await p.locator('form input[type=password]').fill(env.password)
          await press('登录')
          await output(p, 'TEST password READY')
        }
        await connect('source129', a)
        await press('远程文件')
        await press('续传记录 · 5')
        const dialog = p.getByLabel('核对中断传输')
        await dialog
          .getByText(/请先登录原目标会话/)
          .first()
          .waitFor()
        assert.ok(await dialog.getByText('核对并续传').isDisabled())
        assert.equal(await p.locator('.task').count(), 0)
        assert.equal(records().length, 5)
        await dialog.locator('article').filter({ hasText: '/clear' }).getByText('移除记录').click()
        await dialog.locator('article').filter({ hasText: '/clear' }).waitFor({ state: 'detached' })
        await press('关闭')
        await connect('dest129', b)
        await p.locator('.tab-label').nth(1).click()
        await press('续传记录 · 4')
        await b.cmd('offsetReset')
        assert.ok(!existsSync(join(dst, 'target129.bin')))
        await dialog
          .locator('article')
          .filter({ hasText: 'target129.bin' })
          .getByText('核对并续传')
          .waitFor()
        assert.equal(await dialog.evaluate((el) => el.scrollTop), 0)
        await p.screenshot({ path: 'test-results/recover92-demo.png' })
        await press('核对并续传')
        await p.locator('.task[data-status=done]').waitFor()
        assert.ok((await b.cmd('offsets')).write[0] > 0)
        assert.ok(readFileSync(join(dst, 'target129.bin')).equals(bytes))
        await press('续传记录 · 3')
        await press('恢复本批 3 项')
        await p.locator('.task[data-status=failed]').filter({ hasText: '同名' }).waitFor()
        await p.locator('.task[data-status=done]').nth(2).waitFor()
        assert.equal(readFileSync(join(dst, 'folder', 'blocked'), 'utf8'), 'keep')
        assert.equal(readFileSync(join(dst, 'folder', 'good'), 'utf8'), 'good')
        await press('清记录')
        for (let i = 0; i < 40 && records().length; i++)
          await new Promise((resolve) => setTimeout(resolve, 60))
        assert.equal(records().length, 0)
        console.log(
          'T129 encrypted waiting batch, restart, missing peer blocked, expiry, manual resume >0, changed destination, partial success and removal OK',
        )
      },
      { directory, graceful: true },
    )
  }),
)
