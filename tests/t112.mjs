import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function outputBudget(p) {
    await login(p, env, 'password', true)
    await p.evaluate(() => {
      const back = document.querySelectorAll('.terminal-host')[1]
      back.setAttribute('data-measure', 'sequence')
      window.parsed = 0
      back.addEventListener('parsed', (e) => (window.parsed = e.detail))
    })
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.insertText('BURST')
    await p.locator('.tab-label').first().click()
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.insertText('responsive')
    await output(p, 'responsive')
    await p.waitForFunction(() => window.parsed >= 2 * 1024 * 1024, undefined, { timeout: 25000 })
    await p.locator('.tab-label').nth(1).click()
    await output(p, 'END_BURST')
    const peak = await p.evaluate(() => window.__TAURI_INTERNALS__.invoke('output_peak'))
    assert.ok(peak > 0 && peak <= 524288)
    await p.evaluate(() => {
      const original = HTMLCanvasElement.prototype.getContext
      HTMLCanvasElement.prototype.getContext = function (type, ...a) {
        return type.startsWith('webgl') ? null : original.call(this, type, ...a)
      }
    })
    await click(p, '切换渲染模式')
    await p.getByText(/图形加速不可用/).waitFor()
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.insertText('gpu-ok')
    await output(p, 'gpu-ok')
    console.log(
      'T112 background 2 MiB, foreground responsive, forced WebGL failure to DOM, queue peak',
      peak,
    )
  }),
)
