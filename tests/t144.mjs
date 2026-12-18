import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import { interruptLine } from './remote-hints.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function dropdownBounds(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await click(p, '终端设置')
    await click(p, '自动补全')
    await p.getByLabel('最多候选').selectOption('10')
    await click(p, '保存设置')
    await p.locator('.xterm-screen:visible').click()
    const list = p.locator('.live-hints')
    const check = async () => {
      // A candidate may already be visible for "docker l" while the final
      // character is still in flight. Measure after the full input is confirmed.
      await p.waitForFunction(() =>
        [...document.querySelectorAll('.terminal-host')].some(
          (host) =>
            host.clientHeight &&
            host.querySelector('.xterm-rows')?.textContent.trimEnd().endsWith('docker lo'),
        ),
      )
      await list.waitFor()
      await p.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      return list.evaluate((el) => {
        const a = el.getBoundingClientRect(),
          b = el.closest('.pane').querySelector('.terminal-host').getBoundingClientRect()
        return {
          inside:
            a.top >= b.top - 1 &&
            a.left >= b.left - 1 &&
            a.bottom <= b.bottom + 1 &&
            a.right <= b.right + 1,
          w: a.width,
          compact: el.classList.contains('compact'),
          flip: el.style.transform,
          height: a.height,
          rows: el.querySelectorAll('button').length,
        }
      })
    }
    await p.keyboard.type('docker lo')
    const top = await check()
    assert.ok(top.inside && top.rows > 1 && !top.compact)
    await interruptLine(p)
    // Move the prompt to the lowest screen rows, then repeat with a larger font.
    for (let i = 0; i < 55; i++) {
      await p.keyboard.press('Enter')
      if (i % 10 === 0) await p.waitForTimeout(40)
    }
    await p.waitForTimeout(200)
    await p.keyboard.type('docker lo')
    const bottom = await check()
    assert.ok(bottom.inside && bottom.flip.includes('-100%'))
    const start = await list.boundingBox()
    const initial = await list.locator('[aria-selected="true"]').getAttribute('title')
    await p.keyboard.press('ArrowDown')
    await p.waitForFunction(
      (previous) =>
        document.querySelector('.live-hints [aria-selected="true"]')?.title !== previous,
      initial,
    )
    assert.deepEqual(await list.boundingBox(), start)
    const pick = (await list.locator('[aria-selected="true"] code').textContent()).trimEnd()
    await p.keyboard.press('Tab')
    await output(p, pick)
    await interruptLine(p)
    // The split divider reduces the space available to the dropdown.
    await click(p, '垂直分屏')
    const screen = p.locator('.pane:visible .xterm-screen')
    const n = await screen.count()
    let native
    for (let i = 0; i < n; i++) {
      const candidate = screen.nth(i)
      if (
        await candidate
          .locator('.xterm-rows')
          .textContent()
          .then((s) => s.includes('#'))
      ) {
        native = candidate
        break
      }
    }
    assert.ok(native)
    const nativeBox = await native.boundingBox()
    const boxes = await screen.evaluateAll((elements) =>
      elements.map((el) => el.getBoundingClientRect().left),
    )
    const direction = nativeBox.x <= Math.min(...boxes) + 2 ? 'ArrowLeft' : 'ArrowRight'
    for (let i = 0; i < 5; i++) await p.getByLabel('调整分屏比例').press(direction)
    await native.click()
    await p.keyboard.type('docker lo')
    const split = await check()
    assert.ok(split.inside && split.w < top.w && split.compact)
    await p.screenshot({ path: 'test-results/093-dropdown.png' })
    console.log('T144 list top, bottom and split', top, bottom, split)
  }),
)
