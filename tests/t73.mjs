import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function instant(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    assert.equal((await env.cmd('stats')).typed, 0)
    assert.equal(
      await p.evaluate(() => document.activeElement?.classList.contains('xterm-helper-textarea')),
      true,
    )
    await p.keyboard.type('docker lo')
    await output(p, 'docker lo')
    await p.waitForFunction(() =>
      document.querySelector('.ghost-hint')?.textContent.startsWith('gs'),
    )
    assert.match(await p.locator('.live-hints button').first().innerText(), /docker logs/)
    assert.equal((await env.cmd('stats')).typed, 9)
    assert.equal(await p.locator('.shell-status').count(), 0)
    await p.screenshot({ path: 'test-results/instant-ssh.png' })
    console.log('T73 direct login + 9 bytes only, automatic list and inline suffix OK')
  }),
)
