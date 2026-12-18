import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { desktop, output, tasks } from './desktop.mjs'
import { back, center, click, ipc } from './ops.mjs'

const shellColors = [
  ['html', 'backgroundColor', '#0c1016', '#ffffff'],
  ['html', 'color', '#d7dfeb', '#233448'],
  ['.sidebar', 'backgroundColor', '#141b24', '#f5f8fb'],
  ['.brand', 'color', '#f4f7fb', '#225b83'],
  ['.profile-filter', 'backgroundColor', '#111721', '#f4f7fa'],
  ['.ops-entry', 'backgroundColor', '#1d2a39', '#e9f0f6'],
  ['.tools', 'color', '#c1cdda', '#33485d'],
]
const settingsColors = [
  ['.preferences', 'backgroundColor', '#141b24', '#f5f8fb'],
  ['.preferences', 'color', '#d8e5f5', '#225b83'],
  ['.preferences nav', 'backgroundColor', '#101722', '#f4f7fa'],
  ['.preferences nav button.selected', 'backgroundColor', '#183330', '#e9f0f6'],
  ['.preferences select', 'backgroundColor', '#0f151e', '#f4f7fa'],
  ['.preferences select', 'color', '#e5ecf4', '#225b83'],
]
const opsColors = [
  ['.ops-center', 'backgroundColor', '#101822', '#f4f7fa'],
  ['.ops-center', 'color', '#e5ebf4', '#225b83'],
  ['.op-nav', 'backgroundColor', '#141f2b', '#f4f7fa'],
]
const rgb = (hex) =>
  `rgb(${[1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16)).join(', ')})`

async function checkColors(page, mode, colors = shellColors) {
  const expected = colors.map(([selector, property, dark, light]) => ({
    selector,
    property,
    color: rgb(mode === 'dark' ? dark : light),
  }))
  // Verify resolved colors, including light-dark() declarations, after transitions settle.
  await page
    .waitForFunction(
      ({ mode, expected }) => {
        if (document.documentElement.dataset.uiTheme !== mode) return false
        return expected.every(({ selector, property, color }) => {
          const element = document.querySelector(selector)
          return element && getComputedStyle(element)[property] === color
        })
      },
      { mode, expected },
      { timeout: 5000 },
    )
    .catch(async () => {
      const actual = await page.evaluate(
        (expected) =>
          expected.map(({ selector, property, color }) => {
            const element = document.querySelector(selector)
            return {
              selector,
              property,
              color: element ? getComputedStyle(element)[property] : 'missing',
            }
          }),
        expected,
      )
      assert.deepEqual(actual, expected, `${mode} resolved interface colors`)
      throw new Error(`Theme attribute did not resolve to ${mode}`)
    })
}

async function checkRange(page, name, capture = false) {
  const slider = page.getByRole('slider', { name, exact: true })
  const { min, max, step, initial } = await slider.evaluate((element) => ({
    min: Number(element.min),
    max: Number(element.max),
    step: Number(element.step),
    initial: element.valueAsNumber,
  }))
  async function expectValue(value, fill, label) {
    await page.waitForFunction(
      ({ name, value, fill }) => {
        const element = document.querySelector(`input[type="range"][aria-label="${name}"]`)
        return (
          element?.valueAsNumber === value &&
          getComputedStyle(element).getPropertyValue('--range-fill').trim() === `${fill}%` &&
          element.closest('label')?.textContent.includes(String(value))
        )
      },
      { name, value, fill },
    )
    if (capture) {
      await slider.blur()
      await slider.locator('xpath=..').screenshot({ path: `test-results/opacity-${label}.png` })
    }
  }
  assert.equal(await slider.evaluate((element) => getComputedStyle(element).appearance), 'none')
  await slider.press('Home')
  await expectValue(min, 0, 'min')
  await slider.click()
  await expectValue((min + max) / 2, 50, 'mid')
  await slider.press('End')
  await expectValue(max, 100, 'max')
  if (initial !== max) {
    await slider.press('Home')
    for (let value = min; value < initial; value += step) await slider.press('ArrowRight')
    assert.equal(Number(await slider.inputValue()), initial)
  }
  await slider.blur()
}

let directory
await desktop(
  async function privacyAndTheme169(page, root) {
    directory = root
    await output(page, '中文回显')
    await checkColors(page, 'dark')
    await center(page)
    await checkColors(page, 'dark', opsColors)
    await back(page)
    await click(page, '终端设置')
    await checkColors(page, 'dark', settingsColors)
    mkdirSync('test-results', { recursive: true })
    await checkRange(page, '背景不透明度', true)
    await checkRange(page, '字符间距')
    await checkRange(page, '行高')
    await page.locator('.preferences .sheet').evaluate((element) => (element.scrollTop = 0))
    await page.screenshot({ path: 'test-results/theme-dark.png' })
    await page.getByLabel('界面主题').selectOption('light')
    await click(page, '鼠标操作')
    await page.getByLabel('剪贴板自动清理').selectOption('30')
    await click(page, '保存设置')
    await checkColors(page, 'light')
    assert.equal(
      await page
        .locator('.xterm-screen:visible')
        .evaluate((element) => getComputedStyle(element.closest('.pane')).backgroundColor),
      'rgb(12, 16, 22)',
      'terminal palette remains independent',
    )
    await click(page, '终端设置')
    await checkColors(page, 'light', settingsColors)
    await checkRange(page, '背景不透明度')
    await page.locator('.preferences .sheet').evaluate((element) => (element.scrollTop = 0))
    await page.screenshot({ path: 'test-results/theme-light.png' })
    assert.equal(
      await page
        .locator('.preferences')
        .evaluate((element) => getComputedStyle(element).colorScheme),
      'light',
    )
    await click(page, '关闭设置')
    await center(page)
    await checkColors(page, 'light', opsColors)
    await back(page)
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
    await checkColors(page, 'dark')
    await click(page, '终端设置')
    await checkColors(page, 'dark', settingsColors)
    // An explicit light selection must also render correctly while the system is dark.
    await page.getByLabel('界面主题').selectOption('light')
    await click(page, '保存设置')
    await checkColors(page, 'light')
    await click(page, '终端设置')
    await checkColors(page, 'light', settingsColors)
    await page.getByLabel('界面主题').selectOption('system')
    await click(page, '保存设置')
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: 'light' }],
    })
    await checkColors(page, 'light')
    await click(page, '终端设置')
    await checkColors(page, 'light', settingsColors)
    await page.getByLabel('界面主题').selectOption('dark')
    await click(page, '保存设置')
    await checkColors(page, 'dark')
  },
  { graceful: true },
)
await desktop(
  async function privacySettingsRestart169(page) {
    await checkColors(page, 'dark')
    const saved = JSON.parse(await ipc(page, 'terminal_preferences'))
    assert.equal(saved.uiTheme, 'dark')
    assert.equal(saved.clipboardExpiry, 30)
  },
  { directory, graceful: true },
)
console.log(
  'T169 actual shell, dialog and operations colors in dark, light and system themes; slider endpoints, midpoint, value indicators and keyboard; terminal mask, independent terminal palette, persisted settings and clipboard expiry OK',
)
