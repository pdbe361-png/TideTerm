import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function sessionHints(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    const ready = p.locator('.native-status')
    const term = p.locator('.xterm-screen:visible')
    await ready.waitFor()
    await term.click()
    await p.keyboard.type('zz-unique-report')
    await p.keyboard.press('Enter')
    await output(p, 'sample output')
    await ready.waitFor()
    await p.keyboard.type('zz-uni')
    await p.waitForFunction(
      () => document.querySelector('.ghost-hint')?.textContent === 'que-report',
    )
    await click(p, '命令历史管理')
    assert.equal(await p.locator('.journal .row').count(), 0)
    await click(p, '关闭历史管理')
    await click(p, '重新连接')
    await p.locator('form input[type=password]').fill(env.password)
    await click(p, '登录')
    await ready.waitFor()
    await term.click()
    await p.keyboard.type('zz-uni')
    await output(p, '# zz-uni')
    assert.equal(await p.locator('.ghost-hint').count(), 0)
    console.log(
      'T75 returned prompt remembers custom command, no default disk history, reconnect cleared',
    )
  }),
)
