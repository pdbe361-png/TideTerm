import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { desktop, output } from './desktop.mjs'
import { center, click, eventually, ipc, seed } from './ops.mjs'

const apiKey = 'history-fixture-api-key-only'
const master = 'fixture-master-history-151'
const queries = []
let slow = false
let disconnected = 0
const server = createServer(async (req, res) => {
  const parts = []
  for await (const part of req) parts.push(part)
  const payload = JSON.parse(Buffer.concat(parts).toString())
  queries.push(payload)
  if (req.headers.authorization !== 'Bearer ' + apiKey) return res.writeHead(401).end()
  const question = payload.messages.at(-1).content
  const text = question.includes('connectivity confirmation')
    ? 'fixture connectivity reply'
    : 'fixture diagnostic ' + queries.length + '\npassword=reply-secret\n' + apiKey
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n')
  if (slow) {
    res.once('close', () => disconnected++)
    return
  }
  res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let directory, sessionId, projectId, firstId, projectChat
const panel = (p) => p.locator('[data-docked-panel=assistant]')
const list = (p, query = '', scope = null) => ipc(p, 'ai_history_list', { query, scope })
async function ask(p, question) {
  const ai = panel(p)
  await ai.getByLabel('向 AI 提问').fill(question)
  await ai.getByRole('button', { name: '发送', exact: true }).click()
  assert.equal(await ai.locator('.ai-preview-card').count(), 0)
  await ai.getByText('AI 响应完成', { exact: true }).waitFor()
}
try {
  await desktop(
    async function aiHistory151(p, root) {
      directory = root
      const [profile] = await seed(p, 2)
      sessionId = profile.id
      projectId = randomUUID()
      await ipc(p, 'ops_put', {
        item: {
          id: projectId,
          name: 'History project',
          rev: 0,
          detail: { kind: 'project', members: [sessionId] },
        },
      })
      await p.reload()
      await output(p, '中文回显')
      await click(p, 'AI 助手')
      const ai = panel(p)
      await ai.locator('[data-ai-settings-toggle]').click()
      await ai.getByLabel('启用 AI API').check()
      await ai.getByLabel('API 基础地址').fill('http://127.0.0.1:' + server.address().port + '/v1')
      await ai.getByLabel('模型名称').fill('history-fixture')
      await ai.getByLabel('API 密钥').fill(apiKey)
      await ai.getByRole('button', { name: '保存 AI 设置', exact: true }).click()
      await ai.getByText('AI 服务设置已保存', { exact: true }).waitFor()
      assert.equal(await ai.getByLabel('保存 AI 对话历史').isChecked(), true)
      await ai.getByLabel('对话归属').selectOption('session:' + sessionId)
      await ask(p, 'session diagnostic heading\npassword=question-secret')
      const sent = await ai.locator('.ai-message[data-role=user]').innerText()
      assert.ok(sent.includes('redacted') && !sent.includes('question-secret'))
      assert.equal(queries.length, 1, 'ordinary send issued one request')
      const saved = await eventually(async () => (await list(p)).items[0], 'first encrypted chat')
      firstId = saved.id
      assert.deepEqual(saved.scope, { kind: 'session', id: sessionId })
      assert.equal(saved.count, 2)
      const initial = await ipc(p, 'ai_history_get', { id: firstId })
      assert.ok(initial.messages[0].content.includes('redacted'))
      assert.ok(!JSON.stringify(initial).includes('question-secret'))
      assert.ok(!JSON.stringify(initial).includes('reply-secret'))
      assert.ok(!JSON.stringify(initial).includes(apiKey))
      assert.equal((await list(p, 'fixture diagnostic')).items[0].id, firstId)
      assert.equal((await list(p, '', { kind: 'project', id: projectId })).items.length, 0)
      await ask(p, 'follow-up fixture')
      const followUp = await ipc(p, 'ai_history_get', { id: firstId })
      assert.equal(followUp.summary.count, 4)
      assert.equal(followUp.summary.revision, 2)
      assert.equal(queries.at(-1).messages.length, 4)
      assert.ok(!JSON.stringify(queries.at(-1)).includes(apiKey))
      await ai.getByLabel('保存 AI 对话历史').uncheck()
      await eventually(
        async () => !(await ipc(p, 'ai_history_policy', { record: null })),
        'recording disabled',
      )
      await ask(p, 'unsaved fixture question')
      assert.equal((await ipc(p, 'ai_history_get', { id: firstId })).summary.count, 4)
      await ai.getByLabel('保存 AI 对话历史').check()
      await eventually(() => ipc(p, 'ai_history_policy', { record: null }), 'recording enabled')
      await ai.getByRole('button', { name: '新对话', exact: true }).click()
      await ai.getByLabel('对话归属').selectOption('project:' + projectId)
      await ask(p, 'project fixture heading')
      projectChat = (await list(p, '', { kind: 'project', id: projectId })).items[0]
      assert.ok(projectChat && projectChat.id !== firstId)
      const db = new DatabaseSync(join(root, 'tideterm.db'), { readOnly: true })
      for (const row of db.prepare('SELECT summary,body FROM ai_conversations').all()) {
        for (const blob of [row.summary, row.body]) {
          const value = Buffer.from(blob)
          for (const text of [
            'session diagnostic heading',
            'project fixture heading',
            'fixture diagnostic',
            'reply-secret',
            apiKey,
            'unsaved fixture question',
          ])
            assert.equal(value.includes(Buffer.from(text)), false)
        }
      }
      db.close()
      // Test and cancelled requests are not recorded.
      await ai.locator('[data-ai-settings-toggle]').click()
      await ai.getByRole('button', { name: '测试连接', exact: true }).click()
      await ai.getByRole('button', { name: '确认发送', exact: true }).click()
      await ai.getByText('fixture connectivity reply', { exact: true }).waitFor()
      assert.equal((await list(p)).total, 2)
      assert.equal((await ipc(p, 'ai_history_get', { id: projectChat.id })).summary.count, 2)
      slow = true
      await ai.getByLabel('向 AI 提问').fill('cancel history fixture')
      await ai.getByRole('button', { name: '预览发送内容', exact: true }).click()
      await ai.getByRole('button', { name: '确认发送', exact: true }).click()
      await eventually(
        () => queries.at(-1).messages.at(-1).content.includes('cancel history'),
        'slow request received',
      )
      await ai.getByRole('button', { name: '取消请求', exact: true }).click()
      await eventually(() => disconnected === 1, 'cancelled request closed')
      slow = false
      assert.equal((await ipc(p, 'ai_history_get', { id: projectChat.id })).summary.count, 2)
      // An old preview cannot be sent after another window changes its conversation.
      await ai.getByLabel('向 AI 提问').fill('stale history fixture')
      await ai.getByRole('button', { name: '预览发送内容', exact: true }).click()
      await ai.getByRole('region', { name: 'AI 请求预览' }).waitFor()
      const before = queries.length
      const renamed = await ipc(p, 'ai_history_rename', {
        id: projectChat.id,
        revision: projectChat.revision,
        name: 'Project renamed fixture',
      })
      await ai.getByRole('button', { name: '确认发送', exact: true }).click()
      await ai.getByRole('alert').filter({ hasText: '请求预览已失效' }).waitFor()
      assert.equal(queries.length, before)
      await assert.rejects(
        ipc(p, 'ai_history_rename', {
          id: projectChat.id,
          revision: projectChat.revision,
          name: 'stale',
        }),
        /stale/,
      )
      projectChat = renamed
      await ai.getByRole('button', { name: '对话历史', exact: true }).click()
      const history = ai.getByRole('region', { name: 'AI 对话历史' })
      await history.getByLabel('历史归属').selectOption('project:' + projectId)
      const entry = history.locator('.history-entry').filter({ hasText: 'Project renamed fixture' })
      await entry.waitFor()
      await entry.getByRole('button', { name: '重命名对话' }).click()
      await entry.getByLabel('对话名称').fill('Project final fixture')
      await entry.getByRole('button', { name: '保存名称', exact: true }).click()
      await history.getByText('Project final fixture', { exact: true }).waitFor()
      await history.getByLabel('历史归属').selectOption('all')
      await history.getByLabel('搜索 AI 对话历史').fill('session diagnostic heading')
      await history.getByRole('button', { name: '搜索', exact: true }).click()
      const first = history
        .locator('.history-entry')
        .filter({ hasText: 'session diagnostic heading' })
      await first.waitFor()
      await first.locator('.history-main').click()
      await eventually(
        async () => (await ipc(p, 'ai_history_recent', { select: null })) === firstId,
        'saved selected conversation',
      )
      assert.equal(await ai.getByLabel('对话归属').inputValue(), 'session:' + sessionId)
    },
    { startupTimeout: 15000, graceful: true },
  )
  await desktop(
    async function aiHistoryReopen151(p) {
      await output(p, '中文回显')
      const ai = panel(p)
      await ai.waitFor()
      await ai
        .locator('.conversation-title')
        .filter({ hasText: 'session diagnostic heading' })
        .waitFor()
      assert.equal(await ai.getByLabel('对话归属').inputValue(), 'session:' + sessionId)
      await center(p, '应用锁定')
      await p.getByLabel('启用主密码').check()
      await p.getByLabel('设置主密码', { exact: true }).fill(master)
      await p.getByLabel('确认新主密码', { exact: true }).fill(master)
      await click(p, '保存安全设置')
      await p.getByRole('status').filter({ hasText: '安全设置已保存' }).waitFor({ timeout: 15000 })
      await click(p, '关闭运维中心')
      await click(p, '锁定应用')
      const lock = p.getByRole('dialog', { name: 'TideTerm 已锁定' })
      await lock.waitFor()
      await assert.rejects(list(p), /locked/)
      await assert.rejects(ipc(p, 'ai_history_get', { id: firstId }), /locked/)
      await assert.rejects(ipc(p, 'ai_history_policy', { record: true }), /locked/)
      await ai.waitFor({ state: 'detached' })
      await lock.getByLabel('主密码', { exact: true }).fill(master)
      await lock.getByRole('button', { name: '解锁', exact: true }).click()
      await lock.waitFor({ state: 'hidden' })
      await ai
        .locator('.conversation-title')
        .filter({ hasText: 'session diagnostic heading' })
        .waitFor()
      await ai.getByRole('button', { name: '对话历史', exact: true }).click()
      const history = ai.getByRole('region', { name: 'AI 对话历史' })
      const named = history.locator('.history-entry').filter({ hasText: 'Project final fixture' })
      await named.waitFor()
      const stale = await list(p)
      await named.getByRole('button', { name: '删除对话' }).click()
      await named.getByRole('button', { name: '确认删除对话', exact: true }).click()
      await eventually(async () => (await list(p)).total === 1, 'deleted project conversation')
      await assert.rejects(ipc(p, 'ai_history_clear', { stamp: stale.stamp }), /stale/)
      await history.getByRole('button', { name: '清空 AI 对话历史', exact: true }).click()
      await history.getByRole('button', { name: '确认清空 AI 历史', exact: true }).click()
      await eventually(async () => (await list(p)).total === 0, 'cleared history')
      assert.equal(await ipc(p, 'ai_history_recent', { select: null }), null)
    },
    { directory, startupTimeout: 15000, graceful: true },
  )
  console.log(
    'T284 encrypted chat persistence, separate search scopes, follow-ups, opt-out, test/cancel, stale revision, rename, restart, lock, delete and clear passed',
  )
} finally {
  server.closeAllConnections()
  server.close()
}
