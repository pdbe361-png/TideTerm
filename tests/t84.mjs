import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function switchModes(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    const basic = p.locator('.native-status')
    const enhanced = p.locator('.shell-status').filter({ hasText: 'Shell 已集成' })
    const term = p.locator('.xterm-screen:visible')
    await basic.waitFor()
    await click(p, '命令历史管理')
    await p.getByLabel('在此目标保存命令历史').check()
    await click(p, '关闭历史管理')
    await term.click()
    const run = async (text) => {
      await p.keyboard.type(text)
      await output(p, text)
      await p.keyboard.press('Enter')
    }
    await run('to-marked')
    await enhanced.waitFor()
    assert.equal(await basic.count(), 0)
    await run('echo assisted')
    await enhanced.filter({ hasText: '退出码 0' }).waitFor()
    await run('to-plain')
    await basic.waitFor()
    assert.equal(await enhanced.count(), 0)
    await run('custom-native')
    await basic.waitFor()
    await p.keyboard.type('cust')
    await p.waitForFunction(
      () => document.querySelector('.ghost-hint')?.textContent === 'om-native',
    )
    await click(p, '命令历史管理')
    const items = p.locator('.journal .row')
    await items.nth(3).waitFor()
    assert.equal(await items.count(), 4)
    for (const line of await items.allInnerTexts()) assert.match(line, /1 次/)
    assert.equal(
      (await env.cmd('stats')).typed,
      'to-marked\recho assisted\rto-plain\rcustom-native\rcust'.length,
    )
    console.log('T84 plain -> OSC 133 -> plain with 4 unique history items, no extra commands OK')
  }),
)
