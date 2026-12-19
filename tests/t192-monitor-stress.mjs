import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { ipc } from './ops.mjs'

const count = 10
async function eventually(fn, timeout = 25000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await fn()) return
    await delay(150)
  }
  assert.fail('Monitoring stress condition timed out')
}
await fixture(async (env) => {
  await env.cmd('native')
  await env.cmd('monitorDelay .3')
  await desktop(
    async function monitorFairnessAndReload(p) {
      await output(p, '中文回显')
      for (let i = 1; i <= count + 1; i++)
        await login(p, env, 'password', i === 1, false, true, 'Monitor stress ' + i)
      await tasks(p, count + 2)
      await p.getByRole('button', { name: '打开综合监控', exact: true }).click()
      const panel = p.locator('.monitor-dashboard')
      await panel.waitFor()
      await panel.getByText('采样与告警设置', { exact: true }).click()
      const settings = panel.locator('.monitor-settings')
      await settings.getByLabel('基础采样间隔').selectOption('5')
      await settings.getByLabel('同时采样上限').selectOption('4')
      await settings.getByRole('button', { name: '保存监控设置' }).click()
      await settings.getByText('监控设置已保存。').waitFor()
      await panel.getByText('采样与告警设置', { exact: true }).click()
      for (let i = 1; i <= count; i++)
        await panel.getByLabel('选择监控 Monitor stress ' + i, { exact: true }).check()
      await panel.getByRole('button', { name: '开始监控', exact: true }).click()
      await eventually(async () => {
        const info = await env.cmd('monitorStats')
        const sampled = new Map()
        for (const r of info.requests)
          if (r.part === 'base') sampled.set(r.target, (sampled.get(r.target) || 0) + 1)
        return sampled.size === count && [...sampled.values()].every((n) => n >= 2)
      })
      const info = await env.cmd('monitorStats')
      const native = await ipc(p, 'monitor_status')
      assert.equal(native.targets, count)
      assert.equal(native.peak, 4)
      assert.ok(info.peak <= 4 && info.peak >= 3)
      assert.equal(info.auth, count + 1)
      assert.ok(!info.requests.some((r) => r.target === count + 1))
      await p.getByRole('button', { name: '关闭运维中心' }).click()
      await p.locator('.xterm-screen:visible').click()
      const typed = (await env.cmd('stats')).typed
      await p.keyboard.insertText('monitor-stress-shell')
      await output(p, 'monitor-stress-shell')
      await eventually(async () => (await env.cmd('stats')).typed > typed)
      await env.cmd('monitorDelay 8')
      const before = (await env.cmd('monitorStats')).requests.length
      await eventually(async () => {
        const current = await env.cmd('monitorStats')
        return current.active > 0 && current.requests.length > before
      })
      await p.reload()
      await p.locator('.shell').waitFor({ timeout: 15000 })
      await eventually(async () => (await ipc(p, 'monitor_status')).run === null, 12000)
      await eventually(async () => (await env.cmd('monitorStats')).active === 0, 8000)
      const after = await env.cmd('monitorStats')
      await delay(5500)
      assert.equal((await env.cmd('monitorStats')).requests.length, after.requests.length)
      assert.ok(after.cancelled > 0)
      assert.equal((await env.cmd('stats')).active, 0)
      await tasks(p, 1)
      console.log(
        'T192 11 loopback SSH connections, 10 monitored targets with two rounds and peak 4, interactive terminal and page-reload task cleanup passed',
      )
    },
    { graceful: true },
  )
})
