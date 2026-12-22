import assert from 'node:assert/strict'
import { createServer, connect } from 'node:net'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { desktop, output, tasks, simulateNetwork } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc, eventually } from './ops.mjs'
import { bindings } from './deploy.mjs'
import { proxyFixture } from './proxy-fixture.mjs'

const host = '127.0.0.1'
const servers = new Set(),
  clients = new Set()
async function listener(port, handler) {
  const server = createServer(handler)
  servers.add(server)
  server.listen(port, host)
  await once(server, 'listening')
  return server
}
async function echoThrough(port) {
  const client = connect(port, host)
  client.on('error', () => {})
  clients.add(client)
  await once(client, 'connect', { signal: AbortSignal.timeout(5000) })
  const response = once(client, 'data', { signal: AbortSignal.timeout(5000) })
  client.write(Buffer.from([0, 32, 255, 7]))
  assert.deepEqual((await response)[0], Buffer.from([0, 32, 255, 7]))
  client.destroy()
  clients.delete(client)
}
async function released(port) {
  await eventually(
    async () => {
      const c = connect(port, host)
      const refused = await once(c, 'connect').then(
        () => false,
        (err) => err.code === 'ECONNREFUSED',
      )
      c.destroy()
      return refused
    },
    'old listener released',
    15000,
  )
}
const echo = await listener(0, (c) => {
  clients.add(c)
  c.on('error', () => {})
  c.once('close', () => clients.delete(c))
  c.pipe(c)
})
const dest = echo.address().port
const spec = (mode) => ({
  mode,
  listenPort: 0,
  targetHost: mode === 'dynamic' ? '' : host,
  targetPort: mode === 'dynamic' ? 0 : dest,
})

