import assert from 'node:assert/strict'
import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { choice, enableRemote, interruptLine } from './remote-hints.mjs'
import { click } from './ops.mjs'
await fixture((env) =>
  desktop(async function serviceHints(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await enableRemote(p, 'systemd 服务')
    await p.keyboard.type('systemctl status ord')
    await choice(p, 'orders.service').waitFor()
    assert.equal(await p.locator('.live-hints code').count(), 2)
    await p.keyboard.press('Tab')
    await output(p, 'systemctl status orders.service')
    await interruptLine(p)
    await p.keyboard.type('journalctl -fu ord')
    await choice(p, 'orders-worker@1.service').waitFor()
    await interruptLine(p)
    assert.deepEqual((await env.cmd('stats')).hints, ['services'])
    await env.cmd('denyHints')
    await enableRemote(p, 'systemd 服务')
    await p.keyboard.type('sudo systemctl restart ord')
    await output(p, 'restart ord')
    await p.waitForTimeout(620)
    assert.deepEqual((await env.cmd('stats')).hints, ['services', 'services'])
    assert.equal(await choice(p, 'orders.service').count(), 0)
    await click(p, '远程补全')
    await p.getByText(/上次查询不可用/).waitFor()
    await click(p, '取消')
    await interruptLine(p)
    await p.keyboard.type('docker lo')
    await choice(p, 'docker logs').waitFor()
    assert.deepEqual((await env.cmd('stats')).actions, [])
    console.log(
      'T125 systemctl/journalctl, service states, permission denied, local fallback and no action OK',
    )
  }),
)
