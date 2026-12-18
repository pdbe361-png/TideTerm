import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function responseTimes(p) {
    await env.cmd('native')
    await env.cmd('lag')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await p.keyboard.press('s')
    await output(p, '# s')
    await click(p, '稳定性诊断')
    const box = p.locator('.response')
    await box.locator('[data-phase=total]').waitFor()
    const read = async (key) =>
      parseFloat(await box.locator('[data-phase=' + key + ']').textContent())
    const total = await read('total')
    assert.ok(total >= 170)
    assert.ok((await read('first')) >= 170)
    assert.ok((await read('parse')) >= 0)
    assert.ok((await read('paint')) >= 0)
    assert.equal(await box.locator('[data-phase]').count(), 4)
    await p.screenshot({ path: 'test-results/091r2-timing.png' })
    await click(p, '关闭诊断')
    await p.locator('.tab-label').first().click()
    await click(p, '稳定性诊断')
    await box.getByText(/输入几个字母/).waitFor()
    assert.equal(await box.locator('[data-phase]').count(), 0)
    console.log('T138 input timing, simulated lag, independent tab, render total ms', total)
  }),
)
