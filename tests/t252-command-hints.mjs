import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { enableRemote, interruptLine } from './remote-hints.mjs'

await fixture(async (env) => {
  writeFileSync(join(env.root, 'remote', 'tide-file'), 'fixture')
  await env.cmd('native')
  await desktop(async function operatorHints(p) {
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await p.locator('.xterm-screen:visible').click()
    const hints = p.locator('.live-hints [role=option]')
    await p.keyboard.type('chown -R')
    await hints.filter({ hasText: 'chown -R' }).waitFor()
    await p.keyboard.press('Tab')
    await output(p, 'chown -R')
    await p.locator('.parameter-help').filter({ hasText: '<用户[:组]>' }).waitFor()
    await p.keyboard.type('fixture:group ')
    await p.locator('.parameter-help').filter({ hasText: '<文件或目录>' }).waitFor()
    await p.keyboard.type('/tide')
    await p.waitForTimeout(250)
    assert.equal(await hints.filter({ hasText: 'tide-file' }).count(), 0)
    await interruptLine(p)
    await enableRemote(p, '文件与目录')
    await p.keyboard.type('chgrp group /tide')
    await hints.filter({ hasText: 'tide-file' }).waitFor()
    await interruptLine(p)
    for (const [input, suggestion, help] of [
      ['rsync --exc', 'rsync --exclude', '--exclude <模式>'],
      ['tar -czf', 'tar -czf', '-czf <归档文件>'],
      ['journalctl -p w', 'journalctl -p warning', undefined],
      ['tmux attach -t', 'tmux attach -t', '-t <会话>'],
      ['screen -r', 'screen -r', '-r <会话>'],
    ]) {
      await p.keyboard.type(input)
      await hints.filter({ hasText: suggestion }).waitFor()
      await p.keyboard.press('Tab')
      await output(p, suggestion)
      if (help) await p.locator('.parameter-help').filter({ hasText: help }).waitFor()
      await interruptLine(p)
    }
    console.log(
      'T252 native prompt, permission-gated SFTP paths, options, argument help and Tab without command execution OK',
    )
  })
})
