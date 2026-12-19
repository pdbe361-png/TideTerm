import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, output, simulateNetwork, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const master = 'fixture-monitor-lock-110'
const names = ['Monitor A', 'Monitor B', 'Monitor C', 'Monitor D']
const dashboard = (p) => p.locator('.monitor-dashboard')
const hostRow = (p, name) => dashboard(p).locator('.monitor-host-row').filter({ hasText: name })
const detail = (p) => dashboard(p).locator('.monitor-host-detail')
const state = (p) => dashboard(p).locator('.monitor-phase strong')
const stats = (env) => env.cmd('monitorStats')
async function eventually(fn, timeout = 20000) {
  const until = Date.now() + timeout
  let value
  while (Date.now() < until) {
    value = await fn()
    if (value) return value
    await delay(150)
  }
  assert.fail('Timed out waiting for monitoring condition')
}
async function open(p) {
  await p.getByRole('button', { name: '打开综合监控', exact: true }).click()
  await dashboard(p).waitFor()
}
async function close(p) {
  await p.getByRole('button', { name: '关闭运维中心', exact: true }).click()
  await dashboard(p).waitFor({ state: 'hidden' })
}
async function phase(p, value, timeout = 12000) {
  await state(p).getByText(value, { exact: true }).waitFor({ timeout })
}
async function configure(p) {
  await dashboard(p).getByText('采样与告警设置', { exact: true }).click()
  const settings = dashboard(p).locator('.monitor-settings')
  await settings.getByLabel('基础采样间隔').selectOption('5')
  await settings.getByLabel('明细采样间隔').selectOption('15')
  await settings.getByLabel('同时采样上限').selectOption('2')
  await settings.getByLabel('告警冷却时间').selectOption('120')
  await settings.getByLabel('CPU 使用率', { exact: true }).fill('20')
  await settings.getByLabel('内存使用率', { exact: true }).fill('70')
  await settings.getByLabel('SSH 心跳延迟', { exact: true }).fill('0')
  await settings.getByLabel('Windows 监控通知').check()
  await settings.getByRole('button', { name: '保存监控设置' }).click()
  await settings.getByText('监控设置已保存。').waitFor()
  const saved = JSON.parse(await ipc(p, 'terminal_preferences')).monitor
  assert.equal(saved.interval, 5)
  assert.equal(saved.detailInterval, 15)
  assert.equal(saved.concurrency, 2)
  assert.equal(saved.cpuThreshold, 20)
  assert.equal(saved.desktopAlert, true)
  await dashboard(p).getByText('采样与告警设置', { exact: true }).click()
}
async function select(p, names) {
  const targets = dashboard(p).locator('details.targets')
  if (!(await targets.evaluate((el) => el.open))) await targets.locator('summary').click()
  const clear = targets.getByRole('button', { name: '清空', exact: true })
  if (await clear.isEnabled()) await clear.click()
  for (const name of names) await targets.getByLabel('选择监控 ' + name, { exact: true }).check()
}
async function start(p, resume = false) {
  await dashboard(p)
    .getByRole('button', { name: resume ? '恢复监控' : '开始监控', exact: true })
    .click()
  await phase(p, '采样中')
}
async function stop(p, pause = false) {
  await dashboard(p)
    .getByRole('button', { name: pause ? '暂停监控' : '停止综合监控', exact: true })
    .click()
  await phase(p, pause ? '已暂停' : '已停止')
  const native = await ipc(p, 'monitor_status')
  assert.equal(native.run, null)
  assert.equal(native.sampling, 0)
}
async function unlock(p) {
  const lock = p.getByRole('dialog', { name: 'TideTerm 已锁定' })
  await lock.waitFor()
  await lock.getByLabel('主密码', { exact: true }).fill(master)
  await lock.getByRole('button', { name: '解锁', exact: true }).click()
  await lock.waitFor({ state: 'hidden', timeout: 15000 })
}
let directory

