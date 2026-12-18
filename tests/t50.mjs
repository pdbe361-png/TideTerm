import { desktop, output, tasks } from './desktop.mjs'
import { click, ipc } from './ops.mjs'
import { fixture, login } from './fixture.mjs'
import assert from 'node:assert/strict'

await fixture(async (env) =>
  desktop(async function integration(p) {
    const press = (name) => click(p, name)
    await login(p, env, 'password', true, false, true, '回归测试')
    const saved = await ipc(p, 'profiles')
    await press('终端设置')
    await p.getByRole('button', { name: /白纸/ }).click()
    await press('鼠标操作')
    await p.getByLabel('有选区时复制', { exact: false }).check()
    await press('快捷键')
    await press('录制搜索标签')
    await p.keyboard.press('Control+Shift+j')
    await press('保存设置')
    await p.locator('.preferences').waitFor({ state: 'detached' })
    await p.waitForFunction(() =>
      [...document.querySelectorAll('.xterm-viewport')].every(
        (el) => getComputedStyle(el).backgroundColor === 'rgb(247, 248, 250)',
      ),
    )
    await press('放大字号')
    await p.waitForFunction(
      async () => (await window.__TAURI_INTERNALS__.invoke('settings')).font === 16,
    )
    const prefs = await ipc(p, 'terminal_preferences')
    const settings = await ipc(p, 'settings')
    assert.equal(JSON.parse(prefs).right, 'smart')
    assert.equal(JSON.parse(prefs).keys.picker, 'KeyJ')
    await assert.rejects(
      ipc(p, 'save_settings', { settings: { font: 23, sidebar: false }, terminal: 'invalid-json' }),
    )
    assert.deepEqual(await ipc(p, 'settings'), settings)
    assert.equal(await ipc(p, 'terminal_preferences'), prefs)
    await p.keyboard.press('Control+Shift+j')
    await p.getByRole('combobox', { name: '搜索已打开的标签' }).waitFor()
    await p.keyboard.press('Escape')
    await press('命令栏')
    await press('多行编辑')
    await p.getByLabel('命令输入', { exact: true }).fill('draft-only-681\npwd')
    await press('预览发送')
    await env.cmd('drop')
    await p.getByRole('button', { name: '确认发送' }).waitFor({ state: 'detached' })
    await p.locator('form input[type=password]').fill(env.password)
    await press('登录')
    await output(p, 'TEST password READY')
    assert.equal(await p.getByLabel('命令输入', { exact: true }).inputValue(), '')
    assert.deepEqual(await ipc(p, 'profiles'), saved)
    assert.equal(await ipc(p, 'terminal_preferences'), prefs)
    await press('关闭命令栏')
    await press('新建回显标签')
    await output(p, '中文回显')
    await tasks(p, 3)
    await p.screenshot({ path: 'test-results/paper-demo.png' })
    const body = await p.locator('.terminal-host:visible .xterm-rows').innerText()
    assert.ok(!body.includes('draft-only-681'))
    console.log(
      'T50 live terminal theme, settings transaction rollback, toolbar font, custom picker, stale draft reset at reconnect, profiles intact OK',
    )
  }),
)
