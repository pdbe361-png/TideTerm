import { desktop, output } from './desktop.mjs'
import { login, fixture } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function keys(p) {
    const press = (name) => click(p, name)
    await login(p, env, 'password', true)
    await p.keyboard.press('Control+Shift+s')
    await press('快捷键')
    const start = () => press('录制查找终端')
    const alert = p.locator('.preferences [role=alert]')
    await start()
    await p.keyboard.press('Control+Shift+k')
    await alert.filter({ hasText: '已用于' }).waitFor()
    await p.keyboard.press('Control+d')
    await alert.filter({ hasText: '保留 Ctrl+D' }).waitFor()
    await p.keyboard.press('Control+Shift+g')
    await p.screenshot({ path: 'test-results/shortcut-demo.png' })
    await press('保存设置')
    await p.locator('dialog').waitFor({ state: 'detached' })
    assert.equal(JSON.parse(await ipc(p, 'terminal_preferences')).keys.search, 'KeyG')
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.press('Control+Shift+g')
    await p.getByPlaceholder('查找终端内容').waitFor()
    await p.keyboard.press('Escape')
    await p.waitForFunction(() => document.activeElement.matches('.terminal-host textarea'))
    await p.keyboard.press('Control+d')
    await output(p, 'CTRL_D_OK')
    assert.equal((await env.cmd('stats')).ctrl, 1)
    await p.evaluate(() =>
      document.querySelector('.terminal-host textarea').dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'KeyG',
          ctrlKey: true,
          shiftKey: true,
          isComposing: true,
          bubbles: true,
        }),
      ),
    )
    assert.equal(await p.getByPlaceholder('查找终端内容').count(), 0)
    await press('终端设置')
    await press('快捷键')
    await press('解除查找终端')
    await press('取消')
    assert.equal(JSON.parse(await ipc(p, 'terminal_preferences')).keys.search, 'KeyG')
    await press('终端设置')
    await press('快捷键')
    await press('还原快捷键')
    await press('保存设置')
    await p.locator('.preferences').waitFor({ state: 'detached' })
    await p.keyboard.press('Control+Shift+f')
    await p.getByPlaceholder('查找终端内容').waitFor()
    console.log(
      'T47 key recording, conflict, Ctrl+D reserved and sent once, IME, cancel and reset OK',
    )
  }),
)
