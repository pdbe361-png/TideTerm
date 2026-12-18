import assert from 'node:assert/strict'
import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { choice, enableRemote, interruptLine } from './remote-hints.mjs'
await fixture((env) =>
  desktop(async function containerHints(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await enableRemote(p, 'Docker 容器')
    await p.keyboard.type('docker exec -it ap')
    await choice(p, 'api-live').waitFor()
    assert.equal(await choice(p, 'api-old').count(), 0)
    await p.keyboard.press('Tab')
    await output(p, 'docker exec -it api-live')
    await interruptLine(p)
    await p.keyboard.type('docker start ap')
    await choice(p, 'api-old').waitFor()
    assert.equal(await choice(p, 'api-live').count(), 0)
    await interruptLine(p)
    await p.keyboard.type('docker logs --tail 20 ap')
    await choice(p, 'api-old').waitFor()
    assert.equal(await p.locator('.live-hints code').count(), 3)
    await p.screenshot({ path: 'test-results/091-docker.png' })
    const stats = await env.cmd('stats')
    assert.deepEqual(stats.hints, ['containers'])
    assert.deepEqual(stats.actions, [])
    console.log('T124 Docker exec/start/logs context, state, cache, safe names and no action OK')
  }),
)
