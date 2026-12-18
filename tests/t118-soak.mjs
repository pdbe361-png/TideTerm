// Long-lived, low-traffic loopback SSH. Keep duration and missed intervals explicit.
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { desktop, tasks, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const mode = process.argv[2]
assert.ok(['--smoke', '24', '72'].includes(mode), 'Choose --smoke, 24 or 72 hours')
const smoke = mode === '--smoke'
const duration = smoke ? 4500 : Number(mode) * 3600000
const interval = smoke ? 1500 : 60000
mkdirSync('test-results', { recursive: true })
const file = 'test-results/t118-soak-' + Date.now() + '.jsonl'
function record(row) {
  appendFileSync(file, JSON.stringify({ time: new Date().toISOString(), mode, ...row }) + '\n')
}
console.log('T118 soak report', file)
try {
  await fixture((env) =>
    desktop(async function soak(p) {
      await output(p, '中文回显')
      await click(p, '关闭 本地回显')
      for (let i = 0; i < 2; i++) await login(p, env, 'password', i === 0)
      const start = Date.now()
      let count = 0,
        previous = start
      while (true) {
        const now = Date.now()
        assert.ok(
          now - previous < interval + 15000,
          'Scheduling gap or sleep interrupted continuous run',
        )
        previous = now
        await p
          .locator('.tab-label')
          .nth(count % 2)
          .click()
        const marker = 'sample-' + count + '-ok'
        await p.locator('.xterm-screen:visible').click()
        await p.keyboard.insertText(marker + '\r')
        await output(p, marker)
        const stats = await env.cmd('stats')
        const metrics = await ipc(p, 'resources')
        record({
          elapsed: now - start,
          active: stats.active,
          probes: stats.probes,
          latency: Date.now() - now,
          ...metrics,
        })
        assert.equal(stats.active, 2)
        assert.equal(metrics.tasks, 2)
        assert.ok(metrics.memory > 0 && metrics.handles > 0 && metrics.peak <= 524288)
        count++
        if (now - start >= duration) break
        await wait(Math.max(0, Math.min(start + duration, now + interval) - Date.now()))
      }
      for (let i = 0; i < 2; i++) {
        await p.locator('.tab.active .tiny').click()
        await click(p, '确认关闭标签')
      }
      await tasks(p, 0)
      await wait(500)
      assert.equal((await env.cmd('stats')).active, 0)
      record({ samples: count, final: await ipc(p, 'resources') })
    }),
  )
  record({ status: smoke ? 'smoke-only' : 'completed' })
  console.log('T118', mode, 'two SSH sessions released, samples available for trend review')
} catch (e) {
  record({ status: 'incomplete' })
  throw e
}
