import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function choices(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    const ready = p.locator('.native-status')
    const choices = p.locator('.live-hints button')
    const press = (k) => p.keyboard.press(k)
    await ready.waitFor()
    await p.locator('.xterm-screen:visible').click()
    await env.cmd('lag')
    await p.keyboard.type('ls', { delay: 8 })
    await p.waitForFunction(
      () => document.querySelector('.live-hints code')?.textContent === 'ls -la',
    )
    await press('ArrowUp')
    assert.equal(await choices.last().getAttribute('aria-selected'), 'true')
    await press('ArrowDown')
    await press('ArrowDown')
    await press('Tab')
    await output(p, '# ls -lh')
    assert.equal((await env.cmd('stats')).typed, 6)
    await press('Control+c')
    await output(p, '^C')
    await ready.waitFor()
    await p.keyboard.type('docker lo')
    await p.waitForFunction(() => document.querySelector('.ghost-hint')?.textContent === 'gs -f ')
    await press('Control+ArrowRight')
    await p.waitForFunction(() => document.querySelector('.ghost-hint')?.textContent === '-f ')
    await press('ArrowRight')
    await output(p, '# docker logs -f')
    await press('Control+c')
    await ready.waitFor()
    await p.keyboard.type('git st')
    await output(p, 'git st')
    await choices.first().filter({ hasText: 'git status' }).click()
    await output(p, '# git status')
    assert.doesNotMatch(await p.locator('.xterm-rows:visible').innerText(), /sample output/)
    await press('Control+c')
    await ready.waitFor()
    await p.keyboard.type('doc')
    await choices.first().waitFor()
    await press('Escape')
    await press('Tab')
    await output(p, 'TAB_OK')
    console.log(
      'T78 automatic keyboard selection, word, suffix, click, no Enter, escape to native Tab OK',
    )
  }),
)
