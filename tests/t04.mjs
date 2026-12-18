import assert from 'node:assert/strict'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { testPaste } from './paste.mjs'

await fixture(async (env) =>
  desktop(async function many(page) {
    await output(page, '中文回显')
    await page.getByRole('button', { name: '新建 SSH 连接' }).click()
    await page.getByPlaceholder('IP 或域名').fill('lab.test')
    await page.getByPlaceholder('未分组').fill('本机验证')
    await page.getByPlaceholder('登录用户').fill('dev')
    await page.getByText('保存会话', { exact: true }).click()
    await page.getByText('仅保存', { exact: true }).click()
    await page.locator('.profile').waitFor()
    await page.locator('.profile-filter input').fill('nothing')
    await page.getByText('没有匹配的会话').waitFor()
    await page.locator('.profile-filter input').fill('验证')
    await page.locator('.profile').waitFor()
    await tasks(page, 1)
    await login(page, env, 'password', true)
    for (const n of [5, 20]) {
      for (let i = await page.locator('.tab').count(); i < n; i++)
        await page.getByLabel('新建回显标签').click()
      await tasks(page, n)
      await output(page, '中文回显')
      console.log('T04 active tabs', n)
    }
    await testPaste(page)
    console.log('T05a cancel, confirm and retarget OK')
    for (let i = 0; i < 50; i++) {
      await page.locator('.tab-label').nth(1).click()
      await page.getByLabel('重新连接', { exact: true }).click()
      await page.locator('form input[type=password]').fill(env.password)
      await page.getByText('登录', { exact: true }).click()
      await output(page, 'TEST password READY')
      assert.ok(
        !(await page.locator('.terminal-host:visible .xterm-rows').innerText()).includes('OLD'),
      )
      await page.locator('.xterm-screen:visible').click()
      await page.keyboard.insertText('OLD')
      await output(page, 'OLD')
      if (i % 10 === 0) {
        await page.locator('.tab-label').first().click()
        await page.locator('.xterm-screen:visible').click()
        await page.keyboard.insertText('test' + i)
        await output(page, 'test' + i)
        console.log('T04 reconnect', i + 1)
      }
    }
    await page.locator('.tab-label').nth(1).click()
    await page.locator('.tab.active .tiny').click()
    await page.getByRole('button', { name: '确认关闭标签' }).click()
    while (await page.locator('.tab').count()) await page.locator('.tab.active .tiny').click()
    await tasks(page, 0)
    assert.equal(await page.locator('.xterm').count(), 0)
    console.log('T04 50 SSH reconnects OK, 0 workers')
  }),
)
