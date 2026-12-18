import { desktop, output } from './desktop.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
let directory
await desktop(async function appearance(p, root) {
  directory = root
  await output(p, '中文回显')
  const open = () => click(p, '终端设置')
  const theme = p.getByRole('button', { name: /暮色/ })
  const font = p.getByLabel('终端字体', { exact: false })
  await open()
  await theme.click()
  await click(p, '取消')
  assert.equal(await ipc(p, 'terminal_preferences'), null)
  await open()
  assert.equal(await theme.getAttribute('aria-pressed'), 'false')
  await theme.click()
  await font.selectOption('Consolas')
  await p.locator('.fields select').nth(1).selectOption('17')
  await p.locator('.fields select').nth(2).selectOption('10000')
  await p.locator('.fields select').nth(3).selectOption('block')
  await p.getByLabel('光标闪烁').uncheck()
  await p.getByLabel('行高', { exact: true }).press('ArrowRight')
  mkdirSync('test-results', { recursive: true })
  await p.screenshot({ path: 'test-results/preferences.png' })
  await click(p, '保存设置')
  await p.locator('.preferences').waitFor({ state: 'detached' })
  assert.equal(await p.locator('.size').innerText(), '17')
  await click(p, '新建回显标签')
  await p.waitForFunction(
    () =>
      document.querySelectorAll('.pane').length === 2 &&
      [...document.querySelectorAll('.pane')].every(
        (el) => getComputedStyle(el).backgroundColor === 'rgb(27, 25, 41)',
      ),
  )
  const data = JSON.parse(await ipc(p, 'terminal_preferences'))
  assert.deepEqual(
    [data.theme, data.shape, data.blink, data.scroll, data.height],
    ['dusk', 'block', false, 10000, 138],
  )
  console.log('T45 preview cancel, save, font, line height, scrollback, cursor and new tab OK')
})
await desktop(
  async function persisted(p) {
    await output(p, '中文回显')
    await click(p, '终端设置')
    assert.equal(await p.getByRole('button', { name: /暮色/ }).getAttribute('aria-pressed'), 'true')
    assert.equal(await p.locator('.fields select').nth(1).inputValue(), '17')
    await click(p, '恢复默认')
    await click(p, '保存设置')
    await p.locator('.preferences').waitFor({ state: 'detached' })
    assert.equal(JSON.parse(await ipc(p, 'terminal_preferences')).theme, 'tide')
    console.log('T45 restart and reset OK')
  },
  { directory },
)
