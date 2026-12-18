import assert from 'node:assert/strict'
import { desktop, output, tasks } from './desktop.mjs'
import { click, ipc } from './ops.mjs'

let directory
await desktop(
  async function privacyAndTheme169(page, root) {
    directory = root
    await output(page, '中文回显')
    await click(page, '终端设置')
    await page.getByLabel('界面主题').selectOption('light')
    await click(page, '鼠标操作')
    await page.getByLabel('剪贴板自动清理').selectOption('30')
    await click(page, '保存设置')
    await page.waitForFunction(() => document.documentElement.dataset.uiTheme === 'light')
    assert.equal(
      await page
        .locator('.sidebar')
        .evaluate((element) => getComputedStyle(element).backgroundColor),
      'rgb(245, 248, 251)',
    )
    assert.equal(
      await page
        .locator('.xterm-screen:visible')
        .evaluate((element) => getComputedStyle(element.closest('.pane')).backgroundColor),
      'rgb(12, 16, 22)',
      'terminal palette remains independent',
    )
    await click(page, '终端设置')
    assert.equal(
      await page
        .locator('.preferences')
        .evaluate((element) => getComputedStyle(element).colorScheme),
      'light',
    )
    await click(page, '关闭设置')
    await page.locator('.xterm-screen:visible').click()
    await page.keyboard.type('privacy-fixture-only')
    await output(page, 'privacy-fixture-only')
    await click(page, '遮罩终端内容')
    await page.getByText('终端内容已遮罩').waitFor()
    assert.equal(await page.locator('.terminal-host').isVisible(), false)
    await page.keyboard.type('masked-typing')
    await tasks(page, 1)
    await page.getByRole('button', { name: '显示终端', exact: true }).click()
    await output(page, 'privacy-fixture-only')
    assert.doesNotMatch(await page.locator('.xterm-rows').innerText(), /masked-typing/)

    // Use the isolated debug clipboard service. This does not access the actual desktop clipboard.
    assert.equal(await ipc(page, 'clipboard_fixture', { replace: false }), false)
    const screen = page.locator('.xterm-screen:visible')
    const bounds = await screen.boundingBox()
    await page.mouse.move(bounds.x + 2, bounds.y + 7)
    await page.mouse.down()
    await page.mouse.move(bounds.x + 90, bounds.y + 7, { steps: 6 })
    await page.mouse.up()
    await page.keyboard.press('Control+Shift+c')
    await page.waitForFunction(() =>
      window.__TAURI_INTERNALS__.invoke('clipboard_fixture', { replace: false }),
    )
    await page.waitForFunction(
      async () =>
        !(await window.__TAURI_INTERNALS__.invoke('clipboard_fixture', { replace: false })),
    )
    await ipc(page, 'copy_text', { text: 'temporary-copy', seconds: 30 })
    await ipc(page, 'clipboard_fixture', { replace: true })
    await page.waitForTimeout(1400)
    assert.equal(
      await ipc(page, 'clipboard_fixture', { replace: false }),
      true,
      'later clipboard update survives',
    )

    await click(page, '终端设置')
    await page.getByLabel('界面主题').selectOption('system')
    await click(page, '保存设置')
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'dark' }],
    })
    await page.waitForFunction(() => document.documentElement.dataset.uiTheme === 'dark')
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'light' }],
    })
    await page.waitForFunction(() => document.documentElement.dataset.uiTheme === 'light')
    await click(page, '终端设置')
    await page.getByLabel('界面主题').selectOption('light')
    await click(page, '保存设置')
  },
  { graceful: true },
)
await desktop(
  async function privacySettingsRestart169(page) {
    await page.waitForFunction(() => document.documentElement.dataset.uiTheme === 'light')
    const saved = JSON.parse(await ipc(page, 'terminal_preferences'))
    assert.equal(saved.uiTheme, 'light')
    assert.equal(saved.clipboardExpiry, 30)
  },
  { directory, graceful: true },
)
console.log(
  'T169 terminal display mask, independent UI palette, persisted light/system themes and clipboard generation expiry OK',
)