try {
  await fixture((gateway) =>
    fixture((target) =>
      fixture((other) =>
        proxyFixture('socks5', target, ['recovery-target.invalid'], (proxy) =>
          desktop(
            async function tunnelRecovery140(p) {
              const targetName = 'Recovery routed fixture'
              const tab = (name) => p.locator('.tab').filter({ hasText: name })
              const select = (name) => tab(name).locator('.tab-label').click()
              const online = (name) => tab(name).locator('.dot.online').waitFor({ timeout: 30000 })
              const offline = (name) =>
                tab(name).locator('.dot.offline').waitFor({ timeout: 20000 })
              await login(p, gateway, 'password', true, false, true, 'Recovery gateway', true)
              await p.locator('.tab.active .tiny').click()
              await click(p, '确认关闭标签')
              await tasks(p, 1)
              const [savedGateway] = await ipc(p, 'profiles')
              await gateway.cmd('allow ' + proxy.port)
              await target.cmd('allow ' + dest)
              await click(p, '新建 SSH 连接')
              await p.getByPlaceholder('默认使用主机地址').fill(targetName)
              await p.getByPlaceholder('IP 或域名').fill('recovery-target.invalid')
              await p.locator('input[type=number]').fill(String(target.port))
              await p.getByPlaceholder('登录用户').fill('test')
              await p.getByLabel('跳板机').selectOption(savedGateway.id)
              await p.getByLabel('代理方式').selectOption('socks5')
              await p.getByLabel('代理地址').fill(host)
              await p.getByLabel('代理端口').fill(String(proxy.port))
              await p.getByLabel('代理用户名（可选）').fill(proxy.user)
              await p.getByText('保存会话', { exact: true }).click()
              await p.getByLabel('记住代理密码').check()
              await click(p, '连接')
              await p.getByLabel('代理密码', { exact: true }).fill(proxy.password)
              await click(p, '登录')
              await click(p, '信任并保存')
              const loginTarget = async () => {
                await p
                  .locator('.endpoint')
                  .filter({ hasText: '目标主机' })
                  .waitFor({ timeout: 30000 })
                await p.locator('form input[type=password]').fill(target.password)
                await click(p, '登录')
                await online(targetName)
                await output(p, 'TEST password READY')
              }
              await loginTarget()
              const profile = (await ipc(p, 'profiles')).find((v) => v.name === targetName)
              const current = async () =>
                (await bindings(p)).find((v) => v.profileId === profile.id).id
              const list = async () => ipc(p, 'tunnel_list', { id: await current() })
              const save = async (mode) =>
                ipc(p, 'tunnel_template_save', {
                  id: await current(),
                  template: {
                    id: randomUUID(),
                    rev: 0,
                    name: 'Recovery ' + mode,
                    spec: spec(mode),
                    autoRestore: true,
                  },
                })
              const start = async (template) =>
                ipc(p, 'tunnel_start', {
                  id: await current(),
                  spec: null,
                  template: { id: template.id, rev: template.rev },
                })
              // Exercise the actual UI for the opt-in policy and first template.
              await p.getByLabel('SSH 隧道').click()
              const panel = p.locator('.tunnel-panel')
              await panel.getByLabel('目标端口').fill(String(dest))
              await panel.getByLabel('模板名称').fill('Recovery local')
              await panel.getByLabel('断线重连后恢复此模板的运行隧道').check()
              await panel.getByText('保存为模板', { exact: true }).click()
              await panel.getByText('更新模板', { exact: true }).waitFor()
              await panel.getByText('启动隧道', { exact: true }).click()
              const local = await eventually(
                async () => (await list()).find((r) => r.restore),
                'local opt-in',
              )
              await p.getByLabel('关闭隧道窗口').click()
              const remoteTemplate = await save('remote')
              const remote = await start(remoteTemplate),
                dynamic = await start(await save('dynamic'))
              const adHoc = await ipc(p, 'tunnel_start', {
                id: await current(),
                spec: spec('local'),
                template: null,
              })
              assert.equal(adHoc.restore, null)
              assert.equal(remote.restore.route, local.restore.route)
              assert.equal(dynamic.restore.route, local.restore.route)
              await echoThrough(local.boundPort)
              await echoThrough(remote.boundPort)
              await login(p, other, 'password', true, false, false, 'Recovery peer')
              await other.cmd('allow ' + dest)
              const peer = (await bindings(p)).find((v) => v.profileId !== profile.id)
              const independent = await ipc(p, 'tunnel_start', {
                id: peer.id,
                spec: spec('local'),
                template: null,
              })
              await echoThrough(independent.boundPort)

              const drop = async (fixture, ports) => {
                await simulateNetwork(p, false)
                await fixture.cmd('drop')
                await offline(targetName)
                await online('Recovery peer')
                await tasks(p, 2)
                await Promise.all(ports.map(released))
                await select(targetName)
                await echoThrough(independent.boundPort)
              }
              const recoverStatus = async (restored, failed) =>
                eventually(
                  async () =>
                    p.evaluate(
                      ({ name, restored, failed }) => {
                        const tabs =
                          document.querySelector('#app').__vue_app__.config.globalProperties.$pinia
                            .state.value.sessions.tabs
                        const status = tabs.find((t) => t.name === name)?.tunnelRecovery
                        return status &&
                          !status.running &&
                          status.restored === restored &&
                          status.failures.length === failed
                          ? status
                          : false
                      },
                      { name: targetName, restored, failed },
                    ),
                  'recovery results',
                  30000,
                )

              await drop(gateway, [
                local.boundPort,
                remote.boundPort,
                dynamic.boundPort,
                adHoc.boundPort,
              ])
              const conflict = await listener(dynamic.boundPort, (c) => c.destroy())
              await simulateNetwork(p, true)
              await p.locator('form input[type=password]').waitFor({ timeout: 30000 })
              // The newly authenticated target is required before any listener is recreated.
              await Promise.all([
                released(local.boundPort),
                released(remote.boundPort),
                released(adHoc.boundPort),
              ])
              await loginTarget()
              const first = await recoverStatus(2, 1)
              assert.equal(first.failures[0].port, dynamic.boundPort)
              assert.equal(first.failures[0].code, 'bind')
              assert.deepEqual(
                (await list()).map((r) => r.boundPort).sort(),
                [local.boundPort, remote.boundPort].sort(),
              )
              await echoThrough(local.boundPort)
              await echoThrough(remote.boundPort)
              await released(adHoc.boundPort)
              await new Promise((resolve) => conflict.close(resolve))
              servers.delete(conflict)

              // An explicitly stopped template stays stopped across a manual reconnect.
              const stopped = await start(dynamic.template)
              await ipc(p, 'tunnel_stop', { id: await current(), tunnel: stopped.id })
              await released(stopped.boundPort)
              await click(p, '重新连接')
              await loginTarget()
              await recoverStatus(2, 0)
              assert.deepEqual(
                (await list()).map((r) => r.boundPort).sort(),
                [local.boundPort, remote.boundPort].sort(),
              )

              // A running template's revision is part of its recovery request.
              await ipc(p, 'tunnel_template_save', {
                id: await current(),
                template: { ...remoteTemplate, name: 'Edited during run' },
              })
              await drop(target, [local.boundPort, remote.boundPort])
              await simulateNetwork(p, true)
              await loginTarget()
              const second = await recoverStatus(1, 1)
              assert.equal(second.failures[0].port, remote.boundPort)
              assert.equal(second.failures[0].code, 'stale')
              assert.deepEqual(
                (await list()).map((r) => r.boundPort),
                [local.boundPort],
              )
              await released(remote.boundPort)

              // Administratively re-trust a new gateway key. SSH can reconnect,
              // but the old tunnel request must not follow the changed route identity.
              await drop(gateway, [local.boundPort])
              const oldKey = (await ipc(p, 'host_pins')).find((r) => r.port === gateway.port)
              await ipc(p, 'forget_host_pin', { expected: oldKey })
              await gateway.cmd('rotate')
              await simulateNetwork(p, true)
              await p.locator('.endpoint').filter({ hasText: '跳板机' }).waitFor({ timeout: 30000 })
              await click(p, '信任并保存')
              await loginTarget()
              const third = await recoverStatus(0, 1)
              assert.equal(third.failures[0].code, 'stale')
              assert.deepEqual(await list(), [])
              await released(local.boundPort)
              await echoThrough(independent.boundPort)

              // Simulate a server that never confirms cancellation within the deadline.
              const ambiguous = await start(await save('remote'))
              await echoThrough(ambiguous.boundPort)
              await target.cmd('remoteCancelDelay 16.5')
              await assert.rejects(
                ipc(p, 'tunnel_stop', { id: await current(), tunnel: ambiguous.id }),
                /tunnelUnknown/,
              )
              await offline(targetName)
              await online('Recovery peer')
              await released(ambiguous.boundPort)
              await echoThrough(independent.boundPort)
              await select(targetName)
              await p
                .locator('.tools')
                .getByText(/无法确认远程监听状态/)
                .waitFor()
              await simulateNetwork(p, true)
              await offline(targetName)
              console.log(
                'T274 native recovery snapshot, fresh auth, exact ports, failed conflict, changed template/pin refusal, proxy+jump route, remote cancel ambiguity and peer isolation OK',
              )
            },
            { graceful: true },
          ),
        ),
      ),
    ),
  )
} finally {
  for (const c of clients) c.destroy()
  for (const s of servers) await new Promise((resolve) => s.close(resolve))
}
