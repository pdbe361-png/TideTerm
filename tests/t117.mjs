import { desktop, output, tasks } from './desktop.mjs'
import { login, fixture } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readdirSync, readFileSync } from 'node:fs'
await fixture(async (env) => {
  let directory
  const marker = 'never-replay-117'
  await desktop(async function interruptedWindow(p, dir) {
    directory = dir
    await output(p, '中文回显')
    await click(p, '关闭 本地回显')
    await login(p, env, 'password', true, false, true, 'saved-one')
    await login(p, env, 'password', false, false, true, 'saved-two')
    await login(p, env, 'password', false)
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.insertText(marker)
    await output(p, marker)
    await p.locator('.tab-label').first().click()
    await click(p, '自定义分屏')
    const boxes = p.locator('.split-picker input')
    await boxes.nth(0).check()
    await boxes.nth(1).check()
    await boxes.nth(2).uncheck()
    await click(p, '应用分屏')
    await p.locator('.pane:visible').nth(1).waitFor()
    await p.waitForTimeout(950)
    const folder = join(dir, 'windows')
    const names = readdirSync(folder).filter((k) => k.endsWith('.layout'))
    assert.equal(names.length, 1)
    const bytes = readFileSync(join(folder, names[0]))
    for (const x of [marker, env.password, 'saved-one', 'ssh:']) assert.ok(!bytes.includes(x))
    assert.deepEqual(await ipc(p, 'pending_windows'), [])
  })
  await desktop(
    async function afterCrash(p) {
      await output(p, '中文回显')
      await p.getByRole('button', { name: '恢复离线布局' }).waitFor()
      const prev = await ipc(p, 'pending_windows')
      assert.equal(prev[0].layout.tabs.length, 2)
      assert.equal(prev[0].layout.split.length, 2)
      assert.ok(!JSON.stringify(prev).includes(marker))
      await tasks(p, 1)
      assert.equal((await env.cmd('stats')).active, 0)
      await click(p, '恢复离线布局')
      await p.locator('.dormant:visible').nth(1).waitFor()
      await p.getByRole('button', { name: '恢复离线布局' }).waitFor({ state: 'detached' })
      assert.equal(await p.locator('.dormant').count(), 2)
      assert.equal((await env.cmd('stats')).active, 0)
      await tasks(p, 1)
    },
    { directory, graceful: true },
  )
  await desktop(
    async function cleanWindow(p) {
      await output(p, '中文回显')
      assert.deepEqual(await ipc(p, 'pending_windows'), [])
      assert.equal((await env.cmd('stats')).active, 0)
    },
    { directory, graceful: true },
  )
  console.log(
    'T117 abrupt exit, two saved tabs and split recovered offline, transient session and commands excluded, clean exit OK',
  )
})
