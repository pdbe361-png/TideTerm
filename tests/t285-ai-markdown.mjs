import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, eventually } from './ops.mjs'

const requests = []
const server = createServer(async (req, res) => {
  const data = []
  for await (const chunk of req) data.push(chunk)
  requests.push({ method: req.method, path: req.url, data: Buffer.concat(data).toString() })
  if (req.method !== 'POST') {
    res.writeHead(404).end()
    return
  }
  const origin = 'http://127.0.0.1:' + server.address().port
  const reply = [
    '# Diagnostic report',
    '',
    '- **Status** is ready',
    '',
    '| Check | Result |',
    '| --- | --- |',
    '| Disk | OK |',
    '',
    '```bash',
    'pwd',
    '```',
    '',
    '```bash',
    'printf first',
    'printf second',
    '```',
    '',
    '```json',
    '{"ok":true}',
    '```',
    '',
    '<script>window.fixtureExecuted = true</script>',
    '<img src="' + origin + '/leak" onerror="window.fixtureExecuted=true">',
    '[external link](' + origin + '/link)',
    '![external image](' + origin + '/image)',
  ].join('\n')
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.end(
    'data: ' +
      JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: 'stop' }] }) +
      '\n\ndata: [DONE]\n\n',
  )
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  await fixture(async (env) => {
    await env.cmd('native')
    await desktop(
      async function aiMarkdown151(p) {
        await login(p, env, 'password', true, false, true, 'Markdown AI fixture')
        await click(p, 'AI 助手')
        const ai = p.locator('[data-docked-panel=assistant]')
        await ai.locator('[data-ai-settings-toggle]').click()
        await ai.getByLabel('启用 AI API').check()
        await ai
          .getByLabel('API 基础地址')
          .fill('http://127.0.0.1:' + server.address().port + '/v1')
        await ai.getByLabel('模型名称').fill('markdown-fixture')
        await ai.getByRole('button', { name: '保存 AI 设置', exact: true }).click()
        await ai.getByText('AI 服务设置已保存', { exact: true }).waitFor()
        await ai.getByRole('button', { name: '排查错误', exact: true }).click()
        assert.match(await ai.getByLabel('向 AI 提问').inputValue(), /排查建议/)
        assert.match(await ai.getByLabel('AI 上下文').inputValue(), /TEST password READY/)
        assert.equal(requests.length, 0)
        const input = ai.getByLabel('向 AI 提问')
        const initial = await input.inputValue()
        await input.press('Shift+Enter')
        assert.equal(await input.inputValue(), initial + '\n')
        await input.evaluate((el) => {
          for (const init of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }]) {
            el.dispatchEvent(
              new KeyboardEvent('keydown', {
                key: 'Enter',
                bubbles: true,
                cancelable: true,
                ...init,
              }),
            )
          }
        })
        assert.equal(requests.length, 0)
        await input.fill('   ')
        await input.press('Enter')
        assert.equal(requests.length, 0)
        await input.fill(initial + '\n')
        await input.press('Control+Enter')
        assert.equal(await ai.locator('.ai-preview-card').count(), 0)
        await ai.getByText('AI 响应完成', { exact: true }).waitFor()
        assert.match(JSON.parse(requests[0].data).messages.at(-1).content, /TEST password READY/)
        assert.equal(await ai.locator('.ai-context').count(), 0)
        assert.equal(await ai.locator('.ai-excerpt').count(), 1)
        assert.equal(await ai.locator('.ai-excerpt').evaluate((el) => el.open), false)
        await ai.screenshot({ path: 'test-results/chat-terminal-reply.png' })
        const markdown = ai.locator('.ai-markdown')
        await markdown.getByRole('heading', { name: 'Diagnostic report' }).waitFor()
        assert.equal(await markdown.locator('table').count(), 1)
        assert.equal(await markdown.locator('li').count(), 1)
        assert.equal(await markdown.locator('.ai-code-block').count(), 3)
        assert.ok(await markdown.locator('.hljs-attr').count())
        assert.equal(await markdown.locator('img,a,script').count(), 0)
        assert.equal(await p.evaluate(() => Boolean(window.fixtureExecuted)), false)
        assert.equal(requests.length, 1, 'rendering did not fetch model-supplied URLs')
        const dockBounds = await ai.boundingBox()
        const transcriptBounds = await ai.locator('.ai-conversation').boundingBox()
        const inputBounds = await ai.getByLabel('向 AI 提问').boundingBox()
        assert.ok(transcriptBounds.height >= 180, 'readable independent AI transcript height')
        assert.ok(
          inputBounds.y + inputBounds.height <= dockBounds.y + dockBounds.height + 1,
          'AI input stays inside the dock without scrolling the transcript',
        )
        assert.ok(await ai.getByLabel('AI 服务配置').isVisible())
        await p.screenshot({ path: 'test-results/phase151-markdown-workspace.png' })
        // Copy test captures the WebView call without touching the user's clipboard.
        await p.evaluate(() =>
          Object.defineProperty(navigator.clipboard, 'writeText', {
            configurable: true,
            value: async (value) => {
              window.fixtureCopied = value
            },
          }),
        )
        await markdown
          .locator('.ai-code-block')
          .nth(1)
          .getByRole('button', { name: '复制代码' })
          .click()
        assert.match(await p.evaluate(() => window.fixtureCopied), /printf first\nprintf second/)
        const fill = markdown.getByRole('button', { name: '填入命令栏', exact: true })
        assert.equal(await fill.count(), 1)
        assert.equal(await fill.isEnabled(), true)
        const typed = (await env.cmd('stats')).typed
        await fill.click()
        await p.locator('.composer textarea').waitFor()
        assert.equal(await p.locator('.composer textarea').inputValue(), 'pwd')
        assert.equal((await env.cmd('stats')).typed, typed)
        assert.ok(await ai.isVisible())
        await click(p, '关闭命令栏')
        await p.locator('.tab').filter({ hasText: '本地回显' }).click()
        await eventually(() => fill.isDisabled(), 'stale target fill disabled')
        await ai.getByRole('button', { name: '生成命令', exact: true }).click()
        assert.match(await ai.getByLabel('向 AI 提问').inputValue(), /需求/)
        assert.equal(requests.length, 1)
      },
      { startupTimeout: 15000, graceful: true },
    )
  })
  console.log(
    'T285 Markdown headings, lists, tables, highlighted code, inert HTML/URLs, quick prompts, Ctrl+Enter send, Shift+Enter newline, IME, copy and bound command fill passed',
  )
} finally {
  server.closeAllConnections()
  server.close()
}