await fixture(async (env) => {
  await env.cmd('native')
  await desktop(
    async function multiHostMonitoring(p, root) {
      directory = root
      await output(p, '中文回显')
      for (let i = 0; i < names.length; i++)
        await login(p, env, 'password', i === 0, false, true, names[i])
      await tasks(p, 5)
      assert.equal((await stats(env)).auth, 4)
      await open(p)
      await phase(p, '未启动')
      assert.equal((await stats(env)).requests.length, 0)
      assert.equal((await ipc(p, 'monitor_status')).run, null)
      await configure(p)
      await select(p, names.slice(0, 3))
      assert.equal((await stats(env)).requests.length, 0)
      await start(p)
      await eventually(
        async () => (await stats(env)).requests.filter((r) => r.part === 'base').length >= 3,
      )
      await hostRow(p, names[0]).getByText('已连接', { exact: true }).waitFor()
      await hostRow(p, names[1]).getByText('已连接', { exact: true }).waitFor()
      await hostRow(p, names[2]).getByText('已连接', { exact: true }).waitFor()
      for (const host of names.slice(0, 3))
        await hostRow(p, host)
          .locator('.cpu-value')
          .getByText('25.0%', { exact: true })
          .waitFor({ timeout: 18000 })
      const sampling = await ipc(p, 'monitor_status')
      assert.equal(sampling.targets, 3)
      assert.ok(sampling.peak <= 2 && sampling.peak >= 2)
      const initial = await stats(env)
      assert.ok(initial.peak <= 2)
      assert.deepEqual([...new Set(initial.requests.map((r) => r.target))].sort(), [1, 2, 3])
      assert.equal(await hostRow(p, names[3]).count(), 0)
      assert.match(await hostRow(p, names[0]).innerText(), /80\.0%/)
      assert.match(await hostRow(p, names[1]).innerText(), /60\.0%/)
      await p.screenshot({ path: 'test-results/phase110-overview.png' })
      console.log(
        'T192/T193 selected generation isolation, 3 monitored / 1 unselected, concurrency 2 and resource delta curves OK',
      )

      await hostRow(p, names[0]).getByRole('button', { name: names[0], exact: true }).click()
      await detail(p).getByText('Fixture Linux 1', { exact: true }).waitFor()
      await detail(p).getByText('worker-1', { exact: true }).waitFor({ timeout: 15000 })
      assert.equal(await detail(p).getByText('worker-2', { exact: true }).count(), 0)
      assert.ok((await detail(p).locator('canvas').count()) >= 4)
      await detail(p).locator('.monitor-charts').scrollIntoViewIfNeeded()
      await p.screenshot({ path: 'test-results/phase110-charts.png' })
      await detail(p).getByLabel('进程排序').selectOption('memory')
      assert.match(
        await detail(p).locator('.process-table tbody tr').first().innerText(),
        /cache-1/,
      )
      await detail(p).getByRole('tab', { name: '监听端口', exact: true }).click()
      await detail(p).getByText('127.0.0.1:8001', { exact: true }).waitFor()
      await detail(p).getByRole('tab', { name: '容器资源', exact: true }).click()
      await detail(p).getByText('container-1', { exact: true }).waitFor()
      await detail(p).getByText('12.5%', { exact: true }).waitFor()
      await detail(p).getByRole('tab', { name: '服务状态', exact: true }).click()
      await detail(p).getByText('orders-1.service', { exact: true }).waitFor()
      await hostRow(p, names[1]).getByRole('button', { name: names[1], exact: true }).click()
      await detail(p).getByText('Fixture Linux 2', { exact: true }).waitFor()
      await detail(p).getByText('orders-2.service', { exact: true }).waitFor()
      assert.equal(await detail(p).getByText('orders-1.service', { exact: true }).count(), 0)
      console.log(
        'T194 process sort, listening ports, Docker resources, systemd and host switching passed',
      )

      await close(p)
      const typed = (await env.cmd('stats')).typed
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.insertText('monitor-shell-ok')
      await output(p, 'monitor-shell-ok')
      await eventually(async () => (await env.cmd('stats')).typed > typed)
      const beforeBackground = (await stats(env)).requests.length
      await eventually(async () => (await stats(env)).requests.length > beforeBackground, 12000)
      await open(p)
      await phase(p, '采样中')
      await env.cmd('monitorExit 1')
      const alerts = dashboard(p).locator('.monitor-alerts')
      if (!(await alerts.evaluate((el) => el.open))) await alerts.locator('summary').click()
      await alerts.getByText(/Monitor A · 服务停止或退出/).waitFor({ timeout: 35000 })
      await alerts.getByText(/Monitor A · 容器停止或退出/).waitFor({ timeout: 15000 })
      assert.equal(await alerts.getByText(/Monitor B · 服务停止或退出/).count(), 0)
      assert.equal(await alerts.getByText(/Monitor A · CPU 使用率/).count(), 1)
      const continuous = (await stats(env)).requests
      for (const target of [1, 2, 3]) {
        const base = continuous.filter((r) => r.target === target && r.part === 'base')
        const inventory = continuous.filter((r) => r.target === target && r.part === 'details')
        for (let i = 1; i < base.length; i++) assert.ok(base[i].at - base[i - 1].at >= 4.9)
        for (let i = 1; i < inventory.length; i++)
          assert.ok(inventory[i].at - inventory[i - 1].at >= 14.9)
      }
      await stop(p, true)
      const beforePause = (await stats(env)).requests.length
      await delay(5700)
      assert.equal((await stats(env)).requests.length, beforePause)
      await start(p, true)
      await hostRow(p, names[0])
        .locator('.cpu-value')
        .getByText('—', { exact: true })
        .waitFor({ timeout: 12000 })
      await hostRow(p, names[0])
        .locator('.cpu-value')
        .getByText('25.0%', { exact: true })
        .waitFor({ timeout: 18000 })
      console.log(
        'T192/T195 background terminal input, sample interval, service/container transitions, alert cooldown and pause/resume passed',
      )

      await env.cmd('monitorFault 2 invalid')
      await hostRow(p, names[1]).getByText('采样失败', { exact: true }).waitFor({ timeout: 16000 })
      await hostRow(p, names[2]).getByText('已连接', { exact: true }).waitFor()
      await env.cmd('monitorFault 2 valid')
      await hostRow(p, names[1]).getByText('已连接', { exact: true }).waitFor({ timeout: 16000 })
      await hostRow(p, names[1]).getByRole('button', { name: names[1], exact: true }).click()
      const beforeTimeout = (await stats(env)).requests.filter(
        (r) => r.target === 3 && r.part === 'base',
      ).length
      await env.cmd('monitorFault 2 stall')
      await detail(p)
        .getByText('远端采样超时，下次按设定间隔重试。', { exact: true })
        .waitFor({ timeout: 24000 })
      assert.ok(
        (await stats(env)).requests.filter((r) => r.target === 3 && r.part === 'base').length >
          beforeTimeout,
      )
      await env.cmd('monitorFault 2 oversized')
      await detail(p)
        .getByText('远端采样输出超出大小限制。', { exact: true })
        .waitFor({ timeout: 18000 })
      await env.cmd('monitorFault 2 valid')
      await hostRow(p, names[1]).getByText('已连接', { exact: true }).waitFor({ timeout: 18000 })
      await simulateNetwork(p, false)
      await env.cmd('dropOne')
      await hostRow(p, names[0]).getByText('已断开', { exact: true }).waitFor({ timeout: 16000 })
      await alerts.getByText(/Monitor A · SSH 连接断开/).waitFor({ timeout: 12000 })
      const afterDrop = await stats(env)
      const countA = afterDrop.requests.filter((r) => r.target === 1).length
      await eventually(
        async () => (await stats(env)).requests.length > afterDrop.requests.length,
        15000,
      )
      assert.equal((await stats(env)).requests.filter((r) => r.target === 1).length, countA)
      const beforeSlow = (await stats(env)).requests.length
      await env.cmd('monitorDelay 8')
      await eventually(async () => {
        const result = await stats(env)
        return result.active > 0 && result.requests.length > beforeSlow
      }, 15000)
      await stop(p)
      await eventually(async () => (await stats(env)).active === 0, 7000)
      assert.ok((await stats(env)).cancelled > 0)
      const afterStop = (await stats(env)).requests.length
      await delay(5600)
      assert.equal((await stats(env)).requests.length, afterStop)
      assert.equal((await env.cmd('stats')).actions.length, 0)
      console.log(
        'T192/T195 malformed sample isolation, explicit disconnection alert, in-flight cancellation and no background commands after stop passed',
      )

      await env.cmd('monitorDelay 2')
      await ipc(p, 'security_configure', {
        current: null,
        password: master,
        enabled: true,
        idleMinutes: 0,
        hello: false,
      })
      await select(p, names.slice(1, 3))
      await start(p)
      await eventually(async () => (await ipc(p, 'monitor_status')).sampling > 0, 15000)
      await ipc(p, 'security_lock')
      await p.getByRole('dialog', { name: 'TideTerm 已锁定' }).waitFor()
      await eventually(async () => (await stats(env)).active === 0, 8000)
      const locked = (await stats(env)).requests.length
      await delay(5600)
      assert.equal((await stats(env)).requests.length, locked)
      await unlock(p)
      assert.equal((await ipc(p, 'monitor_status')).run, null)
      if (!(await dashboard(p).isVisible())) await open(p)
      await phase(p, '未启动')
      assert.equal(await dashboard(p).locator('.monitor-host-row').count(), 0)
      await close(p)
      console.log(
        'T195 app lock cancels monitoring, clears displayed data and requires manual restart',
      )

      await open(p)
      await env.cmd('monitorDelay .2')
      await select(p, names.slice(1, 3))
      await start(p)
      await hostRow(p, names[2]).getByText('已连接', { exact: true }).waitFor({ timeout: 15000 })
      await close(p)
      await p.locator('.tab').filter({ hasText: names[2] }).locator('.tab-close').click()
      await click(p, '确认关闭标签')
      await open(p)
      await hostRow(p, names[2]).getByText('已断开', { exact: true }).waitFor({ timeout: 12000 })
      const intentionalAlerts = dashboard(p).locator('.monitor-alerts')
      if (!(await intentionalAlerts.evaluate((el) => el.open)))
        await intentionalAlerts.locator('summary').click()
      assert.equal(await intentionalAlerts.getByText(/Monitor C · SSH 连接断开/).count(), 0)
      await stop(p)
      await close(p)
      console.log(
        'T195 manually closing a monitored tab does not trigger an abnormal-disconnect alert',
      )
    },
    { graceful: true },
  )
})

