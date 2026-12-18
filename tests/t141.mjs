import { fixture, login } from './fixture.mjs'
import { desktop } from './desktop.mjs'
import { click } from './ops.mjs'
import { interruptLine } from './remote-hints.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function expandedPreview(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await click(p, '稳定性诊断')
    await p.getByLabel('本次连接启用预测回显').check()
    await click(p, '关闭诊断')
    await p.locator('.xterm-screen:visible').click()
    const input = 'docker exec -it web01'
    for (const lag of [424, 1085]) {
      await env.cmd('echo' + lag)
      const before = (await env.cmd('stats')).typed
      await p.keyboard.type(input)
      await p.locator('.echo-preview').filter({ hasText: input }).waitFor({ timeout: 450 })
      assert.equal(await p.locator('.live-hints').count(), 0)
      await p.locator('.echo-preview').waitFor({ state: 'hidden' })
      await p.waitForFunction(
        (q) =>
          document
            .querySelector('.terminal-host:not([style*="display: none"]) .xterm-rows')
            ?.textContent.trimEnd()
            .endsWith(q) ||
          [...document.querySelectorAll('.terminal-host')].some(
            (t) =>
              t.clientWidth && t.querySelector('.xterm-rows')?.textContent.trimEnd().endsWith(q),
          ),
        input,
      )
      assert.equal((await env.cmd('stats')).typed - before, input.length)
      await interruptLine(p)
    }
    console.log('T141 slow SSH preview reconciled once at 424/1085 ms')
  }),
)
