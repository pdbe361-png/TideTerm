import assert from 'node:assert/strict'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc, center, back } from './ops.mjs'

const hotkey = 'Ctrl+Alt+F9'
const state = (p, action) => ipc(p, 'desktop_fixture', { action })
const visible = (p, wanted) =>
  p.waitForFunction(
    async (wanted) =>
      (await window.__TAURI_INTERNALS__.invoke('desktop_fixture', { action: 'visible' })) ===
      wanted,
    wanted,
  )
const configure = (p, tray, shortcut = '') => ipc(p, 'desktop_configure', { tray, shortcut })
const settings = async (p) => {
  await click(p, '终端设置')
  await click(p, '桌面功能')
}

let directory
await fixture(async (env) => {
  await env.cmd('native')
  await desktop(async function trayAndWake(p, root, app, stopping) {
    directory = root
    await login(p, env, 'password', true, false, true, '本地托盘测试')
    await settings(p)
    await p.getByLabel('启用系统托盘').check()
    await p.getByLabel('启用全局唤起快捷键').check()
    await p.getByLabel('唤起修饰键').selectOption('Ctrl+Shift')
    await p.getByLabel('唤起键', { exact: true }).selectOption('C')
    await click(p, '保存设置')
    await p.getByRole('alert').filter({ hasText: '唤起快捷键与' }).waitFor()
    await p.getByLabel('唤起修饰键').selectOption('Ctrl+Alt')
    await p.getByLabel('唤起键', { exact: true }).selectOption('F9')
    await click(p, '保存设置')
    const hide = p.getByRole('button', { name: '收起到托盘' })
    await hide.waitFor({ timeout: 15000 })
    await settings(p)
    await p.getByText('已注册 ' + hotkey, { exact: true }).waitFor()
    await click(p, '取消')
    const before = await env.cmd('stats')
    await hide.click()
    await visible(p, false)
    assert.equal(await state(p, 'hotkey'), true)
    await visible(p, true)
    await tasks(p, 2)
    assert.equal((await env.cmd('stats')).auth, before.auth)
    await output(p, 'TEST password READY')
    await state(p, 'desktop-hide')
    await visible(p, false)
    await state(p, 'desktop-show')
    await visible(p, true)
    // Actual Windows RegisterHotKey rejects a duplicate registration in a second process.
    await desktop(
      async function conflictingShortcut(other) {
        await output(other, '中文回显')
        const status = await configure(other, false, hotkey)
        assert.equal(status.shortcutFailed, true)
        assert.equal(status.wakeShortcut, '')
        assert.equal((await configure(other, false, 'Ctrl+Alt+F8')).wakeShortcut, 'Ctrl+Alt+F8')
        assert.equal((await configure(other, false)).wakeShortcut, '')
      },
      { graceful: true },
    )
    const prefs = JSON.parse(await ipc(p, 'terminal_preferences'))
    assert.equal(prefs.trayEnabled, true)
    assert.equal(prefs.wakeShortcut, hotkey)
    const master = 'fixture-desktop-lock-174'
    await center(p, '应用锁定')
    await p.getByLabel('启用主密码').check()
    await p.getByLabel('设置主密码', { exact: true }).fill(master)
    await p.getByLabel('确认新主密码', { exact: true }).fill(master)
    await click(p, '保存安全设置')
    await p.getByRole('status').filter({ hasText: '安全设置已保存' }).waitFor({ timeout: 15000 })
    await back(p)
    await click(p, '锁定应用')
    const lock = p.getByRole('dialog', { name: 'TideTerm 已锁定' })
    await lock.waitFor()
    await state(p, 'desktop-hide')
    await visible(p, false)
    assert.equal(await state(p, 'hotkey'), true)
    await visible(p, true)
    await lock.waitFor()
    await assert.rejects(ipc(p, 'profiles'), /locked/)
    await lock.getByLabel('主密码', { exact: true }).fill(master)
    await lock.getByRole('button', { name: '解锁', exact: true }).click()
    await lock.waitFor({ state: 'hidden', timeout: 15000 })
    await output(p, 'TEST password READY')
    await tasks(p, 2)
    await center(p, '应用锁定')
    await p.getByLabel('启用主密码').uncheck()
    await p.getByLabel('当前主密码').fill(master)
    await click(p, '保存安全设置')
    await p.getByRole('status').filter({ hasText: '安全设置已保存' }).waitFor({ timeout: 15000 })
    await back(p)
    await state(p, 'desktop-exit')
    await p.locator('.window-guard').waitFor()
    await p.locator('.window-guard').getByRole('button', { name: '取消' }).click()
    await tasks(p, 2)
    await state(p, 'desktop-exit')
    await p.locator('.window-guard').waitFor()
    stopping()
    await p
      .locator('.window-guard')
      .getByRole('button', { name: '确认退出' })
      .click()
      .catch(() => {})
    for (let i = 0; i < 100 && app.exitCode === null; i++)
      await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(app.exitCode, 0)
    console.log(
      'T174 native tray hide/show, WM_HOTKEY, shortcut conflicts, locked-window wake, live SSH and guarded exit OK',
    )
  })
})

await desktop(
  async function restoredTray(p) {
    await output(p, '中文回显')
    const hide = p.getByRole('button', { name: '收起到托盘' })
    await hide.waitFor()
    await settings(p)
    assert.equal(await p.getByLabel('启用系统托盘').isChecked(), true)
    assert.equal(await p.getByLabel('启用全局唤起快捷键').isChecked(), true)
    await p.getByText('已注册 ' + hotkey, { exact: true }).waitFor()
    await p.getByLabel('启用系统托盘').uncheck()
    await p.getByLabel('启用全局唤起快捷键').uncheck()
    await click(p, '保存设置')
    await hide.waitFor({ state: 'hidden' })
    await assert.rejects(state(p, 'hotkey'))
    await assert.rejects(ipc(p, 'desktop_hide'))
    await desktop(
      async function releasedShortcut(other) {
        await output(other, '中文回显')
        assert.equal((await configure(other, false, hotkey)).wakeShortcut, hotkey)
        assert.equal((await configure(other, false)).wakeShortcut, '')
      },
      { graceful: true },
    )
    const prefs = JSON.parse(await ipc(p, 'terminal_preferences'))
    assert.equal(prefs.trayEnabled, false)
    assert.equal(prefs.wakeShortcut, '')
    console.log(
      'T174 desktop preferences survive restart; disable releases native shortcut and hides tray entry',
    )
  },
  { directory, graceful: true },
)
