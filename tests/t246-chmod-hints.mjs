import assert from 'node:assert/strict'
import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { interruptLine } from './remote-hints.mjs'

await fixture((env) =>
  desktop(async function chmodHints(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.type('chmod -')
    const hints = p.locator('.live-hints [role=option]')
    await hints.filter({ hasText: 'chmod -R' }).waitFor()
    await p.keyboard.press('Tab')
    await output(p, 'chmod -R')
    await hints.filter({ hasText: '755' }).waitFor()
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('Tab')
    await output(p, 'chmod -R 644')
    await p.locator('.parameter-help').filter({ hasText: '<文件或目录>' }).waitFor()
    await interruptLine(p)
    await p.keyboard.type('chmod 6')
    await hints.filter({ hasText: '644' }).waitFor()
    assert.ok(await hints.filter({ hasText: '600' }).count())
    await interruptLine(p)
    console.log(
      'T246 live chmod flags and numeric permissions, arrow selection/Tab, and operand help OK',
    )
  }),
)
