import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import { interruptLine } from './remote-hints.mjs'
import assert from 'node:assert/strict'

await fixture((env) =>
  desktop(async function timingTrend(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await p.locator('.xterm-screen:visible').click()
    for (const mode of ['echoFast', 'echo424', 'echo1085', 'echoFast']) {
      await env.cmd(mode)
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
    await click(p, '稳定性诊断')
    const trend = p.locator('.trend-sample')
    await trend.nth(3).waitFor()
    assert.equal(await trend.count(), 4)
    const labels = await trend.evaluateAll((rows) => rows.map((row) => row.title))
    const times = labels.map((label) => Number(label.match(/首包 ([\d.]+)/)[1]))
    assert.ok(times[0] < 120 && times[1] >= 415 && times[2] >= 1070 && times[3] < 120)
    const jitter = Number((await p.locator('[data-extra=jitter]').innerText()).match(/[\d.]+/)[0])
    assert.ok(jitter > 300)
    assert.match(await p.locator('[data-extra=local]').innerText(), /本地 [\d.]+ \/ [\d.]+ ms/)
    await p.screenshot({ path: 'test-results/093-latency-trend.png' })
    await click(p, '关闭诊断')
    await p.locator('.tab-label').first().click()
    await click(p, '稳定性诊断')
    assert.equal(await trend.count(), 0)
    await click(p, '关闭诊断')
    await p.locator('.tab-label').nth(1).click()
    await click(p, '重新连接')
    await p.locator('form input[type=password]').fill(env.password)
    await click(p, '登录')
    await p.locator('.native-status').waitFor()
    await click(p, '稳定性诊断')
    assert.equal(await trend.count(), 0)
    console.log(
      'T151 latency trend numeric samples',
      times,
      'jitter',
      jitter,
      'local and reconnect/tab isolation OK',
    )
  }),
)
