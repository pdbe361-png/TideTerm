import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'

async function colors(chart) {
  return chart.evaluate((element) => {
    const canvas = element.querySelector('canvas')
    const expected = [...element.querySelectorAll('.chart-values i')].map((item) =>
      getComputedStyle(item).backgroundColor.match(/\d+/g).slice(0, 3).map(Number),
    )
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    const pixels = expected.map((color) => {
      let count = 0
      for (let index = 0; index < data.length; index += 4) {
        if (
          data[index + 3] > 180 &&
          color.every((component, offset) => Math.abs(data[index + offset] - component) < 7)
        )
          count++
      }
      return count
    })
    return { expected, pixels }
  })
}
async function painted(chart) {
  for (let i = 0; i < 50; i++) {
    const result = await colors(chart)
    if (result.pixels.every((count) => count > 0)) return result
    await delay(100)
  }
  assert.fail('Each legend color must be painted on the resource chart')
}
await fixture((env) =>
  desktop(
    async function monitorChartTheme(p) {
      await login(p, env, 'password', true, false, true, 'Chart sample')
      await p.getByRole('button', { name: '打开综合监控' }).click()
      const panel = p.locator('.monitor-dashboard')
      await panel.getByText('采样与告警设置', { exact: true }).click()
      await panel.getByLabel('基础采样间隔').selectOption('5')
      await panel.getByRole('button', { name: '保存监控设置' }).click()
      await panel.getByText('监控设置已保存。').waitFor()
      await panel.getByText('采样与告警设置', { exact: true }).click()
      await panel.getByLabel('选择监控 Chart sample').check()
      await panel.getByRole('button', { name: '开始监控', exact: true }).click()
      await panel
        .locator('.cpu-value')
        .getByText('25.0%', { exact: true })
        .waitFor({ timeout: 18000 })
      const chart = panel.locator('.monitor-chart').first()
      await chart.scrollIntoViewIfNeeded()
      const dark = await painted(chart)
      assert.equal(new Set(dark.expected.map((color) => color.join(','))).size, 4)
      await panel.locator('.monitor-charts').scrollIntoViewIfNeeded()
      await p.screenshot({ path: 'test-results/phase110-charts.png' })
      await p.evaluate(() => (document.documentElement.dataset.uiTheme = 'light'))
      const light = await painted(chart)
      assert.equal(new Set(light.expected.map((color) => color.join(','))).size, 4)
      assert.notDeepEqual(light.expected, dark.expected)
      await p.screenshot({ path: 'test-results/phase110-charts-light.png' })
      await panel.getByRole('button', { name: '停止综合监控', exact: true }).click()
      await panel.locator('.monitor-phase').getByText('已停止', { exact: true }).waitFor()
      console.log('T193 actual canvas series colors match their legends in dark/light themes')
    },
    { graceful: true },
  ),
)
