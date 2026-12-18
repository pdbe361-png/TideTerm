import assert from 'node:assert/strict'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const ids = (p) =>
  p.locator('.strip [data-tab-id]').evaluateAll((tabs) => tabs.map((t) => t.dataset.tabId))
const tab = (p, id) => p.locator(`[data-tab-id="${id}"]`)
const label = (p, id) => tab(p, id).locator('.tab-label')
const active = (p) => p.locator('.tab.active').getAttribute('data-tab-id')
const center = async (locator) => {
  const box = await locator.boundingBox()
  assert.ok(box)
  return [box.x + box.width / 2, box.y + box.height / 2]
}
async function beginDrag(p, source, target) {
  await p.mouse.move(...(await center(label(p, source))))
  await p.mouse.down()
  await p.mouse.move(...(await center(label(p, target))), { steps: 10 })
}
const waitOrder = (p, expected) =>
  p.waitForFunction(
    (order) =>
      JSON.stringify(
        [...document.querySelectorAll('.strip [data-tab-id]')].map((el) => el.dataset.tabId),
      ) === JSON.stringify(order),
    expected,
  )

await fixture((env) =>
  desktop(
    async function reorderTabs(p) {
      await output(p, '中文回显')
      const echo = await active(p)
      await login(p, env, 'password', true, false, false, '同名标签')
      const first = await active(p)
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.insertText('first-terminal-only')
      await output(p, 'first-terminal-only')
      await login(p, env, 'password', false, false, false, '同名标签')
      const second = await active(p)
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.insertText('second-terminal-only')
      await output(p, 'second-terminal-only')
      assert.deepEqual(await ids(p), [echo, first, second])
      await beginDrag(p, second, first)
      await p.locator(`[data-tab-id="${first}"].tab-drop-before`).waitFor()
      await p.screenshot({ path: 'test-results/094r2-tab-drag.png' })
      await p.mouse.up()
      await waitOrder(p, [echo, second, first])
      assert.equal(await active(p), second)
      await tasks(p, 3)
      await output(p, 'second-terminal-only')
      await label(p, first).click()
      assert.equal(await active(p), first)
      await output(p, 'first-terminal-only')
      assert.doesNotMatch(
        await p.locator('.xterm-rows:visible').innerText(),
        /second-terminal-only/,
      )

      await beginDrag(p, first, second)
      await p.locator(`[data-tab-id="${second}"].tab-drop-before`).waitFor()
      const terminal = await p.locator('.terminal-area').boundingBox()
      await p.mouse.move(terminal.x + 80, terminal.y + 80, { steps: 6 })
      await p.locator('.tab-drop-before, .tab-drop-after').waitFor({ state: 'hidden' })
      await p.mouse.up()
      assert.deepEqual(await ids(p), [echo, second, first])
      assert.equal(await active(p), first)

      await label(p, echo).click({ button: 'right' })
      await p
        .getByRole('menu', { name: '标签右键菜单' })
        .getByRole('menuitem', { name: '标签管理', exact: true })
        .click()
      await p.getByLabel('固定到左侧').check()
      await click(p, '应用更改')
      await beginDrag(p, second, echo)
      assert.equal(await p.locator('.tab-drop-before, .tab-drop-after').count(), 0)
      await p.mouse.up()
      assert.deepEqual(await ids(p), [echo, second, first])

      await label(p, second).click({ button: 'right' })
      await p
        .getByRole('menu', { name: '标签右键菜单' })
        .getByRole('menuitem', { name: '标签管理', exact: true })
        .click()
      assert.equal(await p.getByRole('button', { name: '左移一位' }).isDisabled(), true)
      await click(p, '右移一位')
      await waitOrder(p, [echo, first, second])
      await click(p, '左移一位')
      await waitOrder(p, [echo, second, first])
      await click(p, '关闭标签管理')
      await label(p, second).press('Alt+Shift+ArrowRight')
      await waitOrder(p, [echo, first, second])
      assert.equal(await active(p), first)
      await beginDrag(p, first, second)
      await p.locator(`[data-tab-id="${second}"].tab-drop-after`).waitFor()
      await p.mouse.up()
      await waitOrder(p, [echo, second, first])
      console.log(
        'T154 R2 mouse pointer reorder both directions, same-name session identities, cancellation, pinned boundary, menu and keyboard OK',
      )

      await click(p, '终端设置')
      await click(p, '终端增强')
      await p.getByLabel('界面缩放').selectOption('125')
      await click(p, '保存设置')
      for (let i = 0; i < 10; i++) await click(p, '新建回显标签')
      await tasks(p, 13)
      const last = await active(p)
      const strip = p.locator('.strip')
      await p.waitForFunction(() => document.querySelector('.strip').scrollLeft > 200)
      const beforeScroll = await strip.evaluate((el) => el.scrollLeft)
      const area = await strip.boundingBox()
      const [x, y] = await center(label(p, last))
      await p.mouse.move(x, y)
      await p.mouse.down()
      await p.mouse.move(area.x + 8, y, { steps: 10 })
      await p.waitForFunction(
        (previous) => document.querySelector('.strip').scrollLeft < previous - 130,
        beforeScroll,
      )
      await p.mouse.move(area.x + 80, y, { steps: 4 })
      const marker = p.locator('.tab-drop-before, .tab-drop-after')
      await marker.waitFor()
      const target = await marker.getAttribute('data-tab-id')
      assert.ok(target && target !== last && target !== echo)
      const expected = await ids(p)
      const insert = expected.indexOf(target)
      expected.splice(insert, 0, ...expected.splice(expected.indexOf(last), 1))
      await p.mouse.up()
      await waitOrder(p, expected)
      assert.equal(await active(p), last)
      assert.equal(await ids(p).then((rows) => rows[0]), echo)
      await tasks(p, 13)
      assert.equal((await env.cmd('stats')).auth, 2)
      await label(p, first).click()
      await output(p, 'first-terminal-only')
      await label(p, second).click()
      await output(p, 'second-terminal-only')
      assert.deepEqual(await ipc(p, 'profiles'), [])
      console.log(
        'T154 R2 125% zoom, edge scrolling, crowded strip, active connection and unsaved inputs preserved OK',
      )
    },
    { graceful: true },
  ),
)
