import { desktop, output, tasks } from './desktop.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
await desktop(async function layout(p) {
  await output(p, '中文回显')
  await p.keyboard.press('F11')
  await p.locator('.shell.fullscreen').waitFor()
  for (const sel of ['.sidebar', '.tabs', '.tools', 'footer'])
    assert.equal(await p.locator(sel).isVisible(), false)
  await p.keyboard.press('F11')
  await p.locator('.shell.fullscreen').waitFor({ state: 'detached' })
  assert.equal(await p.locator('.sidebar').isVisible(), true)
  await click(p, '展开或收起侧栏')
  await click(p, '全屏')
  await click(p, '退出全屏')
  await p.locator('.shell.fullscreen').waitFor({ state: 'detached' })
  assert.equal(await p.locator('.sidebar').isVisible(), false)
  console.log('T66 F11, mouse exit and sidebar state OK')
  await click(p, '垂直分屏')
  await tasks(p, 2)
  const halves = p.locator('.pane:visible')
  const grip = p.getByRole('separator', { name: '调整分屏比例' })
  await grip.hover()
  const left = await halves.first().boundingBox()
  await p.mouse.down()
  await p.mouse.move(left.x + left.width - 70, left.y + 110)
  await p.mouse.up()
  const before = await halves.first().boundingBox()
  await halves.first().locator('.xterm-screen').click()
  await click(p, '放大当前分屏')
  assert.equal(await halves.count(), 1)
  await p.keyboard.type('zoom-check')
  await output(p, 'zoom-check')
  await click(p, '还原分屏')
  assert.equal(await halves.count(), 2)
  assert.ok(Math.abs((await halves.first().boundingBox()).width - before.width) < 2)
  assert.ok(!(await halves.last().innerText()).includes('zoom-check'))
  await tasks(p, 2)
  console.log('T67 ratio and focus preserved, both connections intact OK')
})
let directory
await desktop(
  async function custom(p, root) {
    directory = root
    await output(p, '中文回显')
    const open = async () => {
      await click(p, '终端设置')
      await click(p, '终端增强')
    }
    const keyword = p.getByPlaceholder('多个关键字用逗号分隔')
    await open()
    await keyword.fill('test')
    await click(p, '取消')
    await open()
    assert.equal(await keyword.inputValue(), '')
    await keyword.fill('DATA.*，异常')
    await p.locator('input[type=color]').fill('#98cc11')
    await p.getByLabel('界面缩放').selectOption('110')
    await click(p, '保存设置')
    await p.locator('.preferences').waitFor({ state: 'detached' })
    await p.locator('.xterm-screen').click()
    await p.keyboard.insertText('dataABC DATA.* 异常结果')
    await output(p, 'dataABC DATA.* 异常结果')
    await click(p, '日志高亮')
    await p.waitForFunction(() => document.querySelectorAll('[data-match=custom]').length === 2)
    const saved = JSON.parse(await ipc(p, 'terminal_preferences'))
    assert.equal(saved.zoom, 110)
    assert.equal(saved.accent, '#98cc11')
    assert.equal(await p.locator('.shell').evaluate((el) => getComputedStyle(el).zoom), '1.1')
    assert.ok(
      await p
        .locator('.shell')
        .evaluate((el) => Math.abs(el.getBoundingClientRect().width - innerWidth) < 2),
    )
  },
  { graceful: false },
)
await desktop(
  async function customRestart(p) {
    await output(p, '中文回显')
    await click(p, '终端设置')
    await click(p, '终端增强')
    assert.equal(await p.getByLabel('界面缩放').inputValue(), '110')
    assert.equal(await p.getByPlaceholder('多个关键字用逗号分隔').inputValue(), 'DATA.*，异常')
    console.log('T68 cancel, literal unicode matches, color, zoom and restart OK')
  },
  { directory },
)
