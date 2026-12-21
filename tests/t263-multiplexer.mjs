import assert from 'node:assert/strict'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click } from './ops.mjs'

await fixture(async (env) => {
  await env.cmd('native')
  await desktop(async function multiplexer(p) {
    await login(p, env, 'password', true, false, true, 'Multiplexer fixture')
    const before = (await env.cmd('stats')).typed
    await center(p, '终端复用')
    await click(p, '检测已有远端会话')
    const row = p.locator('.op-item').filter({ hasText: 'fixture-ops' })
    await row.waitFor()
    assert.equal(await p.getByText('bad;unsafe').count(), 0)
    await row.getByRole('button', { name: '连接此会话' }).click()
    await p
      .locator('.multiplexer-review')
      .getByText("tmux attach-session -t '=fixture-ops'", { exact: true })
      .waitFor()
    await click(p, '确认并填入命令栏')
    assert.equal(
      await p.getByLabel('命令输入').inputValue(),
      "tmux attach-session -t '=fixture-ops'",
    )
    assert.equal((await env.cmd('stats')).typed, before)
    await click(p, '关闭命令栏')
    await center(p, '终端复用')
    await p.getByLabel('终端复用工具').selectOption('screen')
    await click(p, '检测已有远端会话')
    const screen = p.locator('.op-item').filter({ hasText: '1234.fixture-session' })
    await screen.waitFor()
    assert.equal(await p.getByText('7777.bad;unsafe').count(), 0)
    await screen.getByRole('button', { name: '连接此会话' }).click()
    await p
      .locator('.multiplexer-review')
      .getByText("screen -r '1234.fixture-session'", { exact: true })
      .waitFor()
    await click(p, '确认并填入命令栏')
    assert.equal(await p.getByLabel('命令输入').inputValue(), "screen -r '1234.fixture-session'")
    assert.equal((await env.cmd('stats')).typed, before)
    await click(p, '关闭命令栏')
    console.log(
      'T263 read-only tmux/screen detection, unsafe names ignored, explicit confirmation fills only current session without sending',
    )
  })
})
