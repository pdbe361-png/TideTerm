import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, eventually, ipc } from './ops.mjs'

let requests = 0
let closed = 0
const server = createServer(async (req, res) => {
  for await (const chunk of req) {
    /* consume only the isolated request */
  }
  requests++
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.write('data: {"choices":[{"delta":{"content":"streaming fixture"}}]}\n\n')
  res.once('close', () => closed++)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let directory
const dock = (p) => p.locator('[data-docked-panel=assistant]')
try {
  await fixture(async (env) => {
    await env.cmd('native')
    await desktop(
      async function aiWorkspace(p, root) {
        directory = root
        await login(p, env, 'password', true, false, true, 'Docked AI fixture')
        await click(p, 'AI 助手')
        await dock(p).waitFor()
        assert.equal(await dock(p).getAttribute('data-dock-zone'), 'right')
        await dock(p).getByLabel('启用 AI API').check()
        await dock(p)
          .getByLabel('API 基础地址')
          .fill('http://127.0.0.1:' + server.address().port + '/v1')
        await dock(p).getByLabel('模型名称').fill('workspace-fixture')
        await dock(p).getByRole('button', { name: '保存 AI 设置', exact: true }).click()
        await dock(p).getByText('AI 服务设置已保存', { exact: true }).waitFor()
        await dock(p).getByLabel('向 AI 提问').fill('isolated streaming example')
        await dock(p).getByRole('button', { name: '预览发送内容', exact: true }).click()
        assert.equal(requests, 0)
        await dock(p).getByRole('button', { name: '确认发送', exact: true }).click()
        await dock(p).getByText('streaming fixture', { exact: true }).waitFor()
        const old = (await env.cmd('stats')).typed
        await p.locator('.terminal-host:visible').click()
        await p.keyboard.type('pwd')
        await p.keyboard.press('Enter')
        await eventually(
          async () => (await env.cmd('stats')).typed > old,
          'live SSH input during AI streaming',
        )
        assert.ok(await dock(p).isVisible())
        assert.equal(requests, 1)
        await dock(p).getByRole('button', { name: '取消请求', exact: true }).click()
        await eventually(() => closed === 1, 'cancelled AI request')
        const selector = dock(p).getByLabel('AI 助手停靠位置')
        for (const side of ['left', 'bottom', 'right']) {
          await selector.selectOption(side)
          await p.waitForFunction(
            (side) =>
              document.querySelector('[data-docked-panel=assistant]')?.dataset.dockZone === side,
            side,
          )
        }
        const before = (await ipc(p, 'workspace_preferences')).assistant.width
        await dock(p).getByRole('separator').press('ArrowLeft')
        await eventually(
          async () => (await ipc(p, 'workspace_preferences')).assistant.width !== before,
          'saved assistant column width',
        )
        await selector.selectOption('dialog')
        await dock(p)
          .locator(':scope')
          .evaluate((el) => {
            if (!el.classList.contains('floating-dock')) throw Error('assistant is not floating')
          })
        await selector.selectOption('right')
        await p.locator('.terminal-host:visible').click({ button: 'right', modifiers: ['Shift'] })
        await click(p, '全选终端')
        await p.locator('.terminal-host:visible').click({ button: 'right', modifiers: ['Shift'] })
        await click(p, 'AI 分析选区')
        await dock(p).getByLabel('AI 上下文').waitFor()
        assert.match(await dock(p).getByLabel('AI 上下文').inputValue(), /TEST password READY/)
        assert.equal((await dock(p).getByLabel('关联终端').inputValue()) !== '', true)
        assert.equal(requests, 1, 'selected terminal data is never sent implicitly')
        await dock(p).getByRole('button', { name: '关闭 AI 助手', exact: true }).click()
        await dock(p).waitFor({ state: 'detached' })
        await p.keyboard.press('Control+Shift+I')
        await dock(p).waitFor()
        await dock(p).getByRole('button', { name: '关闭 AI 助手', exact: true }).click()
        await center(p, 'AI 辅助')
        await click(p, '打开常驻 AI')
        await dock(p).waitFor()
        assert.equal(await p.locator('.ops-center').count(), 0)
        await eventually(
          async () => (await ipc(p, 'workspace_preferences')).assistant.open,
          'saved assistant layout',
        )
      },
      { startupTimeout: 15000, graceful: true },
    )
  })
  await desktop(
    async function aiWorkspaceRemembered(p) {
      await output(p, '中文回显')
      await dock(p).waitFor()
      assert.equal(await dock(p).getAttribute('data-dock-zone'), 'right')
      assert.equal((await ipc(p, 'workspace_preferences')).assistant.open, true)
    },
    { directory, startupTimeout: 15000, graceful: true },
  )
  console.log(
    'T282 docked/floating AI, simultaneous SSH input, right-click context, shortcut, sizing and persisted layout passed',
  )
} finally {
  server.closeAllConnections()
  server.close()
}
