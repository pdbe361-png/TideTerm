import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'
await desktop(async function mouse(p) {
  await output(p, '中文回显')
  await p.evaluate(() => {
    window.copies = []
    window.inputText = 'one-line'
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (s) => window.copies.push(s),
        readText: async () =>
          window.hold
            ? new Promise((resolve) => {
                window.pendingRead = resolve
              })
            : window.inputText,
      },
    })
  })
  const screen = p.locator('.terminal-host:visible .xterm-screen')
  const right = async (shift = false) =>
    screen.click({ button: 'right', position: { x: 20, y: 20 }, modifiers: shift ? ['Shift'] : [] })
  const press = (name) => click(p, name)
  const menu = p.getByRole('dialog', { name: '终端右键菜单' })
  await right()
  await menu.waitFor()
  await press('粘贴')
  await output(p, 'one-line')
  await press('终端设置')
  await press('鼠标操作')
  await p.getByLabel('选中文字后自动复制').check()
  await p.getByLabel('直接粘贴').check()
  await press('保存设置')
  await p.locator('.preferences').waitFor({ state: 'detached' })
  const box = await screen.boundingBox()
  await p.mouse.move(box.x + 2, box.y + 8)
  await p.mouse.down()
  await p.mouse.move(box.x + 96, box.y + 8, { steps: 6 })
  await p.mouse.up()
  await p.waitForFunction(() => window.copies.length === 1)
  assert.match(await p.evaluate(() => window.copies[0]), /TideTerm/)
  await right(true)
  await menu.waitFor()
  await p.keyboard.press('Escape')
  await p.evaluate(() => (window.inputText = 'lineA\nlineB'))
  await right()
  await p.getByText('确认多行粘贴').waitFor()
  await press('取消')
  assert.ok(!(await p.locator('.xterm-rows').innerText()).includes('lineA'))
  await right()
  await press('确认粘贴')
  await output(p, 'lineB')
  await p.evaluate(() => (window.hold = true))
  await right()
  await p.waitForFunction(() => !!window.pendingRead)
  await press('新建回显标签')
  await p.evaluate(() => window.pendingRead('stale-paste'))
  await p.keyboard.press('Control+Shift+Tab')
  await screen.click()
  await p.keyboard.insertText('mouse-ok')
  await output(p, 'mouse-ok')
  assert.ok(!(await p.locator('.xterm-rows').allTextContents()).join('').includes('stale-paste'))
  console.log(
    'T46 menu, drag auto-copy, direct paste, Shift menu, multiline cancel/confirm, stale clipboard discarded OK',
  )
})
