import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { interruptLine } from './remote-hints.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function concurrentEcho(p) {
    for (let i = 0; i < 2; i++) {
      await login(p, env, 'password', i === 0)
      await p.evaluate(() => {
        const host = [...document.querySelectorAll('.terminal-host')].find((h) => h.clientHeight)
        const state = { seq: 0, errors: 0, done: false }
        window.streams ??= []
        window.streams.push(state)
        host.dataset.measure = 'sequence'
        let buf = ''
        host.addEventListener('replay-chunk', (e) => {
          buf += new TextDecoder().decode(e.detail)
          const lines = buf.split('\r\n')
          buf = lines.pop()
          for (const row of lines) {
            if (row === 'END_REPLAY') {
              state.done = true
              continue
            }
            if (row !== String(state.seq).padStart(8, '0') + ' ' + 'a'.repeat(69)) state.errors++
            state.seq++
          }
        })
      })
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.insertText('R2LOG')
      await p.waitForFunction(() => window.streams.at(-1).seq > 0)
    }
    await env.cmd('native')
    await login(p, env, 'password')
    await p.locator('.native-status').waitFor()
    await p.evaluate(() => {
      const host = [...document.querySelectorAll('.terminal-host')].find((h) => h.clientHeight)
      const rows = host.querySelector('.xterm-rows')
      window.times = []
      let start
      host.addEventListener(
        'keydown',
        (e) => {
          if (e.key === 's') start = performance.now()
        },
        true,
      )
      new MutationObserver(() => {
        if (start && rows.textContent.trimEnd().endsWith('# s')) {
          window.times.push(performance.now() - start)
          start = undefined
        }
      }).observe(rows, { subtree: true, childList: true, characterData: true })
    })
    const deadline = Date.now() + 35000
    while (!(await p.evaluate(() => window.streams.every((s) => s.done)))) {
      assert.ok(Date.now() < deadline, 'logs stalled')
      await p.keyboard.press('s')
      await p.locator('.live-hints code').first().waitFor()
      await output(p, '# s')
      await interruptLine(p)
      await p.waitForTimeout(80)
    }
    const { streams, times, peak } = await p.evaluate(async () => ({
      streams: window.streams,
      times: window.times,
      peak: await window.__TAURI_INTERNALS__.invoke('output_peak'),
    }))
    for (const stream of streams) assert.deepEqual(stream, { seq: 40000, errors: 0, done: true })
    const p95 = times.sort((a, b) => a - b)[Math.ceil(0.95 * times.length) - 1]
    console.log(
      'T135 2x40000 ordered lines, samples',
      times.length,
      'P95 ms',
      p95,
      'max outstanding',
      peak,
    )
    assert.ok(times.length > 30 && p95 < 100 && peak <= 524288)
  }),
)
