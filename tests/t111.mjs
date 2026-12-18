import { fixture, login } from './fixture.mjs'
import { desktop, output, simulateNetwork } from './desktop.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'
process.env.TIDE_TEST_PROBE = '1'
await fixture((env) =>
  desktop(async function heartbeat(p) {
    await login(p, env, 'password', true)
    const badge = p.getByRole('button', { name: '检测连接' })
    await badge.filter({ hasText: /ms.*空闲/ }).waitFor()
    await simulateNetwork(p, false)
    await badge.filter({ hasText: '网络不可用' }).waitFor()
    await simulateNetwork(p, true)
    await p.evaluate(() => document.dispatchEvent(new Event('resume')))
    await click(p, '检测连接')
    await p.waitForTimeout(850)
    const stats = await env.cmd('stats')
    assert.ok(stats.probes >= 2)
    await env.cmd('silence')
    await badge.filter({ hasText: '心跳超时' }).waitFor()
    await p
      .getByText(/秒后重连/)
      .first()
      .waitFor()
    await env.cmd('respond')
    await p.locator('form input[type=password]').fill(env.password)
    await click(p, '登录')
    await output(p, 'TEST password READY')
    assert.equal((await env.cmd('stats')).auth, stats.auth + 1)
    await simulateNetwork(p, false)
    await env.cmd('drop')
    await p
      .getByText(/等待网络恢复后重连/)
      .first()
      .waitFor({ timeout: 12000 })
    assert.equal(await p.locator('form input[type=password]').count(), 0)
    await simulateNetwork(p, true)
    await p.locator('form input[type=password]').fill(env.password)
    await click(p, '登录')
    await output(p, 'TEST password READY')
    assert.equal((await env.cmd('stats')).auth, stats.auth + 2)
    console.log('T111 transport ping, offline/online, resume, half-open timeout and reconnect OK')
  }),
)
