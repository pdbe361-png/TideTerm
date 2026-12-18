import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import { interruptLine } from './remote-hints.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function slowPreview(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    const ready = p.locator('.native-status')
    const preview = p.locator('.echo-preview')
    const checkbox = p.getByLabel('本次连接启用预测回显')
    await ready.waitFor()
    await click(p, '稳定性诊断')
    assert.equal(await checkbox.isChecked(), false)
    await checkbox.check()
    await click(p, '关闭诊断')
    await p.locator('.xterm-screen:visible').click()
    await p.getByLabel('关闭预测回显').waitFor()
    await p.evaluate(() => {
      const t = [...document.querySelectorAll('.terminal-host')].find((el) => el.clientHeight)
      t.addEventListener(
        'keydown',
        (e) => {
          if (e.key === 'd') {
            window.stamp = performance.now()
            window.previewMs = null
            window.frameMs = null
            window.realMs = null
          }
        },
        true,
      )
      new MutationObserver(() => {
        if (!window.stamp || !t.isConnected) return
        if (document.querySelector('.echo-preview') && window.previewMs == null) {
          window.previewMs = performance.now() - window.stamp
          requestAnimationFrame(() => (window.frameMs = performance.now() - window.stamp))
        }
        if (t.querySelector('.xterm-rows')?.textContent.trimEnd().endsWith('# docker lo'))
          window.realMs ??= performance.now() - window.stamp
      }).observe(t.parentElement, { subtree: true, childList: true, characterData: true })
    })
    for (const delay of [424, 1085]) {
      await env.cmd('echo' + delay)
      const base = (await env.cmd('stats')).typed
      await p.keyboard.type('docker lo')
      await preview.filter({ hasText: 'docker lo' }).waitFor({ timeout: 1400 })
      assert.equal(await p.locator('.live-hints').count(), 0)
      if (delay === 1085) await p.screenshot({ path: 'test-results/091r2-local.png' })
      await p.waitForFunction(() => window.realMs != null)
      await preview.waitFor({ state: 'hidden' })
      const times = await p.evaluate(() => [window.frameMs, window.realMs])
      assert.ok(times[0] != null && times[0] < delay / 2)
      assert.ok(times[1] >= delay - 5)
      await p.locator('.live-hints code').first().waitFor()
      assert.equal((await env.cmd('stats')).typed - base, 9)
      const pick = await p.locator('.live-hints code').first().textContent()
      await p.keyboard.press('Tab')
      await p.waitForFunction(
        (s) =>
          [...document.querySelectorAll('.terminal-host')]
            .find((h) => h.clientHeight)
            .querySelector('.xterm-rows')
            .textContent.trimEnd()
            .endsWith(s.trimEnd()),
        pick,
      )
      assert.equal((await env.cmd('stats')).typed - base, pick.length)
      await interruptLine(p)
      console.log(
        'T139 delay',
        delay,
        'preview frame,confirmed ms',
        times.map(Math.round),
        'one send, dropdown and Tab OK',
      )
    }
    await click(p, '稳定性诊断')
    await p.locator('.response [data-phase=total]').waitFor()
    await p.screenshot({ path: 'test-results/091r2-health.png' })
    await click(p, '关闭诊断')
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.insertText('d')
    await p.waitForTimeout(90)
    assert.equal(await preview.count(), 0)
    await p.waitForFunction(() =>
      [...document.querySelectorAll('.terminal-host')]
        .find((h) => h.clientHeight)
        .querySelector('.xterm-rows')
        .textContent.trimEnd()
        .endsWith('# d'),
    )
    await interruptLine(p)
    await env.cmd('echoFast')
    await p.keyboard.type('sudo')
    await p.keyboard.press('Enter')
    await output(p, 'Password:')
    await env.cmd('echo424')
    await p.keyboard.press('d')
    await p.waitForTimeout(70)
    assert.equal(await preview.count(), 0)
    await output(p, 'Password: d')
    await interruptLine(p)
    await p.keyboard.type('alt')
    await p.keyboard.press('Enter')
    await output(p, 'vim')
    await p.keyboard.press('d')
    await p.waitForTimeout(70)
    assert.equal(await preview.count(), 0)
    await output(p, 'vimd')
    await click(p, '重新连接')
    await p.locator('form input[type=password]').fill(env.password)
    await click(p, '登录')
    await ready.waitFor()
    await click(p, '稳定性诊断')
    assert.equal(await checkbox.isChecked(), false)
    console.log('T139 paste, password, alternate buffer and reconnect guards OK')
  }),
)
