import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click, ipc } from './ops.mjs'
import { testPaste } from './paste.mjs'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'

await fixture((a) =>
  fixture((b) =>
    desktop(async function transferIsolation(p) {
      const file = '包.bin',
        conflict = '配置.ini'
      const first = Buffer.alloc(12 * 1024 * 1024, 33)
      const local = (host, name) => join(host.root, name)
      const remote = (host, name) => join(host.root, 'remote', name)
      writeFileSync(local(a, file), first)
      writeFileSync(local(a, conflict), 'A new')
      writeFileSync(remote(a, conflict), 'A keep')
      writeFileSync(local(b, file), 'B only')
      const press = (name) => click(p, name)
      const connect = async (host) => {
        await login(p, host, 'password', true, false, true, '同名服务')
        await press('远程文件')
        await p.getByRole('button', { name: '资料', exact: true }).waitFor()
      }
      await connect(a)
      await connect(b)
      const profiles = await ipc(p, 'profiles')
      const upload = async (host, name, queue = false) => {
        await press('上传文件')
        await p.getByPlaceholder('填写完整路径或点击选择').fill(local(host, name))
        await press(queue ? '加入队列' : '开始上传')
      }
      await p.keyboard.press('Control+Shift+Tab')
      await a.cmd('slowFiles')
      await upload(a, file)
      await p.waitForFunction(() => document.querySelector('.files progress')?.value > 0)
      await upload(a, conflict, true)
      await p.keyboard.press('Control+Tab')
      const active = p.locator('.files:visible')
      assert.equal(await active.locator('.task').count(), 0)
      await upload(b, file)
      await active.locator('.task[data-status=done]').waitFor()
      assert.equal(readFileSync(remote(b, file), 'utf8'), 'B only')
      assert.ok(!existsSync(remote(a, file)))
      await a.cmd('fastFiles')
      await p.locator('.task[data-status=conflict]').waitFor({ state: 'attached', timeout: 30000 })
      assert.equal(await p.getByRole('dialog').count(), 0)
      await p.locator('.terminal-host:visible .xterm-screen').click()
      await p.keyboard.press('Control+d')
      await output(p, 'CTRL_D_OK')
      assert.equal((await b.cmd('stats')).ctrl, 1)
      assert.equal((await a.cmd('stats')).ctrl, 0)
      await p.keyboard.press('Control+Shift+Tab')
      const guard = p.getByRole('dialog', { name: '文件冲突' })
      await guard.waitFor()
      assert.ok((await guard.innerText()).includes(':' + a.port))
      assert.equal(await p.evaluate(() => document.activeElement.textContent.trim()), '取消')
      await p.keyboard.press('Escape')
      await guard.waitFor({ state: 'detached' })
      assert.equal(readFileSync(remote(a, conflict), 'utf8'), 'A keep')
      assert.ok(!existsSync(remote(b, conflict)))
      assert.ok(readFileSync(remote(a, file)).equals(first))
      await press('双栏文件管理')
      assert.ok(await p.locator('.terminal-area').evaluate((el) => el.inert))
      await press('双栏文件管理')
      await testPaste(p)
      assert.equal((await a.cmd('stats')).paste_ok, true)
      assert.equal((await b.cmd('stats')).paste_ok, false)
      assert.deepEqual(await ipc(p, 'profiles'), profiles)
      console.log(
        'T44 independent queues on two same-name sessions, background conflict deferred, cancel focused, Ctrl+D, upload -> paste, saved profiles unchanged OK',
      )
    }),
  ),
)
