import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { desktop, output, tasks } from './desktop.mjs'
import { click, center, back, ipc } from './ops.mjs'
import { injectPaste } from './paste.mjs'

await fixture(async (env) => {
  await env.cmd('native')
  await desktop(
    async function protection167(p) {
      await center(p, '操作审计')
      assert.equal((await ipc(p, 'audit_status')).enabled, false)
      await p.getByText('启用脱敏操作审计').click()
      await p.waitForFunction(
        async () => (await window.__TAURI_INTERNALS__.invoke('audit_status')).enabled,
      )
      await back(p)
      await click(p, '新建 SSH 连接')
      await p.getByPlaceholder('默认使用主机地址').fill('生产保护测试')
      await p.getByPlaceholder('IP 或域名').fill('127.0.0.1')
      await p.locator('input[type=number]').fill(String(env.port))
      await p.getByPlaceholder('登录用户').fill('test')
      await p.getByText('保存会话', { exact: true }).click()
      await p.getByText(/会话资料与环境/).click()
      await p.getByLabel('所属环境').selectOption('生产')
      await click(p, '连接')
      await click(p, '信任并保存')
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await p.locator('.native-status').waitFor()
      const line = 'rm -rf /tmp/tideterm-fixture'
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.insertText(line)
      await output(p, line)
      const before = (await env.cmd('stats')).typed
      await p.keyboard.press('Enter')
      const risk = p.getByRole('dialog', { name: '生产环境风险操作确认' })
      await risk.waitFor()
      assert.ok((await risk.innerText()).includes(line))
      assert.equal((await env.cmd('stats')).typed, before)
      await risk.getByRole('button', { name: '取消', exact: true }).click()
      assert.equal((await env.cmd('stats')).typed, before)
      await p.keyboard.press('Enter')
      await risk.getByRole('button', { name: '确认执行风险命令' }).click()
      await output(p, 'sample output')
      assert.equal((await env.cmd('stats')).typed, before + 1)
      const [profile] = await ipc(p, 'profiles')

      await p.locator('.profile button').first().click({ button: 'right' })
      await p.getByText('打开只读连接', { exact: true }).click()
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await p.locator('.tools').getByText('只读保护', { exact: true }).waitFor()
      const readonlyBefore = (await env.cmd('stats')).typed
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.type('readonly-input')
      await p.keyboard.press('Enter')
      await injectPaste(p, 'pwd\npwd')
      await p.waitForTimeout(300)
      assert.equal((await env.cmd('stats')).typed, readonlyBefore)
      await click(p, '远程文件')
      await p.getByRole('button', { name: '资料', exact: true }).waitFor()
      assert.ok(await p.getByRole('button', { name: '上传文件', exact: true }).isDisabled())
      await click(p, '关闭文件面板')

      // Native IPC bypass attempts against an isolated read-only generation.
      const id = { tabId: randomUUID(), connectionId: randomUUID() }
      await p.evaluate(
        async ({ id, profile, password }) => {
          const core = window.__TAURI_INTERNALS__
          window.guard167 = ''
          const cb = core.transformCallback((raw) => {
            if ('end' in raw) {
              core.unregisterCallback(cb)
              return
            }
            const e = raw.message
            if (e.type === 'state') window.guard167 = e.phase
            if (e.type === 'prompt')
              void core.invoke('reply', { id, request: e.request, answers: [password] })
          })
          await core.invoke('open_session', {
            id,
            target: { type: 'ssh', profile, readOnly: true },
            events: '__CHANNEL__:' + cb,
          })
        },
        { id, profile, password: env.password },
      )
      await p.waitForFunction(() => window.guard167 === 'online')
      for (const [cmd, args] of [
        ['write_input', { data: [99, 13] }],
        ['file_action', { request: { kind: 'mkdir', path: '/forbidden-test' } }],
        [
          'run_job',
          { run: randomUUID(), job: { kind: 'docker', action: 'stop', object: 'a'.repeat(64) } },
        ],
        ['start_forward', { local: 0, host: '127.0.0.1', port: 80 }],
        ['remote_text', { path: '/fixture.txt', stamp: 'test', text: 'test' }],
        ['external_edit_open', { path: '/fixture.txt', editor: { kind: 'notepad', path: '' } }],
        ['transfer_plan', { upload: true, sources: ['test'], destination: '/' }],
      ])
        await assert.rejects(ipc(p, cmd, { id, ...args }), /readOnly/)
      const denied = await p.evaluate(async (id) => {
        const core = window.__TAURI_INTERNALS__
        const cb = core.transformCallback(() => {})
        try {
          await core.invoke('transfer', {
            id,
            attempt: crypto.randomUUID(),
            job: {
              upload: true,
              local: 'C:/fixture/never-opened',
              remote: '/forbidden-test',
              overwrite: false,
            },
            progress: '__CHANNEL__:' + cb,
          })
          return 'unexpected-success'
        } catch (e) {
          return e.code || String(e)
        } finally {
          core.unregisterCallback(cb)
        }
      }, id)
      assert.equal(denied, 'readOnly')
      await ipc(p, 'close_session', { id })
      await tasks(p, 3)
      await center(p, '操作审计')
      const audit = await ipc(p, 'audit_status')
      for (const type of ['riskApproved', 'riskCancelled', 'readOnlyOpen'])
        assert.ok(
          audit.rows.some((row) => row.event === type),
          type,
        )
      assert.doesNotMatch(JSON.stringify(audit), /rm -rf|readonly-input/)
      await back(p)
    },
    { graceful: true },
  )
})
console.log(
  'T167 production command confirmation/cancel, read-only terminal/remote write IPC isolated, peer connection and bounded metadata audit OK',
)
