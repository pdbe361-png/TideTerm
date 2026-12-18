import assert from 'node:assert/strict'
import { desktop, output, tasks } from './desktop.mjs'
import { click, center, ipc } from './ops.mjs'
await desktop(async function fourPanes(p) {
  await output(p, '中文回显')
  for (const n of [1, 2]) {
    if (n === 2) await click(p, '新建回显标签')
    await output(p, '中文回显')
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.insertText(
      Array.from({ length: 420 }, (_, i) => 'part' + i + ' ').join('') + 'FINISH' + n,
    )
    await output(p, 'FINISH' + n)
  }
  await click(p, '四宫格')
  await tasks(p, 4)
  await p.locator('.pane:visible').nth(3).waitFor()
  await click(p, '同步滚动')
  const panes = p.locator('.pane:visible')
  await panes.nth(1).locator('.xterm-screen').hover()
  await p.mouse.wheel(0, -800)
  await p.waitForFunction(() =>
    [...document.querySelectorAll('.pane .xterm-rows')]
      .slice(0, 2)
      .every((el) => el.innerText.includes('part') && !el.innerText.includes('FINISH')),
  )
  await click(p, '自定义分屏')
  await p.locator('.split-picker input').nth(3).uncheck()
  await click(p, '应用分屏')
  assert.equal(await panes.count(), 3)
  await click(p, '四宫格')
  await p.getByLabel('调整副分屏比例').press('ArrowDown')
  await p.getByLabel('调整分屏比例').press('ArrowLeft')
  await center(p, '工作区')
  await p.getByPlaceholder('工作区名称').fill('四窗')
  await click(p, '保存当前布局')
  await p.getByLabel('启动时恢复 四窗').check()
  await p.waitForFunction(
    async () => !!(await window.__TAURI_INTERNALS__.invoke('startup_workspace', { select: null })),
  )
  const item = (await ipc(p, 'ops_list'))[0]
  assert.equal(item.detail.secondary, 55)
  assert.equal(item.detail.ratio, 45)
  const invalid = { ...item, detail: { ...item.detail, split: [0, 1, 1, 2] } }
  await assert.rejects(ipc(p, 'ops_put', { item: invalid }))
  await p.reload()
  await p.locator('.dormant:visible').nth(3).waitFor()
  await tasks(p, 0)
  const widths = await panes.evaluateAll((items) =>
    items.map((el) => Math.round(el.getBoundingClientRect().width)),
  )
  assert.equal(new Set(widths).size, 2)
  assert.equal(
    await p.getByRole('button', { name: '同步滚动' }).getAttribute('aria-pressed'),
    'false',
  )
  console.log('T95 custom 3, quick 4, scroll, dual ratios, duplicate guard and offline restore OK')
})
