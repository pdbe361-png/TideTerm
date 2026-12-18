import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import { interruptLine } from './remote-hints.mjs'
import assert from 'node:assert/strict'

await fixture((env) =>
  desktop(async function parameterDescriptions(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await p.locator('.xterm-screen:visible').click()
    const help = p.locator('.parameter-help')
    await p.keyboard.type('docker logs --ta')
    await help.filter({ hasText: '--tail <行数>' }).waitFor()
    await p.locator('.live-hints [role=option]').first().waitFor()
    await p.screenshot({ path: 'test-results/093-arguments.png' })
    await interruptLine(p)
    await p.keyboard.type('docker logs --tail 513')
    await help.filter({ hasText: '--tail <行数>' }).waitFor()
    assert.equal(await p.locator('.live-hints').count(), 0)
    await p.keyboard.press('Space')
    await help.filter({ hasText: '<容器>' }).waitFor()
    await p.keyboard.press('Escape')
    await help.waitFor({ state: 'hidden' })
    await interruptLine(p)
    await p.keyboard.type('docker logs --zz')
    await output(p, 'docker logs --zz')
    assert.equal(await help.count(), 0)
    await interruptLine(p)
    await p.keyboard.type('docker login ')
    await output(p, 'docker login')
    assert.equal(await help.count(), 0)
    await interruptLine(p)
    await click(p, '终端设置')
    await click(p, '自动补全')
    await p.getByLabel('显示参数用途提示').uncheck()
    await click(p, '保存设置')
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.type('docker logs --ta')
    await p.locator('.live-hints [role=option]').first().waitFor()
    assert.equal(await help.count(), 0)
    console.log(
      'T148 option descriptions without suggestions, positional args, Escape, private input and switch OK',
    )
  }),
)
