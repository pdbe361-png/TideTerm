// Continuous loopback SSH only. This report contains metrics and timings, no command text or secrets.
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const mode = process.argv[2]
assert.ok(
  ['--smoke', '--short', '24', '72'].includes(mode),
  'Choose --smoke, --short, 24 or 72 hours',
)
const duration = mode === '--smoke' ? 60000 : mode === '--short' ? 300000 : Number(mode) * 3600000
const interval = mode === '--smoke' ? 5000 : mode === '--short' ? 15000 : 60000
const sessionCount = 6
mkdirSync('test-results', { recursive: true })
const path = 'test-results/t163-soak-' + Date.now()
const rows = []
function record(row) {
  appendFileSync(
    path + '.jsonl',
    JSON.stringify({ time: new Date().toISOString(), mode, ...row }) + '\n',
  )
}
const resourceFields = [
  'memory',
  'private_memory',
  'handles',
  'gdi',
  'user',
  'webview_memory',
  'webview_private',
  'webview_handles',
  'webview_processes',
  'webview_sampled',
  'pending',
  'peak',
]
const median = (numbers) => {
  const sorted = numbers.slice().sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}
function summary(status, extra = {}) {
  const series = {}
  const warm = rows.slice(Math.min(2, Math.floor(rows.length / 3)))
  for (const field of resourceFields) {
    const values = warm.map((r) => r[field])
    if (!values.length) continue
    const head = median(values.slice(0, 3))
    const tail = median(values.slice(-3))
    series[field] = {
      first: values[0],
      last: values.at(-1),
      min: Math.min(...values),
      max: Math.max(...values),
      warmMedian: head,
      lastMedian: tail,
      delta: tail - head,
    }
  }
  const result = {
    status,
    mode,
    requestedMs: duration,
    sampleIntervalMs: interval,
    samples: rows.length,
    resourceSeries: series,
    ...extra,
  }
  writeFileSync(path + '.json', JSON.stringify(result, null, 2))
  record({ status, summary: result })
  return result
}
console.log('T163 report', path + '.jsonl', 'summary', path + '.json')
let final,
  cycles = 0,
  bursts = 0,
  lastElapsed = 0,
  gaps = 0
