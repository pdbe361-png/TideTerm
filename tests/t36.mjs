import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

await fixture((a) =>
  fixture((b) =>
    desktop(async function guard(p) {
      const close = (n) => p.locator('.tab .tiny').nth(n).click()
      const guard = p.locator('dialog.close-guard')
      const approve = guard.getByRole('button', { name: '确认关闭标签' })
      await login(p, a, 'password', true, false, true, '同名服务')
      const saved = await ipc(p, 'profiles')
      await click(p, '保护当前标签')
      assert.equal(await p.locator('.tab.active .tiny').isDisabled(), true)
      await login(p, b, 'password', true, false, false, '同名服务')
      await click(p, '垂直分屏')
      await tasks(p, 3)
      await close(2)
      assert.ok((await guard.innerText()).includes(':' + b.port))
      assert.equal(await guard.locator(':focus').innerText(), '取消')
      await p.keyboard.press('Enter')
      await guard.waitFor({ state: 'detached' })
      assert.equal((await b.cmd('stats')).active, 1)
      await p.keyboard.insertText('still-live')
      await output(p, 'still-live')
      await close(2)
      await p.keyboard.press('Escape')
      await tasks(p, 3)
      await p.locator('.tab-label').nth(1).click()
      await click(p, '解除标签保护')
      await close(2)
      assert.ok((await guard.innerText()).includes(':' + b.port))
      await approve.click()
      await tasks(p, 2)
      assert.equal(await p.locator('.pane:visible').count(), 1)
      assert.equal((await a.cmd('stats')).active, 1)
      for (let i = 0; i < 40 && (await b.cmd('stats')).active; i++) await delay(50)
      assert.equal((await b.cmd('stats')).active, 0)
      await close(1)
      await a.cmd('drop')
      await guard.getByRole('alert').waitFor()
      assert.equal(await approve.isDisabled(), true)
      await p.keyboard.press('Escape')
      await p.locator('form input[type=password]').fill(a.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await close(1)
      await approve.click()
      await tasks(p, 1)
      assert.deepEqual(await ipc(p, 'profiles'), saved)
      await close(0)
      await tasks(p, 0)
      console.log(
        'T36: tab lock, Enter/Esc cancellation, same-name inactive split close, stale confirmation on reconnect, no saved data changes, zero workers OK',
      )
    }),
  ),
)
