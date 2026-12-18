import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
await fixture(async (env) =>
  desktop(async function monitor(page) {
    await login(page, env, 'password', true)
    const count = async () => (await env.cmd('stats')).samples
    assert.equal(await count(), 0)
    await page.getByLabel('系统监控').click()
    await page.locator('.metrics').getByText(/25%/).first().waitFor()
    assert.deepEqual(
      await page.locator('.metrics progress').evaluateAll((els) => els.map((p) => p.value)),
      [25, 75, 40],
    )
    assert.match(await page.locator('.metrics').innerText(), /↓ [0-9.]+ KiB\/s\s+↑ [0-9.]+ KiB\/s/)
    await page.locator('.xterm-screen:visible').click()
    await page.keyboard.insertText('shellOK')
    await output(page, 'shellOK')
    await page.getByLabel('停止监控').click()
    const before = await count()
    await delay(3300)
    assert.equal(await count(), before)
    await env.cmd('noMonitor')
    await page.getByLabel('系统监控').click()
    await page.getByText(/无法采样/).waitFor()
    await page.getByLabel('停止监控').click()
    await page.locator('.xterm-screen:visible').click()
    await page.keyboard.insertText('monUnavailable')
    await output(page, 'monUnavailable')
    console.log(
      'T18 disabled by default, CPU 25%, memory 75%, disk 40%, network rate, shell and stop OK',
    )
  }),
)
