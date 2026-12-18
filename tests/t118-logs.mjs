import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { execFileSync } from 'node:child_process'

await fixture(async (env) =>
  desktop(async function stress(page, root, app) {
    const minutes = 30
    const streams = 2
    for (let i = 0; i < streams; i++) {
      await login(page, env, 'password', i === 0)
      await page.evaluate(() => {
        const back =
          document.querySelectorAll('.terminal-host')[
            document.querySelectorAll('.terminal-host').length - 1
          ]
        window.runs ??= []
        const r = { lines: 0, invalid: 0, bytes: 0, finished: false }
        window.runs.push(r)
        back.setAttribute('data-measure', 'sequence')
        let pending = ''
        const decoder = new TextDecoder()
        back.addEventListener('replay-chunk', (e) => {
          const lines = (pending + decoder.decode(e.detail, { stream: true })).split('\r\n')
          pending = lines.pop()
          for (const line of lines) {
            if (line === 'END_REPLAY') {
              r.finished = true
              continue
            }
            if (line !== String(r.lines).padStart(8, '0') + ' ' + 'a'.repeat(69)) r.invalid++
            r.lines++
          }
        })
        back.addEventListener('parsed', (e) => {
          r.bytes = e.detail
        })
      })
      await page.locator('.xterm-screen:visible').click()
      await page.keyboard.insertText('HALFLOG')
    }
    await page.locator('.tab-label').first().click()
    await page.locator('.terminal-host:visible .xterm-screen').click()
    const start = Date.now()
    await page.evaluate(() => {
      window.results = []
      const h = document.querySelector('.terminal-host')
      h.setAttribute('data-measure', '')
      h.addEventListener('parsed', () => {
        if (window.t) {
          window.results.push(performance.now() - window.t)
          window.t = 0
        }
      })
    })
    let peak = 0
    for (let i = 0; Date.now() - start < minutes * 60000; i++) {
      const key = await page.evaluate(() => {
        const input = document.querySelector('.terminal-host textarea')
        if (document.activeElement !== input || document.querySelector('dialog[open],.veil'))
          throw Error('focus')
        if (window.t) {
          if (performance.now() - window.t > 8000) throw Error('stalled')
          return null
        }
        window.t = performance.now()
        return window.results.length % 2 ? 'Backspace' : 'z'
      })
      if (key) await page.keyboard.press(key)
      if (i % 300 === 0) {
        const mem = Number(
          execFileSync(
            'powershell.exe',
            ['-NoProfile', '-Command', '(Get-Process -Id ' + app.pid + ').WorkingSet64'],
            { encoding: 'utf8', windowsHide: true },
          ).trim(),
        )
        peak = Math.max(peak, mem)
        console.log(
          Math.round((Date.now() - start) / 1000),
          's',
          await page.evaluate(() => window.runs.map((r) => r.lines)),
          mem,
        )
      }
      await delay(230)
    }
    await page.waitForFunction(() => window.runs.every((r) => r.finished), undefined, {
      timeout: 30000,
    })
    await delay(500)
    const res = await page.evaluate(async () => ({
      runs: window.runs,
      samples: window.results.length,
      p95: window.results.sort((a, b) => a - b)[Math.ceil(window.results.length * 0.95) - 1],
      peak: await window.__TAURI_INTERNALS__.invoke('output_peak'),
    }))
    console.log(JSON.stringify({ ...res, elapsed: Date.now() - start, workingSetPeak: peak }))
    for (const r of res.runs) {
      assert.equal(r.lines, minutes * 120000)
      assert.equal(r.invalid, 0)
      assert.equal(r.bytes, 80 * r.lines + 33)
    }
    assert.ok(res.p95 < 100 && res.samples > 500 && res.peak <= 524288)
  }),
)
