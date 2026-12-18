import { fixture, login } from './fixture.mjs'
import { desktop, tasks, output } from './desktop.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
await fixture((gateway) =>
  fixture((dest) =>
    desktop(async function jump(page) {
      const close = async () => {
        await page.locator('.tab.active .tiny').click()
        await page.getByRole('button', { name: '确认关闭标签' }).click()
        await tasks(page, 1)
      }
      const auth = async (env, role) => {
        await page.locator('.endpoint').filter({ hasText: role }).waitFor()
        assert.ok((await page.locator('.endpoint').innerText()).includes(':' + env.port))
        await page.locator('form input[type=password]').fill(env.password)
        await page.getByText('登录', { exact: true }).click()
      }
      await login(page, gateway, 'password', true, false, true)
      await close()
      await gateway.cmd('allow ' + dest.port)
      await page.getByRole('button', { name: '新建 SSH 连接' }).click()
      await page.getByPlaceholder('默认使用主机地址').fill('target-via-jump')
      await page.getByPlaceholder('IP 或域名').fill('127.0.0.1')
      await page.locator('input[type=number]').fill(String(dest.port))
      await page.getByPlaceholder('登录用户').fill('target-user')
      await page.getByLabel('跳板机').selectOption({ index: 1 })
      await page.getByText('保存会话', { exact: true }).click()
      await page.getByRole('button', { name: '连接', exact: true }).click()
      await auth(gateway, '跳板机')
      await page.locator('.endpoint').filter({ hasText: '目标主机' }).waitFor()
      await page.getByText('信任并保存', { exact: true }).click()
      await auth(dest, '目标主机')
      await output(page, 'TEST password READY')
      assert.equal((await gateway.cmd('stats')).forwarded, 1)
      assert.equal((await dest.cmd('stats')).auth, 1)
      await page.locator('.xterm-screen:visible').click()
      await page.keyboard.insertText('jumpOK')
      await output(page, 'jumpOK')
      await close()
      for (let i = 0; i < 40 && (await dest.cmd('stats')).active; i++) await delay(100)
      assert.equal((await dest.cmd('stats')).active, 0)
      await gateway.cmd('allow 0')
      const saved = page.locator('.profile').getByText('target-via-jump')
      await saved.dblclick()
      await auth(gateway, '跳板机')
      await page
        .locator('.tools')
        .getByText(/跳板机不可用/)
        .waitFor()
      await close()
      await gateway.cmd('rotate')
      await saved.dblclick()
      await page
        .locator('.tools')
        .getByText(/主机指纹已变化/)
        .waitFor()
      assert.equal((await dest.cmd('stats')).auth, 1)
      await close()
      console.log(
        'T19 one hop, separate verification and login, echo, teardown, refusal and changed gateway blocked OK',
      )
    }),
  ),
)
