import assert from 'node:assert/strict'
import { desktop, output } from './desktop.mjs'
import { center, click } from './ops.mjs'

await desktop(async function fixedOperationsHeader(p) {
  await output(p, '中文回显')
  const cdp = await p.context().newCDPSession(p)
  try {
    for (const [width, height, dpi] of [
      [1220, 780, 1],
      [820, 530, 1.5],
    ]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: dpi,
        mobile: false,
      })
      await center(p, '配置与版本')
      const header = p.locator('.op-detail>header'),
        content = p.locator('.op-content'),
        close = p.getByRole('button', { name: '关闭运维中心', exact: true })
      for (const view of ['配置与版本', '综合监控', '批量运维']) {
        if (view !== '配置与版本') await click(p, view)
        await header.getByRole('heading', { name: view, exact: true }).waitFor()
        const before = await header.boundingBox(),
          beforeClose = await close.boundingBox()
        const moved = await content.evaluate((el) => {
          const max = el.scrollHeight - el.clientHeight
          el.scrollTop = max
          return { max, position: el.scrollTop }
        })
        if (view !== '综合监控' || height === 530)
          assert.ok(moved.max > 0 && moved.position > 0, `${view}: content must be scrollable`)
        const after = await header.boundingBox(),
          afterClose = await close.boundingBox()
        assert.ok(
          Math.abs(before.y - after.y) < 1 && Math.abs(beforeClose.y - afterClose.y) < 1,
          `${view}: header moved`,
        )
        assert.ok(afterClose.y >= 0 && afterClose.y + afterClose.height <= height + 1)
      }
      await close.click()
    }
    console.log(
      'T263 fixed title and close action, independent scroll on configuration, monitoring and batch pages at normal and narrow DPI OK',
    )
  } finally {
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {})
    await cdp.detach()
  }
})
