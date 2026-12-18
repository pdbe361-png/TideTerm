import { desktop, output, tasks, requestNativeClose } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, center, back } from './ops.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

await fixture(async (env) => {
  await desktop(async function exitGuard(p, root, app, expectExit) {
    await login(p, env, 'password', true, false, true, '测试集群')
    await click(p, '保护当前标签')
    const guard = p.locator('.window-guard')
    const ask = async () => {
      requestNativeClose(app)
      await guard.waitFor()
      assert.equal(await guard.locator('.guard-target').count(), 2)
      assert.match(await guard.innerText(), new RegExp('test@127.0.0.1:' + env.port))
    }
    await ask()
    assert.equal(await guard.locator(':focus').innerText(), '取消')
    const quit = guard.getByRole('button', { name: '确认退出' })
    assert.ok(await quit.isDisabled())
    await guard.getByLabel('同时关闭 1 个受保护的标签').check()
    assert.ok(await quit.isEnabled())
    await ask()
    assert.equal(await guard.count(), 1)
    await p.keyboard.press('Escape')
    await guard.waitFor({ state: 'detached' })
    await tasks(p, 2)
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.insertText('cancel-works')
    await output(p, 'cancel-works')
    await center(p)
    await ask()
    assert.ok(await quit.isDisabled())
    await guard.getByRole('button', { name: '取消' }).click()
    await back(p)
    assert.equal((await env.cmd('stats')).active, 1)
    assert.ok(!readFileSync(join(root, 'diagnostics.log'), 'utf8').includes('Shutdown'))
    await click(p, '解除标签保护')
    await ask()
    expectExit()
    await quit.click()
    for (let i = 0; i < 80 && app.exitCode === null; i++) await delay(80)
    assert.equal(app.exitCode, 0)
    for (let i = 0; i < 40 && (await env.cmd('stats')).active; i++) await delay(50)
    assert.equal((await env.cmd('stats')).active, 0)
    console.log(
      'T37: repeated native close, protected exit, nested dialog, cancel preserves SSH I/O and confirmed exit releases the connections OK',
    )
  })
})