await desktop(
  async function monitoringSettingsRestart(p) {
    await unlock(p)
    assert.equal((await ipc(p, 'monitor_status')).run, null)
    const saved = JSON.parse(await ipc(p, 'terminal_preferences')).monitor
    assert.equal(saved.interval, 5)
    assert.equal(saved.cpuThreshold, 20)
    assert.equal(saved.desktopAlert, true)
    await click(p, '终端设置')
    await p.getByLabel('界面语言').selectOption('en-US')
    await click(p, '保存设置')
    await p.getByRole('button', { name: 'Open monitoring overview' }).click()
    const panel = dashboard(p)
    await panel.getByRole('status').filter({ hasText: 'Idle' }).waitFor()
    await panel.getByText('Sampling and alert settings', { exact: true }).click()
    await panel.getByLabel('Resource sample interval').waitFor()
    assert.equal(await panel.getByLabel('Resource sample interval').inputValue(), '5')
    await panel.getByRole('heading', { name: 'Resource alert thresholds' }).waitFor()
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 820,
      height: 530,
      deviceScaleFactor: 1.5,
      mobile: false,
    })
    const save = panel.getByRole('button', { name: 'Save monitoring settings' })
    await save.scrollIntoViewIfNeeded()
    const rect = await save.boundingBox()
    assert.ok(
      rect &&
        rect.x >= 0 &&
        rect.y >= 0 &&
        rect.x + rect.width <= 820 &&
        rect.y + rect.height <= 530,
    )
    await cdp.send('Emulation.clearDeviceMetricsOverride')
    await cdp.detach()
    await p.getByRole('button', { name: 'Close operations center' }).click()
    console.log(
      'T195 persisted settings, default stopped on restart, English interface and narrow 150% DPI controls OK',
    )
  },
  { directory, lockedStart: true, graceful: true },
)
