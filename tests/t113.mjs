import { desktop, output } from './desktop.mjs'
import { click, ipc } from './ops.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await desktop(async function diagnostics(p, root) {
  await output(p, '中文回显')
  await p.locator('.xterm-screen').click()
  await p.keyboard.insertText('private-113-marker')
  await output(p, 'private-113-marker')
  const r = await ipc(p, 'resources')
  assert.ok(r.memory > 0 && r.handles > 0 && r.tasks === 1 && r.peak > 0)
  await click(p, '稳定性诊断')
  const box = p.getByRole('dialog', { name: '稳定性诊断' })
  await box.locator('tbody tr').waitFor()
  await p.evaluate(() => {
    const end = performance.now() + 970
    while (performance.now() < end) {}
  })
  await box.locator('.events p').first().waitFor()
  await p.screenshot({ path: 'test-results/v9-health.png' })
  await click(p, '关闭诊断')
  await p.waitForTimeout(200)
  const log = readFileSync(join(root, 'diagnostics.log'), 'utf8')
  assert.match(log, /UiDelay \d+ms 1tabs/)
  assert.ok(!log.includes('private-113-marker'))
  console.log('T113 numeric resources, forced event loop delay and scrubbed log OK')
})
