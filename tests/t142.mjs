import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import { interruptLine } from './remote-hints.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function adaptivePrediction(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await click(p, '稳定性诊断')
    const manual = p.getByLabel('本次连接启用预测回显')
    const automatic = p.getByLabel('根据延迟自动调整预测回显')
    await manual.check()
    await automatic.check()
    await click(p, '关闭诊断')
    await p.locator('.xterm-screen:visible').click()
    const status = p.getByLabel('关闭预测回显')
    const preview = p.locator('.echo-preview')
    const type = async () => {
      await p.keyboard.press('s')
      await p.waitForFunction(() =>
        [...document.querySelectorAll('.terminal-host')].some(
          (h) =>
            h.clientWidth && h.querySelector('.xterm-rows').textContent.trimEnd().endsWith('# s'),
        ),
      )
      await p.waitForTimeout(90)
      await interruptLine(p)
    }
    await env.cmd('echo424')
    await type()
    await type()
    await status.filter({ hasText: '自动预显中' }).waitFor()
    await env.cmd('echo1085')
    await p.keyboard.type('docker lo')
    await preview.filter({ hasText: 'docker lo' }).waitFor({ timeout: 500 })
    await preview.waitFor({ state: 'hidden' })
    await output(p, '# docker lo')
    await interruptLine(p)
    await env.cmd('echoFast')
    for (let i = 0; i < 3; i++) await type()
    await status.filter({ hasText: '等待高延迟' }).waitFor()
    await click(p, '稳定性诊断')
    assert.ok(await automatic.isChecked())
    await automatic.uncheck()
    await click(p, '关闭诊断')
    await status.filter({ hasText: '预显中' }).waitFor()
    await p.locator('.xterm-screen:visible').click()
    await env.cmd('echo424')
    await p.keyboard.press('s')
    await preview.waitFor({ timeout: 300 })
    await output(p, '# s')
    await interruptLine(p)
    await click(p, '重新连接')
    await p.locator('form input[type=password]').fill(env.password)
    await click(p, '登录')
    await p.locator('.native-status').waitFor()
    await click(p, '稳定性诊断')
    assert.equal(await manual.isChecked(), false)
    assert.equal(await automatic.count(), 0)
    console.log('T142 automatic slow/fast adaptation, manual override and reset OK')
  }),
)
