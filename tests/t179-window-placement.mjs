import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, output } from './desktop.mjs'
import { click, ipc } from './ops.mjs'

process.env.TIDETERM_TEST_PLACEMENT = '1'
const info = (p) => ipc(p, 'window_display_info')
const same = (a, b) => !!a && !!b && a.name === b.name && a.x === b.x && a.y === b.y
const saved = (root) => {
  try {
    return JSON.parse(readFileSync(join(root, 'window-placement.json'), 'utf8'))
  } catch {
    return undefined
  }
}
async function until(check) {
  for (let i = 0; i < 40; i++) {
    if (await check()) return
    await delay(100)
  }
  assert.fail('Window placement did not settle')
}
const settings = async (p) => {
  await click(p, '终端设置')
  await click(p, '桌面功能')
}

let directory, secondary, primary, previous
await desktop(async function realMonitorPlacement(p, root) {
  directory = root
  await output(p, '中文回显')
  const physical = await info(p)
  assert.ok(physical.displays.length >= 1)
  primary = physical.primary
  console.log(
    'T179 physical monitors:',
    JSON.stringify(
      physical.displays.map(({ x, y, width, height, scale }) => ({ x, y, width, height, scale })),
    ),
  )
  for (let index = 0; index < physical.displays.length; index++) {
    const expected = physical.displays[index]
    await ipc(p, 'window_placement_fixture', { index })
    await until(async () => same((await info(p)).current, expected))
    await until(() => same(saved(root)?.display, expected))
    const geometry = saved(root)
    assert.ok(geometry.x >= expected.x - 16 && geometry.y >= expected.y - 16)
  }
  console.log('T280 available physical displays:', physical.displays.length)
  secondary = physical.displays.find((d) => !same(d, primary)) ?? primary
  await ipc(p, 'window_move_display', { display: secondary })
  await until(async () => same((await info(p)).current, secondary))
  await assert.rejects(
    ipc(p, 'window_move_display', { display: { ...secondary, x: secondary.x + 123456 } }),
    /stale/,
  )
  const index = physical.displays.findIndex((d) => same(d, secondary))
  await ipc(p, 'window_placement_fixture', { index })
  await until(() => same(saved(root)?.display, secondary))
  previous = saved(root)
  assert.ok(previous.innerWidth > 0 && previous.innerHeight > 0)
})

await desktop(
  async function restoreAndDisable(p, root) {
    await output(p, '中文回显')
    await until(async () => same((await info(p)).current, secondary))
    await settings(p)
    await p.getByText('窗口位置与显示器', { exact: true }).waitFor()
    await p.getByRole('button', { name: '移到主显示器' }).waitFor()
    assert.equal(await p.getByLabel('记住窗口位置和大小').isChecked(), true)
    await click(p, '移到主显示器')
    await until(async () => same((await info(p)).current, primary))
    await until(() => same(saved(root)?.display, primary))
    await p.getByLabel('记住窗口位置和大小').uncheck()
    await click(p, '保存设置')
    assert.equal(JSON.parse(await ipc(p, 'terminal_preferences')).rememberWindowPlacement, false)
    const before = saved(root)
    const physical = await info(p)
    const index = physical.displays.findIndex((d) => same(d, secondary))
    await ipc(p, 'window_placement_fixture', { index })
    await until(async () => same((await info(p)).current, secondary))
    await delay(1000)
    assert.deepEqual(saved(root), before)
    await settings(p)
    await p.getByLabel('记住窗口位置和大小').check()
    await click(p, '保存设置')
    await until(() => same(saved(root)?.display, secondary))
    await ipc(p, 'window_placement_fixture', { index, maximized: true })
    await until(async () => (await info(p)).maximized)
    await until(() => saved(root)?.maximized === true)
    console.log(
      'T179 physical cross-screen location, restart restore, move to primary, disable and re-enable persistence OK',
    )
  },
  { directory },
)

await desktop(
  async function restoreMaximized(p) {
    await output(p, '中文回显')
    await until(async () => {
      const display = await info(p)
      return display.maximized && same(display.current, secondary)
    })
    const display = await info(p)
    const index = display.displays.findIndex((d) => same(d, secondary))
    await ipc(p, 'window_placement_fixture', { index })
    await until(async () => !(await info(p)).maximized)
    console.log('T179 maximized state restored on the physical display')
  },
  { directory },
)
