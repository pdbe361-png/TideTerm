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
        const panel = dock(p)
        const openSettings = panel.locator('[data-ai-settings-toggle]')
        const back = panel.getByRole('button', { name: '返回对话', exact: true })
        const ask = panel.getByLabel('向 AI 提问')
        const draft = 'fixture unsent question'
        await ask.fill(draft)
        assert.equal(await panel.locator('.ai-settings').count(), 0)
        assert.equal(await openSettings.getAttribute('aria-expanded'), 'false')
        await panel.screenshot({ path: 'test-results/ai-chat-first.png' })
        await openSettings.click()
        await back.waitFor()
        await panel.screenshot({ path: 'test-results/ai-settings-first.png' })
        assert.equal(await ask.isVisible(), false)
        await panel.getByLabel('模型名称').fill('draft-model')
        await back.click()
        await panel.getByRole('button', { name: '放弃并返回' }).click()
        await ask.waitFor()
        assert.equal(await ask.inputValue(), draft)
        assert.equal(await panel.locator('.ai-settings').count(), 0)
        await openSettings.click()
        assert.equal(await panel.getByLabel('模型名称').inputValue(), '')
        const inspectLayout = async (tag) => {
          const result = await panel.locator('.ai-chat').evaluate((chat) => {
            const scroll = chat.querySelector('.ai-settings-scroll')
            const save = chat.querySelector('.ai-settings-actions .primary')
            const bounds = chat.getBoundingClientRect()
            const visible = (el) => {
              const r = el.getBoundingClientRect()
              const x = r.left + r.width / 2
              const y = r.top + r.height / 2
              return (
                r.left >= bounds.left - 1 &&
                r.right <= bounds.right + 1 &&
                r.top >= bounds.top - 1 &&
                r.bottom <= bounds.bottom + 1 &&
                el.contains(document.elementFromPoint(x, y))
              )
            }
            const sizes = [
              chat,
              scroll,
              chat.querySelector('.ai-settings'),
              chat.querySelector('.ai-model-toolbar'),
            ].map((el) => [el.className, el.clientWidth, el.scrollWidth])
            const before = save.getBoundingClientRect().y
            scroll.scrollTop = scroll.scrollHeight / 3
            const fields = [...scroll.querySelectorAll('input:not([type=checkbox])')]
            const onScreen = fields.filter((el) => {
              const r = el.getBoundingClientRect()
              const s = scroll.getBoundingClientRect()
              return r.top >= s.top && r.bottom <= s.bottom
            })
            return {
              sizes,
              heading: visible(chat.querySelector('.ai-config-heading b')),
              footer: visible(save) && Math.abs(save.getBoundingClientRect().y - before) < 1,
              fields: onScreen.length > 0 && onScreen.every(visible),
              back: visible(chat.querySelector('.ai-back')),
            }
          })
          assert.ok(
            result.sizes.every(([, client, scroll]) => scroll <= client + 1),
            JSON.stringify(result),
          )
          assert.ok(
            result.heading && result.footer && result.fields && result.back,
            JSON.stringify(result),
          )
          await panel.screenshot({ path: 'test-results/ai-settings-' + tag + '.png' })
        }
        await inspectLayout('default')
        const resize = panel.getByRole('separator')
        await resize.press('Home')
        await p.waitForTimeout(200)
        await inspectLayout('narrow')
        await resize.press('End')
        await p.waitForTimeout(200)
        await inspectLayout('wide')
        // The shortest bottom dock scrolls as a whole when the footer cannot fit.
        const position = panel.getByLabel('AI 助手停靠位置')
        await position.selectOption('bottom')
        await eventually(
          async () => (await resize.getAttribute('aria-orientation')) === 'horizontal',
          'bottom dock',
        )
        await resize.press('Home')
        await p.waitForTimeout(200)
        const save = panel.getByRole('button', { name: '保存 AI 设置', exact: true })
        await save.scrollIntoViewIfNeeded()
        await save.click({ trial: true })
        await back.click({ trial: true })
        await resize.press('End')
        await p.waitForTimeout(200)
        await inspectLayout('bottom')
        await position.selectOption('right')
        await eventually(
          async () => (await resize.getAttribute('aria-orientation')) === 'vertical',
          'right dock',
        )
        await resize.press('Home')
        for (let i = 0; i < 13; i++) await resize.press('ArrowLeft')
        await p.waitForTimeout(200)
        assert.equal(requests, 0)
        await dock(p).getByLabel('启用 AI API').check()
        await dock(p)
          .getByLabel('API 基础地址')
          .fill('http://127.0.0.1:' + server.address().port + '/v1')
        await dock(p).getByLabel('模型名称').fill('workspace-fixture')
        await dock(p).getByRole('button', { name: '保存 AI 设置', exact: true }).click()
        await dock(p).getByText('AI 服务设置已保存', { exact: true }).waitFor()
        assert.equal(await ask.inputValue(), draft)
        assert.equal(await panel.locator('.ai-settings').count(), 0)
        await panel.screenshot({ path: 'test-results/ai-chat-default.png' })
        await dock(p).getByLabel('向 AI 提问').fill('isolated streaming example')
        assert.equal(requests, 0)
        // A second keypress in the very same task must not prepare another request.
        await panel.getByRole('button', { name: '发送', exact: true }).evaluate((button) => {
          button.click()
          button
            .closest('.ai-chat')
            .querySelector('[data-ai-question]')
            .dispatchEvent(
              new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
            )
        })
        assert.equal(await panel.locator('.ai-preview-card').count(), 0)
        await dock(p).getByText('streaming fixture', { exact: true }).waitFor()
        assert.equal(await panel.locator('[data-role=user]').count(), 1)
        assert.equal(await ask.inputValue(), '', 'the submitted draft is now in the transcript')
        await panel.screenshot({ path: 'test-results/chat-direct-stream.png' })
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
        assert.equal(
          await ask.inputValue(),
          'isolated streaming example',
          'cancel restores the draft',
        )
        assert.equal(await panel.locator('.ai-message').count(), 0)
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
