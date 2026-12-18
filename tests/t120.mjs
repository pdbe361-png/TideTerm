import assert from 'node:assert/strict'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
await fixture((env) =>
  desktop(async function themedPrompt(p) {
    await env.cmd('theme')
    await login(p, env, 'password', true)
    await output(p, 'git:(main) ✗')
    await p.locator('.native-status').waitFor()
    assert.equal((await env.cmd('stats')).typed, 0)
    await p.keyboard.type('docker lo')
    await p.locator('.live-hints code').filter({ hasText: 'docker logs' }).first().waitFor()
    await p.keyboard.press('Control+c')
    await output(p, '^C')
    await p.locator('.native-status').waitFor()
    await p.keyboard.type('two-lines')
    await p.keyboard.press('Enter')
    await output(p, '╰─❯')
    await p.locator('.native-status').waitFor()
    await p.keyboard.type('docker lo')
    await p.waitForFunction(() =>
      document.querySelector('.ghost-hint')?.textContent.startsWith('gs'),
    )
    await p.screenshot({ path: 'test-results/091-zsh.png' })
    const picked = await p.locator('.live-hints code').first().textContent()
    await p.keyboard.press('Tab')
    await output(p, '❯ docker logs')
    assert.equal((await env.cmd('stats')).typed, 9 + 1 + 9 + 1 + picked.length)
    console.log('T120 ANSI, fragmented Git prompt, two lines and Tab suffix only OK')
  }),
)
