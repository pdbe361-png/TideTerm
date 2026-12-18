import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function networkCycles(p) {
    await login(p, env, 'password', true)
    const before = await env.cmd('stats')
    for (let i = 1; i <= 1000; i++) {
      if (i % 10 === 0) await env.cmd('drop')
      else
        await p.getByRole('button', { name: '重新连接', exact: true }).evaluate((el) => el.click())
      const password = p.locator('form:visible input[type=password]')
      await password.waitFor({ timeout: 20000 })
      await password.fill(env.password)
      await password.press('Enter')
      await output(p, 'TEST password READY')
      if (i % 50 === 0) {
        await tasks(p, 2)
        const stats = await env.cmd('stats')
        assert.equal(stats.auth - before.auth, i)
        assert.equal(stats.active, 1)
        console.log('T118 connections restored', i, 'network interruptions', i / 10)
      }
    }
    await p.locator('.tab.active .tiny').click()
    await click(p, '确认关闭标签')
    await tasks(p, 1)
    assert.equal((await env.cmd('stats')).active, 0)
  }),
)
