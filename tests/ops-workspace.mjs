import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

await fixture((env) =>
  desktop(async function opsWorkspace(p) {
    const press = (n) => click(p, n)
    await login(p, env, 'password', true, false, true, '订单服务 · 演示')
    await p.locator('.xterm-screen:visible').click()
    const records = [
      '09:00:01  INFO   正在启动订单服务',
      '09:00:03  OK     数据库连接正常',
      '09:00:08  WARN   请求耗时 860 ms',
      '09:00:11  ERROR  connection refused',
      '09:00:11  ERROR  connection refused',
      '09:00:13  INFO   等待重试',
      '09:00:16  SUCCESS  连接已恢复',
    ]
    for (const line of records) {
      await p.keyboard.insertText(line)
      await p.keyboard.press('Enter')
    }
    await output(p, '连接已恢复')
    await p.keyboard.press('Control+Shift+o')
    await press('日志分析')
    await press('读取终端')
    await p.locator('.log-row').first().waitFor()
    await p.screenshot({ path: 'test-results/ops-demo.png' })
    await press('部署脚本')
    const item = {
      id: randomUUID(),
      rev: 0,
      name: '脚本版本校验',
      detail: { kind: 'script', body: 'printf ok' },
    }
    await ipc(p, 'ops_put', { item })
    await press('关闭运维中心')
    await press('运维中心')
    await press('部署脚本')
    await press('预览执行')
    await ipc(p, 'ops_put', {
      item: { ...item, rev: 1, detail: { kind: 'script', body: 'exit 7' } },
    })
    await press('确认执行脚本')
    await p.getByText(/配置已变化/).waitFor()
    assert.equal((await env.cmd('stats')).deployments, 0)
    await press('服务管理')
    await press('刷新列表')
    await press('重启 orders.service')
    await p.getByText('确认重启', { exact: true }).waitFor()
    await env.cmd('drop')
    await p.getByText('确认重启', { exact: true }).waitFor({ state: 'detached' })
    await press('关闭运维中心')
    await p.locator('.pane input[type=password]').waitFor()
    assert.deepEqual((await env.cmd('stats')).actions, [])
    console.log(
      'Combined: Ctrl+Shift+O, log capture, stale script revision and service confirmation invalidated after disconnect OK',
    )
  }),
)
