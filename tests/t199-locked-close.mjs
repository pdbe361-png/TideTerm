import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, output, requestNativeClose, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { back, center, click, ipc } from './ops.mjs'

const lock = (p) => p.getByRole('dialog', { name: 'TideTerm 已锁定' })
const master = 'fixture-lock-close-199'

async function enableLock(p) {
  await center(p, '应用锁定')
  await p.getByLabel('启用主密码').check()
  await p.getByLabel('设置主密码', { exact: true }).fill(master)
  await p.getByLabel('确认新主密码', { exact: true }).fill(master)
  await click(p, '保存安全设置')
  await p.getByRole('status').filter({ hasText: '安全设置已保存' }).waitFor({ timeout: 15000 })
  await back(p)
  await click(p, '锁定应用')
  await lock(p).waitFor()
  await assert.rejects(ipc(p, 'profiles'), /locked/)
}

async function exited(app) {
  for (let i = 0; i < 100 && app.exitCode === null; i++) await delay(100)
  assert.equal(app.exitCode, 0, 'locked window exits cleanly')
}

let directory
await desktop(async function idleLockedClose(p, root, app, stopping) {
  directory = root
  await output(p, '中文回显')
  await enableLock(p)
  stopping()
  requestNativeClose(app)
  await exited(app)
})

await desktop(
  async function unopenedLockedClose(p, root, app, stopping) {
    await lock(p).waitFor()
    assert.equal(await p.locator('.shell').count(), 0)
    stopping()
    requestNativeClose(app)
    await exited(app)
  },
  { directory, lockedStart: true },
)

await fixture(async (env) => {
  let lastDirectory
  await desktop(async function activeLockedClose(p, root, app, stopping) {
    lastDirectory = root
    await login(p, env, 'password', true, false, true, '锁定退出测试')
    await click(p, '终端设置')
    await click(p, '工作区布局')
    await p.getByLabel('恢复上次打开的标签').check()
    await click(p, '保存设置')
    await p.locator('.preferences').waitFor({ state: 'hidden' })
    await enableLock(p)
    requestNativeClose(app)
    await lock(p).getByRole('button', { name: '确认退出' }).waitFor()
    await lock(p).getByRole('button', { name: '取消' }).click()
    await tasks(p, 2)
    assert.equal((await env.cmd('stats')).active, 1)
    await assert.rejects(ipc(p, 'profiles'), /locked/)
    requestNativeClose(app)
    await lock(p).getByRole('button', { name: '确认退出' }).waitFor()
    stopping()
    await lock(p)
      .getByRole('button', { name: '确认退出' })
      .click()
      .catch(() => {})
    await exited(app)
    for (let i = 0; i < 30 && (await env.cmd('stats')).active; i++) await delay(100)
    assert.equal((await env.cmd('stats')).active, 0)
  })
  await desktop(
    async function restoredAfterLockedClose(p) {
      await lock(p).waitFor()
      await assert.rejects(ipc(p, 'last_window_layout'), /locked/)
      await lock(p).getByLabel('主密码').fill(master)
      await lock(p).getByRole('button', { name: '解锁', exact: true }).click()
      await p.locator('.dormant').filter({ hasText: '锁定退出测试' }).waitFor()
      await tasks(p, 0)
      assert.equal((await env.cmd('stats')).active, 0)
      console.log(
        'T203 locked exit remembered the layout; protected startup restored offline only after unlock',
      )
    },
    { directory: lastDirectory, lockedStart: true, graceful: true },
  )
})
console.log(
  'T199 native title-bar close on idle/initial lock, live SSH confirmation, cancel and clean password-free exit OK',
)
