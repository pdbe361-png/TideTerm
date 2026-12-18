import { desktop, output } from './desktop.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'

let directory
const setRange = async (p, label, value) =>
  p.getByLabel(label).evaluate((el, number) => {
    el.value = String(number)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, value)
await desktop(
  async function appearance94(p, root) {
    directory = root
    await output(p, '中文回显')
    await click(p, '终端设置')
    await p.getByLabel('自定义当前配色').check()
    await p.getByLabel('自定义背景色').fill('#243652')
    await p.getByLabel('自定义文字色').fill('#e4f0ff')
    await p.getByText('ANSI 16 色', { exact: true }).click()
    await p.getByLabel('自定义亮红').fill('#ff3366')
    await p.getByLabel('终端字体').selectOption('Consolas')
    await p.locator('.preferences .fields select').nth(1).selectOption('17')
    await setRange(p, '行高', 150)
    await setRange(p, '字符间距', 2)
    await setRange(p, '背景不透明度', 65)
    await click(p, '标签与工具栏')
    await p.getByLabel('工具栏显示 日志高亮').uncheck()
    await p.getByLabel('工具栏显示 清除滚动历史').uncheck()
    await p.getByLabel('状态栏显示 编码').uncheck()
    await p.getByLabel('状态栏显示 终端尺寸').uncheck()
    await click(p, '保存设置')
    await p.locator('.preferences').waitFor({ state: 'hidden' })
    await p.waitForFunction(
      () =>
        getComputedStyle(document.querySelector('.pane')).backgroundColor ===
        'rgba(36, 54, 82, 0.65)',
    )
    const backs = await p.evaluate(() => ({
      root: getComputedStyle(document.documentElement).backgroundColor,
      viewport: getComputedStyle(document.querySelector('.xterm-viewport')).backgroundColor,
      pane: getComputedStyle(document.querySelector('.pane')).backgroundColor,
      scrollable: getComputedStyle(document.querySelector('.xterm-scrollable-element'))
        .backgroundColor,
    }))
    assert.equal(backs.root, 'rgba(0, 0, 0, 0)')
    assert.equal(backs.viewport, 'rgba(0, 0, 0, 0)')
    assert.equal(backs.scrollable, 'rgba(0, 0, 0, 0)')
    assert.ok(await p.getByLabel('切换渲染模式').isDisabled())
    assert.equal(await p.getByLabel('日志高亮').count(), 0)
    assert.equal(await p.getByLabel('清除滚动历史').count(), 0)
    assert.equal(await p.locator('footer').getByText('UTF-8', { exact: true }).count(), 0)
    assert.equal(await p.locator('footer').getByLabel('终端尺寸').count(), 0)
    const prefs = JSON.parse(await ipc(p, 'terminal_preferences'))
    assert.equal(prefs.customColors.brightRed, '#ff3366')
    assert.equal(prefs.opacity, 65)
    assert.equal(prefs.letterSpacing, 2)
    assert.equal(prefs.height, 150)
    assert.equal((await ipc(p, 'settings')).font, 17)
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.type('ls -la')
    await p.keyboard.insertText(' 中文字体')
    await output(p, '中文字体')
    await p.screenshot({ path: 'test-results/094-appearance.png', omitBackground: true })
    await click(p, '终端设置')
    await setRange(p, '背景不透明度', 40)
    await click(p, '取消')
    assert.deepEqual(JSON.parse(await ipc(p, 'terminal_preferences')), prefs)
    console.log(
      'T155 custom ANSI and background, independent font/size/spacing, visible controls, transparent viewport and cancellation OK',
    )
  },
  { graceful: true },
)
await desktop(
  async function appearanceRestart94(p) {
    await output(p, '中文回显')
    await p.waitForFunction(() =>
      document.querySelector('.shell').classList.contains('translucent'),
    )
    await click(p, '终端设置')
    assert.equal(await p.getByLabel('背景不透明度').inputValue(), '65')
    assert.equal(await p.getByLabel('字符间距').inputValue(), '2')
    assert.equal(await p.getByLabel('自定义背景色').inputValue(), '#243652')
    await click(p, '终端增强')
    await p.getByLabel('界面缩放').selectOption('125')
    await click(p, '保存设置')
    await p.waitForFunction(
      () =>
        Math.abs(parseFloat(getComputedStyle(document.querySelector('.shell')).zoom) - 1.25) < 0.01,
    )
    await click(p, '终端设置')
    await click(p, '恢复默认')
    await click(p, '保存设置')
    await p.waitForFunction(
      () => getComputedStyle(document.querySelector('.pane')).backgroundColor === 'rgb(12, 16, 22)',
    )
    assert.equal(await p.getByLabel('日志高亮').count(), 1)
    assert.equal(await p.getByLabel('切换渲染模式').isEnabled(), true)
    assert.equal(await p.locator('footer').getByText('UTF-8', { exact: true }).count(), 1)
    assert.equal((await ipc(p, 'settings')).font, 15)
    console.log(
      'T155 restart persisted custom appearance, 125 percent zoom, reset and standard renderer OK',
    )
  },
  { directory, graceful: true },
)
