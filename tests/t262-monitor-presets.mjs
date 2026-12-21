import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, ipc, eventually } from './ops.mjs'

const requests = []
const server = createServer((req, res) => {
  let body = ''
  req.on('data', (data) => {
    body += data
  })
  req.on('end', () => {
    requests.push(JSON.parse(body))
    res.writeHead(204).end()
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}/monitor-fixture`
const a = 'Preset monitor A',
  b = 'Preset monitor B'
try {
  await fixture(async (env) => {
    let root, presetId
    await env.cmd('native')
    await desktop(
      async function monitoringPresets(p, dir) {
        root = dir
        await login(p, env, 'password', true, false, true, a)
        await login(p, env, 'password', false, false, true, b)
        await center(p, '综合监控')
        await p.getByLabel('选择监控 ' + a, { exact: true }).check()
        await p.getByLabel('选择监控 ' + b, { exact: true }).check()
        await p.getByText('采样与告警设置', { exact: true }).click()
        await p.getByLabel('基础采样间隔').selectOption('5')
        await p.getByLabel('同时采样上限').selectOption('1')
        await p.getByLabel('内存使用率', { exact: true }).fill('5')
        await p.getByText('监控策略与通知', { exact: true }).click()
        const panel = p.locator('.monitor-presets')
        await panel.getByLabel('监控策略名称').fill('Fixture alert policy')
        await panel.getByRole('button', { name: '保存监控策略', exact: true }).click()
        await panel.getByText('监控策略已保存。', { exact: true }).waitFor()
        const preset = (await ipc(p, 'monitor_presets'))[0]
        presetId = preset.id
        assert.equal(preset.members.length, 2)
        assert.equal(preset.settings.interval, 5)
        assert.equal(preset.settings.concurrency, 1)
        assert.equal(preset.settings.memoryThreshold, 5)
        assert.equal((await env.cmd('monitorStats')).requests.length, 0)
        const initial = await ipc(p, 'monitor_webhook_config', {
          enabled: null,
          url: null,
          clear: null,
        })
        assert.deepEqual(initial, { enabled: false, configured: false })
        await assert.rejects(
          ipc(p, 'monitor_webhook_config', {
            enabled: true,
            url: 'http://example.invalid',
            clear: false,
          }),
        )
        await panel.getByLabel('Webhook 地址').fill(url)
        await panel.getByLabel('启用 Webhook 告警').check()
        await panel.getByRole('button', { name: '保存通知设置' }).click()
        await panel.getByText('通知设置已保存。', { exact: true }).waitFor()
        assert.deepEqual(
          await ipc(p, 'monitor_webhook_config', { enabled: null, url: null, clear: null }),
          { enabled: true, configured: true },
        )
        assert.equal(requests.length, 0)
        await panel.getByRole('button', { name: '发送测试通知' }).click()
        await eventually(
          () => requests.some((item) => item.event === 'test'),
          'explicit webhook test',
        )
        await panel.getByText('Webhook 测试通知已送达。').waitFor()
        await click(p, '开始监控')
        await eventually(
          () => requests.some((item) => item.event === 'monitorAlert'),
          'configured webhook alert',
          20000,
        )
        const alert = requests.find((item) => item.event === 'monitorAlert')
        assert.ok([a, b].includes(alert.session))
        assert.ok(alert.alerts.some((item) => item.kind === 'memory'))
        assert.deepEqual(Object.keys(alert).sort(), ['alerts', 'event', 'session'])
        assert.equal((await env.cmd('monitorStats')).auth, 2)
        assert.equal((await ipc(p, 'monitor_status')).peak, 1)
        await click(p, '停止综合监控')
        await eventually(async () => (await ipc(p, 'monitor_status')).run === null, 'stopped run')
        console.log(
          'T262 explicit target and policy preset, configured-only webhook payload, no added authentication, concurrency 1, start and stop tested',
        )
      },
      { graceful: true },
    )
    await desktop(
      async function monitorPresetReopen(p) {
        await output(p, '中文回显')
        const count = (await env.cmd('monitorStats')).requests.length
        await center(p, '综合监控')
        await p.getByText('监控策略与通知', { exact: true }).click()
        const panel = p.locator('.monitor-presets')
        await panel.getByLabel('已保存监控策略').selectOption(presetId)
        await panel.getByText('监控策略已载入，请确认目标后启动。').waitFor()
        assert.ok(await p.getByRole('button', { name: '开始监控', exact: true }).isDisabled())
        assert.ok(await panel.getByRole('button', { name: '连接策略中的会话' }).isEnabled())
        assert.equal((await ipc(p, 'monitor_status')).run, null)
        assert.equal((await env.cmd('monitorStats')).requests.length, count)
        assert.equal((await ipc(p, 'monitor_presets'))[0].id, presetId)
        await panel.getByRole('button', { name: '移除通知地址' }).click()
        await panel.getByText('通知设置已保存。').waitFor()
        assert.deepEqual(
          await ipc(p, 'monitor_webhook_config', { enabled: null, url: null, clear: null }),
          { enabled: false, configured: false },
        )
        await panel.getByRole('button', { name: '删除监控策略' }).click()
        await panel.getByText('监控策略已删除。').waitFor()
        assert.equal((await ipc(p, 'monitor_presets')).length, 0)
        console.log(
          'T262 restart restores policy without reconnect or remote sampling, explicitly removes webhook and preset',
        )
      },
      { directory: root, graceful: true },
    )
  })
} finally {
  await new Promise((resolve) => server.close(resolve))
}
