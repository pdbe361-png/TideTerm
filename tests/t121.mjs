import assert from 'node:assert/strict'
import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
await fixture((env) =>
  desktop(async function wrappedHint(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    const line = 'echo ' + 'abc '.repeat(64) + '| docker lo'
    await p.keyboard.insertText(line)
    const option = p.locator('.live-hints code').first()
    await option.waitFor()
    const cmd = await option.textContent()
    assert.ok(cmd.startsWith(line + 'gs'))
    const visible = await option.evaluate((el) => {
      const first = el.firstElementChild,
        last = el.lastElementChild
      return (
        first.scrollWidth > first.clientWidth &&
        last.textContent.includes('docker logs') &&
        last.clientWidth >= last.scrollWidth &&
        last.getBoundingClientRect().right <= el.getBoundingClientRect().right + 1
      )
    })
    assert.equal(visible, true)
    await p.screenshot({ path: 'test-results/091-wrap.png' })
    await p.keyboard.press('Tab')
    await output(p, 'docker logs')
    assert.equal((await env.cmd('stats')).typed, cmd.length)
    await p.keyboard.press('Enter')
    await output(p, 'sample output')
    await p.locator('.native-status').waitFor()
    await p.keyboard.type('echo abc')
    await p.locator('.live-hints code').filter({ hasText: 'docker logs' }).first().waitFor()
    await p.keyboard.press('Control+c')
    await output(p, '^C')
    await p.locator('.native-status').waitFor()
    await p.keyboard.insertText('echo ' + 'abc '.repeat(35) + '--token private | docker lo')
    await output(p, 'private | docker lo')
    assert.equal(await p.locator('.live-hints').count(), 0)
    console.log(
      'T121 three display rows, exact suffix, history round trip and wrapped secret filtering OK',
    )
  }),
)
