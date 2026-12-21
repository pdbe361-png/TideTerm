import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'

const badge = (p, version) => p.getByRole('button', { name: '可用新版本 ' + version, exact: true })
async function setting(p, enabled) {
  await click(p, '终端设置')
  await click(p, '桌面功能')
  await p.getByLabel('启动时检查发布版本').setChecked(enabled)
  await click(p, '保存设置')
}
await desktop(async function updateRetry(p, root) {
  const file = join(root, 'release-fixture.json')
  await output(p, '中文回显')
  await p.waitForTimeout(400)
  assert.equal(await p.locator('.brand-update').count(), 0)
  writeFileSync(file, '{"tag_name":"v99.1.2"}')
  await badge(p, '99.1.2').waitFor({ timeout: 12000 })

  await setting(p, false)
  await badge(p, '99.1.2').waitFor({ state: 'hidden' })
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    window.dispatchEvent(new Event('offline'))
  })
  writeFileSync(file, '{"tag_name":"v99.1.3"}')
  await setting(p, true)
  await p.waitForTimeout(500)
  assert.equal(await p.locator('.brand-update').count(), 0)
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    window.dispatchEvent(new Event('online'))
  })
  await badge(p, '99.1.3').waitFor()
  await setting(p, false)
  await badge(p, '99.1.3').waitFor({ state: 'hidden' })
  console.log(
    'T253 failed startup lookup recovered, offline opt-in paused, network return refreshed and opt-out cleared badge',
  )
})
