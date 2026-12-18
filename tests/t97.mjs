import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function completionNotice(p) {
    await login(p, env, 'password', true)
    await click(p, '终端设置')
    await click(p, '终端增强')
    const opt = p.getByLabel('命令完成时发送 Windows 通知')
    assert.equal(await opt.isChecked(), false)
    await opt.check()
    await click(p, '保存设置')
    assert.equal(JSON.parse(await ipc(p, 'terminal_preferences')).systemNotify, true)
    await click(p, 'Shell 集成')
    await click(p, '仅在本次 Bash 启用')
    await p.locator('.shell-status').waitFor()
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.type('fail')
    await p.keyboard.press('Enter')
    await p.getByText(/退出码 7 .*系统通知不可用，已在窗口内提醒/).waitFor()
    console.log('T97 off by default, opt-in, saved setting and unavailable-system fallback OK')
  }),
)
