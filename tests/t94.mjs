import { desktop, tasks, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function reopenTemporary(p) {
    await login(p, env, 'password', true, false, false, '临时目标')
    await p.locator('.tab.active .tiny').click()
    await click(p, '确认关闭标签')
    await tasks(p, 1)
    await click(p, '重开最近关闭的标签')
    await p.locator('.dormant:visible').waitFor()
    await tasks(p, 1)
    assert.equal((await env.cmd('stats')).auth, 1)
    await click(p, '连接会话')
    await p.locator('form input[type=password]').fill(env.password)
    await click(p, '登录')
    await output(p, 'TEST password READY')
    assert.equal((await env.cmd('stats')).auth, 2)
    assert.deepEqual(await ipc(p, 'profiles'), [])
    console.log(
      'T94 temporary SSH reopens offline, reconnects on request, no saved profile created',
    )
  }),
)
