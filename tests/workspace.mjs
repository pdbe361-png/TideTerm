import { desktop, tasks, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import assert from 'node:assert/strict'

await fixture((a) =>
  fixture((b) =>
    desktop(async function workspace(page) {
      const click = (name) => page.getByRole('button', { name, exact: true }).click()
      await output(page, '中文回显')
      await click('关闭 本地回显')
      await login(page, a, 'password', true, false, true, '测试节点 A')
      await click('日志高亮')
      await login(page, b, 'password', true, false, true, '测试节点 B')
      await click('日志高亮')
      await click('垂直分屏')
      await click('系统监控')
      await click('命令栏')
      const line = page.getByLabel('命令输入')
      const broadcast = async (text) => {
        await click('同步输入')
        await page.locator('.cmd-targets input:enabled').check()
        await line.fill(text)
        await click('预览同步')
        await page.getByText('确认发送到 2 个终端').waitFor()
      }
      await broadcast('echo "OK  连接正常"')
      await click('确认发送')
      await page.waitForFunction(
        () => document.querySelectorAll('.pane [data-match=good]').length === 2,
      )
      await line.fill('echo "WARNING  本机测试"')
      await click('发送')
      await page.waitForFunction(
        () => document.querySelectorAll('.pane [data-match=warn]').length === 1,
      )
      await page.locator('.metrics').getByText(/25%/).first().waitFor()
      await line.fill('ls')
      await page.locator('.suggestions').waitFor()
      await page.screenshot({ path: 'test-results/workspace-demo.png' })
      await broadcast('must-not-send-on-disconnect')
      await a.cmd('drop')
      await page.getByText('确认发送到 2 个终端').waitFor({ state: 'detached' })
      await page.locator('.pane form input[type=password]').waitFor()
      assert.equal(
        (await page.locator('.xterm-rows').allTextContents()).some((s) =>
          s.includes('must-not-send'),
        ),
        false,
      )
      assert.ok((await page.locator('.tools').innerText()).includes('已连接'))
      await click('发送')
      await output(page, 'must-not-send-on-disconnect')
      await tasks(page, 2)
      console.log(
        'Workspace: two SSH sessions, split, highlight, metrics, completion, broadcast, stale preview invalidated on reconnect OK',
      )
    }),
  ),
)
