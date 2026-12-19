import assert from 'node:assert/strict'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

await fixture((env) =>
  desktop(
    async function jsonStreamStress(p) {
      await login(p, env, 'password', true, false, false, 'JSON stream fixture')
      await click(p, '垂直分屏')
      const log = p
        .locator('.pane')
        .filter({ has: p.locator('.split-head', { hasText: 'JSON stream fixture' }) })
      const foreground = p
        .locator('.pane')
        .filter({ has: p.locator('.split-head', { hasText: '本地回显' }) })
      await log.locator('.xterm-screen').waitFor()
      await foreground.locator('.xterm-screen').waitFor()
      const initialGutter = (await log.locator('.terminal-gutter').boundingBox()).width
      assert.ok(initialGutter <= 103)
      await p.evaluate(() => {
        const panes = [...document.querySelectorAll('.pane')]
        const log = panes
          .find((item) =>
            item.querySelector('.split-head')?.textContent.includes('JSON stream fixture'),
          )
          .querySelector('.terminal-host')
        const echo = panes
          .find((item) => item.querySelector('.split-head')?.textContent.includes('本地回显'))
          .querySelector('.terminal-host')
        log.dataset.measure = 'sequence'
        echo.dataset.measure = 'yes'
        const decoder = new TextDecoder()
        let held = ''
        const state = (window.outputStress = {
          lines: 0,
          invalid: 0,
          end: false,
          bytes: 0,
          acked: 0,
          samples: [],
          waiting: 0,
        })
        log.addEventListener('replay-chunk', (event) => {
          state.bytes += event.detail.length
          const split = (held + decoder.decode(event.detail, { stream: true })).split('\r\n')
          held = split.pop()
          for (const line of split) {
            if (line === 'JSON_STREAM_END') {
              state.end = true
              continue
            }
            try {
              const value = JSON.parse(line)
              if (
                value.seq !== state.lines ||
                value.level !== (value.seq % 8 ? 'info' : 'warn') ||
                value.message !== 'json streaming fixture' ||
                value.ok !== !!(value.seq % 8)
              )
                state.invalid++
            } catch {
              state.invalid++
            }
            state.lines++
          }
        })
        log.addEventListener('parsed', (event) => {
          state.acked = event.detail
        })
        echo.addEventListener('parsed', () => {
          if (state.waiting) {
            state.samples.push(performance.now() - state.waiting)
            state.waiting = 0
          }
        })
      })
      await log.locator('.xterm-screen').click()
      await p.keyboard.insertText('JSONBURST')
      await p.waitForFunction(() => window.outputStress.lines > 0)
      await foreground.locator('.xterm-screen').click()
      const started = Date.now()
      while (!(await p.evaluate(() => window.outputStress.end))) {
        assert.ok(Date.now() - started < 30000, 'structured output stalled')
        const key = await p.evaluate(() => {
          const s = window.outputStress
          if (s.waiting) return null
          s.waiting = performance.now()
          return s.samples.length % 2 ? 'Backspace' : 'z'
        })
        if (key) await p.keyboard.press(key)
        await p.waitForTimeout(100)
      }
      await p.waitForFunction(
        () => window.outputStress.samples.length && !window.outputStress.waiting,
      )
      await log.locator('.xterm-screen').click()
      await output(p, 'JSON_STREAM_END')
      await log.locator('[data-json-token]').first().waitFor({ state: 'attached' })
      assert.ok((await log.locator('[data-json-token]').count()) <= 320)
      const finalGutter = (await log.locator('.terminal-gutter').boundingBox()).width
      assert.equal(finalGutter - initialGutter, 21)
      assert.ok(
        (await log.locator('.terminal-gutter .gutter-number').allTextContents()).some((text) =>
          /^160\d\d$/.test(text),
        ),
      )
      const state = await p.evaluate(() => window.outputStress)
      const p95 = state.samples.sort((a, b) => a - b)[Math.ceil(state.samples.length * 0.95) - 1]
      const peak = await ipc(p, 'output_peak')
      assert.equal(state.lines, 16000)
      assert.equal(state.invalid, 0)
      assert.ok(
        state.samples.length >= 20 && p95 < 100,
        JSON.stringify({ p95, count: state.samples.length }),
      )
      assert.ok(peak <= 524288)
      assert.ok(state.acked >= state.bytes)
      console.log(
        'T208 visible structured log stream',
        state.lines,
        'ordered rows',
        'echo p95',
        p95.toFixed(1),
        'ms',
        'samples',
        state.samples.length,
        'queue peak',
        peak,
        'bytes',
      )
    },
    { graceful: true },
  ),
)