try {
  await fixture((env) =>
    fixture(async (log) => {
      await env.cmd('native')
      await desktop(
        async function soak95(p) {
          await output(p, '中文回显')
          await click(p, '关闭 本地回显')
          for (let i = 0; i < sessionCount - 1; i++)
            await login(p, env, 'password', i === 0, false, true, '持续交互 ' + (i + 1), true)
          await login(p, log, 'password', true, false, false, '持续日志')
          await tasks(p, sessionCount)
          await p.evaluate(() => {
            const host = [...document.querySelectorAll('.terminal-host')].find(
              (el) => el.clientHeight,
            )
            window.burst95 = { bytes: 0, tail: '', done: false }
            host.dataset.measure = 'sequence'
            host.addEventListener('replay-chunk', (event) => {
              const state = window.burst95
              state.bytes += event.detail.length
              state.tail = (state.tail + new TextDecoder().decode(event.detail)).slice(-150)
              if (state.tail.includes('END_BURST')) state.done = true
            })
          })
          const select = (index) => p.locator('.tab-label').nth(index).click()
          const start = performance.now()
          const wallStart = Date.now()
          let previous = start,
            count = 0
          while (true) {
            const now = performance.now()
            lastElapsed = now - start
            const gap = now - previous
            const wallGap = Date.now() - wallStart - lastElapsed
            if (gap > interval + 15000 || Math.abs(wallGap) > 15000) {
              gaps++
              record({ type: 'gap', elapsed: lastElapsed, gap, wallGap })
              throw new Error('continuous observation interrupted by a scheduling gap or suspend')
            }
            previous = now
            const runBurst = count % 6 === 2
            const recover = count % 6 === 4
            if (runBurst) {
              await select(sessionCount - 1)
              await p.evaluate(() => {
                window.burst95 = { bytes: 0, tail: '', done: false }
              })
              await p.locator('.xterm-screen:visible').click()
              await p.keyboard.insertText('BURST')
            }
            await select(count % (sessionCount - 1))
            const marker = 'soak-' + count + '-ok'
            await p.locator('.xterm-screen:visible').click()
            const sendStart = performance.now()
            await p.keyboard.insertText(marker + '\r')
            await output(p, marker)
            const responseMs = performance.now() - sendStart
            if (runBurst) {
              await p.waitForFunction(() => window.burst95.done, null, { timeout: 25000 })
              assert.equal(
                await p.evaluate(() => window.burst95.bytes),
                2 * 1024 * 1024 + 'END_BURST\r\n'.length,
              )
              bursts++
            }
            if (recover) {
              const before = await env.cmd('stats')
              const tab = p.locator('.tab').filter({ hasText: '持续交互 5' })
              await env.cmd('dropNewest')
              await tab.locator('.dot.offline').waitFor({ timeout: 15000 })
              await tab.locator('.dot.online').waitFor({ timeout: 20000 })
              assert.equal((await env.cmd('stats')).auth, before.auth + 1)
              assert.equal((await env.cmd('stats')).typed, before.typed)
              cycles++
            }
            await p.waitForFunction(
              async () => {
                const data = await window.__TAURI_INTERNALS__.invoke('resources')
                return (
                  data.tasks === 6 &&
                  data.registered === 6 &&
                  data.pending === 0 &&
                  data.inputs === 0
                )
              },
              null,
              { polling: 100 },
            )
            const main = await env.cmd('stats')
            const logs = await log.cmd('stats')
            const metrics = await ipc(p, 'resources')
            const row = {
              type: 'sample',
              elapsed: Math.round(lastElapsed),
              gap: Math.round(gap),
              responseMs,
              active: main.active + logs.active,
              probes: main.probes + logs.probes,
              reconnects: cycles,
              bursts,
              ...metrics,
            }
            assert.equal(row.active, sessionCount)
            assert.equal(metrics.tasks, sessionCount)
            assert.ok(
              metrics.memory > 0 &&
                metrics.handles > 0 &&
                metrics.webview_available &&
                metrics.webview_sampled > 0 &&
                metrics.peak <= 524288,
            )
            rows.push(row)
            record(row)
            console.log(
              'T163',
              count,
              'elapsed',
              row.elapsed,
              'ms',
              'tasks',
              row.tasks,
              'handles',
              row.handles,
              'WebView private',
              row.webview_private,
              'recoveries',
              cycles,
              'bursts',
              bursts,
            )
            count++
            if (lastElapsed >= duration) break
            await wait(Math.max(0, Math.min(start + duration, now + interval) - performance.now()))
          }
          for (let i = 0; i < sessionCount; i++) {
            await p.locator('.tab').last().locator('.tab-close').click()
            await click(p, '确认关闭标签')
          }
          await tasks(p, 0)
          await wait(500)
          final = await ipc(p, 'resources')
          assert.equal(final.registered, 0)
          assert.equal(final.pending, 0)
          assert.equal((await env.cmd('stats')).active + (await log.cmd('stats')).active, 0)
          assert.ok(cycles >= 1 && bursts >= 1)
          record({ type: 'release', final })
        },
        { graceful: true },
      )
    }),
  )
  const result = summary(mode.startsWith('--') ? 'short-run-completed' : 'long-run-completed', {
    elapsedMs: lastElapsed,
    reconnects: cycles,
    bursts,
    gaps,
    final,
  })
  // Check handle and GUI-object growth after warm-up; retain memory trends in the report for review.
  for (const [field, max] of [
    ['handles', 150],
    ['gdi', 16],
    ['user', 16],
  ])
    assert.ok(result.resourceSeries[field].delta <= max, field + ' persistent growth')
  console.log(
    'T163',
    mode,
    'continuous observation and cleanup passed',
    JSON.stringify({ elapsedMs: lastElapsed, samples: rows.length, cycles, bursts, gaps, final }),
  )
} catch (error) {
  summary('incomplete', {
    elapsedMs: lastElapsed,
    reconnects: cycles,
    bursts,
    gaps,
    final,
    failure: error.message,
  })
  throw error
}
