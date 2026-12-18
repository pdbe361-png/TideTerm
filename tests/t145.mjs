import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import { interruptLine } from './remote-hints.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function tabPolicy(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    const set = async (mode) => {
      await click(p, '终端设置')
      await click(p, '自动补全')
      await p.getByLabel('Tab 补全策略').selectOption(mode)
      await click(p, '保存设置')
      await p.locator('.xterm-screen:visible').click()
    }
    await set('shell')
    const list = p.locator('.live-hints')
    await p.keyboard.type('docker lo')
    await list.waitFor()
    assert.match(await list.innerText(), /Tab 由 Shell 补全/)
    await p.keyboard.press('Tab')
    await output(p, 'TAB_OK')
    await p.locator('.native-status').waitFor()
    await p.keyboard.type('docker lo')
    await list.waitFor()
    await p.keyboard.press('Control+Space')
    assert.match(await list.innerText(), /Tab 填入/)
    const selected = (await list.locator('[aria-selected="true"] code').innerText()).trimEnd()
    await p.keyboard.press('Tab')
    await output(p, selected)
    await interruptLine(p)
    const prefs = JSON.parse(await ipc(p, 'terminal_preferences'))
    assert.equal(prefs.hintTab, 'shell')
    await set('candidate')
    const before = (await env.cmd('stats')).typed
    await p.keyboard.type('ls')
    await list.waitFor()
    await p.keyboard.press('Tab')
    await output(p, '# ls -la')
    assert.equal((await env.cmd('stats')).typed - before, 6)
    await p.keyboard.press('Control+d')
    await p.waitForFunction(() => !document.querySelector('.live-hints'))
    console.log('T145 native Tab, explicit override, candidate Tab and Ctrl+D OK')
  }),
)
