import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output } from './desktop.mjs'
import { click, eventually, ipc, seed } from './ops.mjs'

const keyA = 'fixture-alpha-only-key'
const keyB = 'fixture-bravo-only-key'
const requests = []
const servers = []
async function service(name, key, catalog) {
  const server = createServer(async (req, res) => {
    const parts = []
    for await (const chunk of req) parts.push(chunk)
    const text = Buffer.concat(parts).toString()
    const body = text ? JSON.parse(text) : undefined
    requests.push({
      name,
      url: req.url,
      method: req.method,
      authorization: req.headers.authorization,
      body,
    })
    if (req.headers.authorization !== 'Bearer ' + key) {
      res.writeHead(401).end()
      return
    }
    if (req.method === 'GET') {
      if (catalog === 'redirect') {
        res.writeHead(302, { Location: servers[0].url + '/models' }).end()
        return
      }
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify(
          req.url.includes('after=alpha-2')
            ? { data: [{ id: 'alpha-3' }] }
            : {
                data: [{ id: 'alpha-1' }, { id: key }, { id: 'invalid model' }, { id: 'alpha-2' }],
                has_more: true,
                last_id: 'alpha-2',
              },
        ),
      )
      return
    }
    const reply = name + ' model ' + body.model + ' fixture answer'
    if (!body.stream) {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(
      'data: ' +
        JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: 'stop' }] }) +
        '\n\ndata: [DONE]\n\n',
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const value = { server, url: 'http://127.0.0.1:' + server.address().port + '/v1' }
  servers.push(value)
  return value
}
const a = await service('alpha', keyA)
const b = await service('bravo', keyB, 'redirect')
const assistant = (p) => p.locator('[data-docked-panel=assistant]')
let directory, envelope, bravoId
try {
  await desktop(
    async function aiModels151(p, root) {
      directory = root
      const [savedProfile] = await seed(p, 1)
      await click(p, 'AI 助手')
      const panel = assistant(p)
      const settings = panel.locator('[data-ai-settings-toggle]')
      const serviceSelect = panel.getByLabel('AI 服务配置')
      const modelSelect = panel.getByLabel('选择 AI 模型')
      async function configure(url, model, key) {
        if (!(await panel.locator('.ai-settings').isVisible())) await settings.click()
        await panel.getByLabel('启用 AI API').check()
        await panel.getByLabel('API 基础地址').fill(url)
        await panel.getByLabel('模型名称').fill(model)
        await panel.getByLabel('API 密钥').fill(key)
        await panel.getByRole('button', { name: '保存 AI 设置', exact: true }).click()
        await panel.getByText('AI 服务设置已保存', { exact: true }).waitFor()
      }
      async function ask(text, expected) {
        await panel.getByLabel('向 AI 提问').fill(text)
        const before = requests.filter((r) => r.method === 'POST').length
        await panel.getByRole('button', { name: '预览发送内容', exact: true }).click()
        const preview = panel.getByRole('region', { name: 'AI 请求预览' })
        await preview.waitFor()
        assert.ok((await preview.innerText()).includes(expected))
        assert.equal(requests.filter((r) => r.method === 'POST').length, before)
        await panel.getByRole('button', { name: '确认发送', exact: true }).click()
        await panel.getByText('AI 响应完成', { exact: true }).waitFor()
        assert.equal(requests.at(-1).body.model, expected)
      }
      // An explicit GET can populate a new provider before its first save.
      assert.equal(await settings.getAttribute('aria-expanded'), 'false')
      await settings.click()
      await panel.getByLabel('API 基础地址').fill(a.url)
      await panel.getByLabel('API 密钥').fill(keyA)
      assert.equal(requests.length, 0)
      await panel.getByRole('button', { name: '获取模型', exact: true }).click()
      const catalog = panel.getByLabel('可用模型列表')
      await catalog.waitFor()
      assert.deepEqual(await catalog.locator('option:not([disabled])').allTextContents(), [
        'alpha-1',
        'alpha-2',
        'alpha-3',
      ])
      assert.equal((await ipc(p, 'ai_settings')).hasKey, false)
      assert.deepEqual((await ipc(p, 'ai_settings')).models, [])
      assert.equal(requests.length, 2)
      assert.ok(
        requests.every(
          (r) => r.method === 'GET' && !r.body && r.authorization === 'Bearer ' + keyA,
        ),
      )
      requests.length = 0
      await panel.getByLabel('API 密钥').fill('temporary-fixture')
      await catalog.waitFor({ state: 'detached' })
      await panel.getByLabel('API 密钥').fill(keyA)
      await panel.getByRole('button', { name: '获取模型', exact: true }).click()
      await catalog.selectOption('alpha-1')
      assert.equal(await panel.getByLabel('模型名称').inputValue(), 'alpha-1')
      requests.length = 0
      await panel.getByLabel('启用 AI API').check()
      await panel.getByRole('button', { name: '保存 AI 设置', exact: true }).click()
      await panel.getByText('AI 服务设置已保存', { exact: true }).waitFor()
      assert.equal((await ipc(p, 'ai_settings')).hasKey, true)
      await settings.click()
      await panel.getByRole('button', { name: '刷新模型列表', exact: true }).click()
      await panel.getByText('模型列表已刷新', { exact: true }).waitFor()
      await panel.getByRole('button', { name: '返回对话' }).click()
      assert.deepEqual(await modelSelect.locator('option').allTextContents(), [
        'alpha-1',
        'alpha-2',
        'alpha-3',
      ])
      assert.deepEqual(
        requests.map((r) => [r.method, r.url]),
        [
          ['GET', '/v1/models'],
          ['GET', '/v1/models?after=alpha-2'],
        ],
      )
      assert.ok(requests.every((r) => r.authorization === 'Bearer ' + keyA && !r.body))
      await settings.click()
      await panel.getByLabel('API 基础地址').fill(b.url)
      await panel.getByRole('button', { name: '获取模型', exact: true }).click()
      await panel.getByRole('alert').waitFor()
      assert.equal(requests.at(-1).name, 'bravo')
      assert.equal(
        requests.at(-1).authorization,
        undefined,
        'no retained key sent to changed address',
      )
      assert.equal((await ipc(p, 'ai_settings')).settings.baseUrl, a.url)
      await panel.getByRole('button', { name: '放弃修改', exact: true }).click()
      await panel.getByRole('button', { name: '返回对话' }).click()
      requests.pop()
      await modelSelect.selectOption('alpha-3')
      await eventually(
        async () => (await ipc(p, 'ai_profiles')).selection.model === 'alpha-3',
        'alpha choice',
      )
      await panel.getByLabel('向 AI 提问').fill('changing models cancels preview')
      await panel.getByRole('button', { name: '预览发送内容', exact: true }).click()
      await panel.getByRole('region', { name: 'AI 请求预览' }).waitFor()
      await modelSelect.selectOption('alpha-2')
      await panel.getByRole('region', { name: 'AI 请求预览' }).waitFor({ state: 'hidden' })
      assert.equal(requests.length, 2)
      await ask('alpha question', 'alpha-2')
      assert.equal(requests.at(-1).authorization, 'Bearer ' + keyA)
      await settings.click()
      await panel.getByRole('button', { name: '新增 AI 服务', exact: true }).click()
      await panel.getByLabel('新服务名称').fill('Bravo service')
      await panel.getByRole('button', { name: '确认新增服务', exact: true }).click()
      await panel.getByText('已新建 AI 服务', { exact: true }).waitFor()
      bravoId = await serviceSelect.inputValue()
      assert.notEqual(bravoId, 'default')
      await assert.rejects(ipc(p, 'ai_profile_create', { name: 'Bravo service' }), /profileName/)
      await configure(b.url, 'bravo-manual', keyB)
      await settings.click()
      const aBefore = requests.filter((r) => r.name === 'alpha').length
      await panel.getByRole('button', { name: '刷新模型列表', exact: true }).click()
      await panel.getByRole('alert').filter({ hasText: 'AI 服务返回错误' }).waitFor()
      assert.equal(
        requests.filter((r) => r.name === 'alpha').length,
        aBefore,
        'redirect not followed',
      )
      await panel.getByRole('button', { name: '返回对话' }).click()
      assert.equal(await panel.getByLabel('携带对话历史').isChecked(), false)
      await ask('bravo manual', 'bravo-manual')
      assert.equal(requests.at(-1).name, 'bravo')
      assert.equal(requests.at(-1).authorization, 'Bearer ' + keyB)
      assert.equal(
        requests.at(-1).body.messages.length,
        2,
        'history is opt-in after service switch',
      )
      // URL changes with an empty key release the old credential binding.
      await configure(a.url, 'bravo-manual', '')
      assert.equal((await ipc(p, 'ai_settings', { profileId: bravoId })).hasKey, false)
      await configure(b.url, 'bravo-manual', keyB)
      await serviceSelect.selectOption('default')
      await eventually(
        async () => (await ipc(p, 'ai_profiles')).selection.profile === 'default',
        'default selected',
      )
      assert.equal(await modelSelect.inputValue(), 'alpha-2')
      assert.deepEqual(await modelSelect.locator('option').allTextContents(), [
        'alpha-1',
        'alpha-2',
        'alpha-3',
      ])
      await ask('alpha again', 'alpha-2')
      assert.equal(requests.at(-1).authorization, 'Bearer ' + keyA)
      for (const r of requests)
        assert.ok(
          !JSON.stringify(r.body || {}).includes(keyA) &&
            !JSON.stringify(r.body || {}).includes(keyB),
        )
      const db = new DatabaseSync(join(root, 'tideterm.db'), { readOnly: true })
      const rows = [
        ...db.prepare('SELECT body FROM ai_provider').all(),
        ...db.prepare('SELECT body FROM ai_service_profiles').all(),
        ...db.prepare('SELECT body FROM ai_model_catalog').all(),
      ]
      assert.ok(!JSON.stringify(rows).includes(keyA) && !JSON.stringify(rows).includes(keyB))
      db.close()
      await ipc(p, 'migration_export', {
        options: {
          ids: [savedProfile.id],
          preferences: true,
          code: false,
          tools: true,
          credentials: false,
          sync: false,
        },
        password: null,
        master: null,
        openssh: false,
      })
      envelope = readFileSync(join(root, 'fixture-migration.json'), 'utf8')
      const pkg = JSON.parse(envelope)
      assert.equal(pkg.format, 'TideTerm/config-4')
      assert.equal(pkg.extras.ai_profiles.length, 1)
      assert.equal(pkg.extras.ai_profiles[0].id, bravoId)
      assert.ok(
        !envelope.includes(keyA) && !envelope.includes(keyB) && !envelope.includes('keyRef'),
      )
    },
    { startupTimeout: 15000, graceful: true },
  )
  await desktop(
    async function aiModelsReopen151(p) {
      await output(p, '中文回显')
      const panel = assistant(p)
      await panel.waitFor()
      assert.equal(await panel.getByLabel('AI 服务配置').inputValue(), 'default')
      assert.equal(await panel.getByLabel('选择 AI 模型').inputValue(), 'alpha-2')
      await panel.getByLabel('AI 服务配置').selectOption(bravoId)
      await eventually(
        async () => (await ipc(p, 'ai_profiles')).selection.profile === bravoId,
        'bravo reopened',
      )
      await panel.locator('[data-ai-settings-toggle]').click()
      await panel.getByRole('button', { name: '删除 AI 服务', exact: true }).click()
      await panel.getByRole('button', { name: '确认删除服务', exact: true }).click()
      await eventually(
        async () => (await ipc(p, 'ai_profiles')).profiles.length === 1,
        'profile deleted',
      )
      assert.equal(
        (await ipc(p, 'ai_settings')).hasKey,
        true,
        'default credential binding retained',
      )
    },
    { directory, startupTimeout: 15000, graceful: true },
  )
  await desktop(
    async function aiModelsImport151(p) {
      await output(p, '中文回显')
      const options = {
        ids: null,
        decisions: {},
        preferences: true,
        code: false,
        tools: true,
        credentials: false,
      }
      const args = {
        text: envelope,
        password: null,
        openssh: false,
        options,
        stamp: null,
        master: null,
      }
      const preview = await ipc(p, 'migration_import', args)
      await ipc(p, 'migration_import', { ...args, stamp: preview.stamp })
      const imported = await ipc(p, 'ai_settings', { profileId: bravoId })
      assert.equal(imported.name, 'Bravo service')
      assert.equal(imported.settings.model, 'bravo-manual')
      assert.equal(imported.settings.enabled, false)
      assert.equal(imported.hasKey, false)
      assert.equal((await ipc(p, 'ai_settings')).hasKey, false)
    },
    { startupTimeout: 15000, graceful: true },
  )
  console.log(
    'T283 multiple models, catalog paging and rejection, preview invalidation, per-service credentials and model choices, restart, deletion and no-key config migration passed',
  )
} finally {
  for (const { server } of servers) {
    server.closeAllConnections()
    server.close()
  }
}
