import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'

await fixture(async (env) =>
  desktop(async function stress(page, root, app) {
    await login(page, env, 'password', true)
    await page.evaluate(() => {
      window.acked = 0
      const back = document.querySelectorAll('.terminal-host')[1]
      back.setAttribute('data-measure', 'sequence')
      window.lines = 0
      window.invalid = 0
      let pending = ''
      const decoder = new TextDecoder()
      back.addEventListener('replay-chunk', (e) => {
        const lines = (pending + decoder.decode(e.detail, { stream: true })).split('\r\n')
        pending = lines.pop()
        for (const line of lines) {
          if (line === 'END_REPLAY') continue
          if (line !== String(window.lines).padStart(8, '0') + ' ' + 'a'.repeat(69))
            window.invalid++
          window.lines++
        }
      })
      back.addEventListener('parsed', (e) => {
        window.acked = e.detail
      })
    })
    await page.locator('.xterm-screen:visible').click()
    await page.keyboard.insertText('REPLAY')
    await page.locator('.tab-label').first().click()
    await page.locator('.terminal-host:visible .xterm-screen').click()
    const start = Date.now()
    await page.evaluate(() => {
      const host = document.querySelector('.terminal-host')
      host.setAttribute('data-measure', '')
      window.results = []
      // Measure a real keystroke. Pasting DEL would open the control-character
      // confirmation dialog and stop all samples after the first one.
      window.sample = () => {
        if (window.startTime) {
          if (performance.now() - window.startTime > 5000) throw Error('echo stalled')
          return null
        }
        if (
          document.activeElement !== host.querySelector('textarea') ||
          document.querySelector('.veil,dialog[open]')
        )
          throw Error('test terminal lost focus')
        window.startTime = performance.now()
        return window.results.length % 2 ? 'Backspace' : 'z'
      }
      host.addEventListener('parsed', () => {
        if (window.startTime) {
          window.results.push(performance.now() - window.startTime)
          window.startTime = 0
        }
      })
    })
    let peak = 0
    for (let i = 0; Date.now() - start < 600000; i++) {
      const key = await page.evaluate(() => window.sample())
      if (key) await page.keyboard.press(key)
      if (i % 100 === 0) {
        const memory = Number(
          execFileSync(
            'powershell.exe',
            ['-NoProfile', '-Command', '(Get-Process -Id ' + app.pid + ').WorkingSet64'],
            { windowsHide: true, encoding: 'utf8' },
          ).trim(),
        )
        peak = Math.max(peak, memory)
        console.log(
          Math.round((Date.now() - start) / 1000),
          'seconds',
          await page.evaluate(() => window.acked),
          'bytes',
          await page.evaluate(() => window.results.length),
          'samples',
          memory,
          'working set',
        )
      }
      await delay(230)
    }
    await page.locator('.tab-label').nth(1).click()
    await output(page, 'END_REPLAY')
    const { results, bytes, lines, invalid } = await page.evaluate(() => ({
      results: window.results,
      bytes: window.acked,
      lines: window.lines,
      invalid: window.invalid,
    }))
    const p95 = results.sort((a, b) => a - b)[Math.ceil(results.length * 0.95) - 1]
    const queuePeak = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('output_peak'))
    console.log(
      JSON.stringify({
        samples: results.length,
        lines,
        invalid,
        p95,
        bytes,
        peak,
        queuePeak,
        elapsed: Date.now() - start,
      }),
    )
    assert.equal(lines, 1200000)
    assert.equal(invalid, 0)
    assert.ok(queuePeak > 0 && queuePeak <= 524288)
    assert.equal(bytes, 96000000 + Buffer.byteLength('TEST password READY\r\nEND_REPLAY\r\n'))
    assert.ok(results.length > 500 && p95 < 100)
  }),
)
