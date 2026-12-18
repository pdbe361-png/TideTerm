import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

await fixture(async (env) =>
  desktop(async function concurrency(page) {
    await output(page, '中文回显')
    await page.getByLabel('关闭 本地回显', { exact: true }).click()
    await login(page, env, 'password', true, false, true)
    const answer = async () => {
      await page.locator('form:visible input[type=password]').fill(env.password)
      await page.getByRole('button', { name: '登录', exact: true }).click()
      await output(page, 'TEST password READY')
    }
    const select = (n) => page.locator('.tab-label').nth(n).click()
    for (let i = 1; i < 20; i++) await page.locator('.profile button').first().dblclick()
    await tasks(page, 20)
    await page.waitForFunction(
      () => document.querySelectorAll('.pane form input[type=password]').length === 5,
    )
    await delay(400)
    assert.equal((await env.cmd('stats')).active, 6)
    console.log('T04 1 established, 5 in authentication, 14 queued')
    for (let i = 1; i < 20; i++) {
      await select(i)
      await answer()
      if ([4, 19].includes(i)) console.log('Online SSH', i + 1)
    }
    assert.equal((await env.cmd('stats')).active, 20)
    await env.cmd('dropOne')
    await page.locator('.xterm-screen:visible').click()
    await page.keyboard.insertText('another-tab')
    await output(page, 'another-tab')
    await select(0)
    await answer()
    assert.equal((await env.cmd('stats')).active, 20)
    console.log('T04 network retry restored the dropped SSH session')
    for (let i = 0; i < 20; i++) {
      await page.locator('.tab.active .tiny').click()
      await page.getByRole('button', { name: '确认关闭标签' }).click()
    }
    assert.equal(await page.locator('.tab').count(), 0)
    await tasks(page, 0)
    await delay(600)
    assert.equal((await env.cmd('stats')).active, 0)
    console.log('T04 no remaining SSH transports')
  }),
)
