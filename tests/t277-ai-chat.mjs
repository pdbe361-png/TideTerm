import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, eventually, ipc } from './ops.mjs'

const requests = []
const apiKey = 'fixture-only-provider-value'
let slow = false
let fail = false
let closed = 0
const server = createServer(async (req, res) => {
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    requests.push({ url: req.url, headers: req.headers, body })
    if (fail) {
      res.writeHead(401)
      res.end('fixture')
      return
    }
    if (!body.stream) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { content: 'nonstream fixture response' } }] }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const send = (value) =>
      res.write(
        'data: ' + JSON.stringify({ choices: [{ delta: { content: value } }] }) + '\r\n\r\n',
      )
    const first = Buffer.from(
      'data: ' +
        JSON.stringify({ choices: [{ delta: { content: '检查磁盘空间。' } }] }) +
        '\r\n\r\n',
    )
    const split = first.indexOf(Buffer.from('检')) + 1
    res.write(first.subarray(0, split))
    await delay(45)
    res.write(first.subarray(split))
    if (slow) {
      res.once('close', () => closed++)
      return
    }
    send('\n```bash\npwd\n```')
    res.write(
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: {"choices":[]}\n\ndata: [DONE]\n\n',
    )
    res.end()
  } catch {
    res.destroy()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  await fixture(async (env) => {
    await env.cmd('native')
    await desktop(
      async function ai150(p, root) {
        await login(p, env, 'password', true, false, true, 'AI fixture')
        await center(p, 'AI 辅助')
        await click(p, 'AI 对话')
        await p.locator('[data-ai-settings-toggle]').click()
        await p.getByLabel('启用 AI API').check()
        await p.getByLabel('API 基础地址').fill('http://127.0.0.1:' + server.address().port + '/v1')
        await p.getByLabel('模型名称').fill('fixture-model')
        await p.getByLabel('API 密钥').fill(apiKey)
        await click(p, '保存 AI 设置')
        await p.getByText('AI 服务设置已保存', { exact: true }).waitFor()
        const settings = await ipc(p, 'ai_settings')
        assert.equal(settings.hasKey, true)
        assert.ok(!JSON.stringify(settings).includes(apiKey))
        const question = p.getByLabel('向 AI 提问')
        await p.getByLabel('关联终端').selectOption({ label: 'AI fixture' })
        await question.fill('磁盘写入失败\npassword=fixture-secret\n' + apiKey)
        await click(p, '预览发送内容')
        const preview = p.getByRole('region', { name: 'AI 请求预览' })
        await preview.waitFor()
        const value = await preview.innerText()
        assert.ok(value.includes('redacted'))
        assert.ok(!value.includes('fixture-secret'))
        assert.ok(!value.includes(apiKey))
        assert.equal(requests.length, 0)
        await click(p, '确认发送')
        await p.getByText('AI 响应完成', { exact: true }).waitFor()
        assert.equal(requests.length, 1)
        assert.equal(requests[0].url, '/v1/chat/completions')
        assert.equal(requests[0].headers.authorization, 'Bearer ' + apiKey)
        assert.ok(!JSON.stringify(requests[0].body).includes(apiKey))
        assert.ok(!JSON.stringify(requests[0].body).includes('fixture-secret'))
        assert.equal(requests[0].body.model, 'fixture-model')
        await p.getByText(/检查磁盘空间/).waitFor()
        const sentBefore = (await env.cmd('stats')).typed
        await click(p, '填入命令栏')
        await p.locator('.composer textarea').waitFor()
        assert.equal(await p.locator('.composer textarea').inputValue(), 'pwd')
        assert.equal(
          (await env.cmd('stats')).typed,
          sentBefore,
          'AI did not execute shell commands',
        )
        await click(p, '关闭命令栏')
        await center(p, 'AI 辅助')
        await click(p, 'AI 对话')
        slow = true
        await p.getByLabel('向 AI 提问').fill('cancel fixture')
        await click(p, '预览发送内容')
        await click(p, '确认发送')
        await p.getByText(/检查磁盘空间/).waitFor()
        await click(p, '取消请求')
        await eventually(() => closed === 1, 'HTTP response closed after cancel')
        slow = false
        fail = true
        await p.getByLabel('向 AI 提问').fill('auth fixture')
        const retry = p.getByLabel('向 AI 提问')
        await retry.press('Enter')
        await p.getByRole('alert').filter({ hasText: '鉴权失败' }).waitFor()
        assert.equal(await retry.inputValue(), 'auth fixture')
        assert.equal(await p.locator('.ai-preview-card').count(), 0)
        fail = false
        const settingsPanel = p.locator('[data-ai-settings-toggle]')
        await settingsPanel.click()
        await p.getByLabel('流式输出').uncheck()
        await click(p, '保存 AI 设置')
        await p.getByText('AI 服务设置已保存', { exact: true }).waitFor()
        await settingsPanel.click()
        await click(p, '测试连接')
        await p.getByRole('region', { name: 'AI 请求预览' }).waitFor()
        await click(p, '确认发送')
        await p.getByText('nonstream fixture response', { exact: true }).waitFor()
        assert.equal(requests.at(-1).body.stream, false)
        assert.match(requests.at(-1).body.messages.at(-1).content, /connectivity confirmation/)
        const db = new DatabaseSync(join(root, 'tideterm.db'), { readOnly: true })
        const record = db.prepare('SELECT body FROM ai_provider').get()
        assert.ok(!record.body.includes(apiKey))
        db.close()
        console.log(
          'T277 AI settings, exact opt-in preview, redaction, streaming/chunked UTF-8, command fill without execution, cancellation, 401 and vault metadata passed',
        )
      },
      { startupTimeout: 15000 },
    )
  })
} finally {
  server.closeAllConnections()
  server.close()
}
