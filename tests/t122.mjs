import assert from 'node:assert/strict'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click } from './ops.mjs'
import { choice, enableRemote, interruptLine } from './remote-hints.mjs'
await fixture((env) =>
  desktop(async function installedCommands(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await p.keyboard.type('tide-rem')
    await output(p, 'tide-rem')
    await p.waitForTimeout(320)
    assert.deepEqual((await env.cmd('stats')).hints, [])
    await click(p, '远程补全')
    assert.equal(await p.getByLabel('远端命令', { exact: true }).isChecked(), false)
    await click(p, '取消')
    await enableRemote(p, '远端命令')
    await choice(p, 'tide-remote-tool').waitFor()
    assert.equal(await p.locator('.live-hints code').count(), 1)
    assert.equal((await env.cmd('stats')).typed, 8)
    await p.keyboard.press('Tab')
    await output(p, 'tide-remote-tool')
    assert.equal((await env.cmd('stats')).typed, 16)
    await interruptLine(p)
    await p.keyboard.type('tide-')
    await choice(p, 'tide-remote-tool').waitFor()
    assert.deepEqual((await env.cmd('stats')).hints, ['commands'])
    await click(p, '远程补全')
    await click(p, '关闭并清除缓存')
    await p.waitForTimeout(310)
    assert.equal(await choice(p, 'tide-remote-tool').count(), 0)
    assert.deepEqual((await env.cmd('stats')).hints, ['commands'])
    console.log(
      'T122 opt-in, fixed exec, remote-only executable, dedup, suffix, cache and revocation OK',
    )
  }),
)
