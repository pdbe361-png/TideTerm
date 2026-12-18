import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'

await fixture((env) =>
  desktop(async function shortcutPreset(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await click(p, '终端设置')
    await click(p, '快捷键')
    await p.getByLabel('快捷键方案').selectOption('classic')
    assert.equal(await p.getByLabel('录制搜索标签').innerText(), 'Alt+O')
    assert.equal(await p.getByLabel('录制复制选区').innerText(), 'Ctrl+Insert')
    await click(p, '保存设置')
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.press('Alt+o')
    await p.getByRole('combobox', { name: '搜索已打开的标签' }).waitFor()
    await p.keyboard.press('Escape')
    await p.keyboard.press('Alt+r')
    await p.getByRole('dialog', { name: '命令历史管理' }).waitFor()
    await click(p, '关闭历史管理')
    // Simulate clipboard access in the isolated WebView; no system clipboard is changed.
    await p.locator('.tab-label').first().click()
    await output(p, '中文回显')
    await p.evaluate(() => {
      window.copiedPreset = []
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text) => window.copiedPreset.push(text),
          readText: async () => 'preset-clip',
        },
      })
    })
    const screen = p.locator('.xterm-screen:visible')
    const box = await screen.boundingBox()
    await p.mouse.move(box.x + 1, box.y + 8)
    await p.mouse.down()
    await p.mouse.move(box.x + 96, box.y + 8, { steps: 6 })
    await p.mouse.up()
    await p.keyboard.press('Control+Insert')
    await p.waitForFunction(() => window.copiedPreset.some((text) => text.includes('TideTerm')))
    await p.keyboard.press('Control+Shift+c')
    await p.waitForFunction(() => window.copiedPreset.length === 2)
    await p.keyboard.press('Shift+Insert')
    await output(p, 'preset-clip')
    await p.locator('.tab-label').nth(1).click()
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.press('Control+d')
    await output(p, 'CTRL_D_OK')
    assert.equal((await env.cmd('stats')).ctrl, 1)
    await click(p, '终端设置')
    await click(p, '快捷键')
    assert.equal(await p.getByLabel('快捷键方案').inputValue(), 'classic')
    await click(p, '录制查找终端')
    await p.keyboard.press('Alt+o')
    await p.locator('.preferences [role=alert]').filter({ hasText: '已用于' }).waitFor()
    await p.keyboard.press('Control+Shift+g')
    assert.equal(await p.getByLabel('快捷键方案').inputValue(), 'custom')
    await p.getByLabel('快捷键方案').selectOption('default')
    await click(p, '保存设置')
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.press('Control+Shift+f')
    await p.getByPlaceholder('查找终端内容').waitFor()
    const saved = JSON.parse(await ipc(p, 'terminal_preferences'))
    assert.equal(saved.keys.picker, 'KeyK')
    console.log('T149 preset, labels, Alt controls, conflicts, Ctrl+D and restore OK')
  }),
)
