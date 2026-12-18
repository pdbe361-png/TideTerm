import assert from 'node:assert/strict'
import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
await fixture((env) =>
  desktop(async function steadyLayout(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await p.keyboard.type('docker lo')
    const list = p.locator('.live-hints')
    await list.waitFor()
    const first = await list.boundingBox()
    await p.evaluate(() => {
      const list = document.querySelector('.live-hints')
      window.layoutUpdates = 0
      new MutationObserver((entries) => (window.layoutUpdates += entries.length)).observe(list, {
        attributes: true,
        attributeFilter: ['style'],
      })
    })
    for (let i = 0; i < 5; i++) await p.keyboard.press('ArrowDown')
    assert.equal(await p.evaluate(() => window.layoutUpdates), 0)
    assert.deepEqual(await list.boundingBox(), first)
    assert.equal(await list.locator('[aria-selected="true"]').count(), 1)
    const picked = await list.locator('[aria-selected="true"] code').textContent()
    assert.equal(picked.trimEnd(), 'docker logs --tail 200')
    await p.keyboard.press('Tab')
    await output(p, 'docker logs --tail 200')
    assert.equal((await env.cmd('stats')).typed, picked.length)
    await p.keyboard.press('Control+c')
    await p.locator('.native-status').waitFor()
    await p.keyboard.insertText('echo 中文')
    await output(p, 'echo 中文')
    console.log('T136 stable list position, keyboard selection, suffix and CJK echo OK')
  }),
)
