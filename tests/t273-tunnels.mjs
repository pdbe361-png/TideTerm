import assert from 'node:assert/strict'
import { createServer, connect } from 'node:net'
import { once } from 'node:events'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc, eventually } from './ops.mjs'
import { bindings } from './deploy.mjs'

const loopback = '127.0.0.1'
const payload = Buffer.from([0, 12, 128, 7, 13, 10, 255, 0])
const sockets = new Set()
let echoConnections = 0
const echo = createServer((socket) => {
  echoConnections++
  sockets.add(socket)
  socket.on('error', () => {})
  socket.on('close', () => sockets.delete(socket))
  socket.pipe(socket)
})
echo.listen(0, loopback)
await once(echo, 'listening')
const dest = echo.address().port

async function dial(port) {
  const socket = connect(port, loopback)
  socket.on('error', () => {})
  sockets.add(socket)
  socket.once('close', () => sockets.delete(socket))
  await once(socket, 'connect', { signal: AbortSignal.timeout(5000) })
  return socket
}
async function read(socket, size) {
  const deadline = AbortSignal.timeout(5000)
  while (!socket.destroyed && !socket.readableEnded) {
    const data = socket.read(size)
    if (data) return data
    await once(socket, 'readable', { signal: deadline })
  }
  throw Error('Socket ended before reply')
}
async function echoData(socket) {
  socket.write(payload)
  assert.deepEqual(await read(socket, payload.length), payload)
}
async function released(port) {
  await eventually(
    async () => {
      const socket = connect(port, loopback)
      const refused = await once(socket, 'connect').then(
        () => false,
        (e) => e.code === 'ECONNREFUSED',
      )
      socket.destroy()
      return refused
    },
    'listener released',
    8000,
  )
}
const spec = (mode, listenPort = 0) => ({
  mode,
  listenPort,
  targetHost: mode === 'dynamic' ? '' : loopback,
  targetPort: mode === 'dynamic' ? 0 : dest,
})

try {
  await fixture((env) =>
    fixture((peer) =>
      desktop(
        async function tunnels140(p) {
          await login(p, env, 'password', true, false, true, 'Tunnel owner', true)
          await env.cmd('allow ' + dest)
          let [primary] = await bindings(p)
          const list = (id = primary.id) => ipc(p, 'tunnel_list', { id })
          const start = (value, id = primary.id) =>
            ipc(p, 'tunnel_start', { id, spec: value, template: null })
          const stop = (row, id = primary.id) => ipc(p, 'tunnel_stop', { id, tunnel: row.id })
          const row = (mode) =>
            eventually(
              async () => (await list()).find((r) => r.spec.mode === mode),
              mode + ' listener',
            )
          const panel = p.locator('.tunnel-panel')
          await p.getByLabel('SSH 隧道').click()
          await panel.getByLabel('目标端口').fill(String(dest))
          await panel.getByLabel('模板名称').fill('Fixture local TCP')
          await panel.getByText('保存为模板', { exact: true }).click()
          await panel.getByText('更新模板', { exact: true }).waitFor()
          await panel.getByText('启动隧道', { exact: true }).click()
          const local = await row('local')
          assert.ok(local.template)
          await panel.getByText('启动隧道', { exact: true }).click()
          await panel
            .getByRole('alert')
            .getByText(/模板的隧道已经启动/)
            .waitFor()
          const templates = await ipc(p, 'tunnel_templates', { id: primary.id })
          assert.equal(templates.length, 1)
          const newTemplate = await ipc(p, 'tunnel_template_save', {
            id: primary.id,
            template: { ...templates[0], name: 'Fixture local TCP revised' },
          })
          assert.equal(newTemplate.rev, templates[0].rev + 1)
          await assert.rejects(
            ipc(p, 'tunnel_template_save', { id: primary.id, template: templates[0] }),
            /stale/,
          )
          await assert.rejects(
            ipc(p, 'tunnel_start', { id: primary.id, spec: null, template: local.template }),
            /stale/,
          )
          await panel.getByLabel('隧道模板').selectOption('')
          await panel.getByLabel('转发类型').selectOption('dynamic')
          await panel.getByText('启动隧道', { exact: true }).click()
          const dynamic = await row('dynamic')
          await panel.getByLabel('转发类型').selectOption('remote')
          await panel.getByLabel('目标端口').fill(String(dest))
          await panel.getByText('启动隧道', { exact: true }).click()
          const remote = await row('remote')
          assert.equal((await list()).length, 3)
          assert.ok((await env.cmd('stats')).remotePorts.includes(remote.boundPort))
          assert.equal(new Set([local.boundPort, remote.boundPort, dynamic.boundPort]).size, 3)
          await assert.rejects(start(spec('local', local.boundPort)), /bind/)
          await assert.rejects(start(spec('remote', remote.boundPort)), /remoteBind/)
          await env.cmd('rejectRemote')
          await assert.rejects(start(spec('remote')), /remoteBind/)
          await env.cmd('permitRemote')

          const a = await dial(local.boundPort)
          const b = await dial(remote.boundPort)
          const c = await dial(dynamic.boundPort)
          c.write(Buffer.from([5, 1, 0]))
          assert.deepEqual(await read(c, 2), Buffer.from([5, 0]))
          const domain = Buffer.from('dynamic-target.invalid')
          const targetPort = Buffer.alloc(2)
          targetPort.writeUInt16BE(dest)
          c.write(Buffer.concat([Buffer.from([5, 1, 0, 3, domain.length]), domain, targetPort]))
          assert.equal((await read(c, 10))[1], 0)
          await Promise.all([echoData(a), echoData(b), echoData(c)])
          await eventually(
            async () =>
              (await list()).every(
                (r) =>
                  r.sent === payload.length && r.received === payload.length && r.clients === 1,
              ),
            'live traffic counters',
          )
          assert.ok(
            (await env.cmd('stats')).directDestinations.some(
              ([host, port]) => host === 'dynamic-target.invalid' && port === dest,
            ),
          )
          await p.waitForTimeout(1200)
          assert.equal(await panel.getByTestId('tunnel-row').count(), 3)
          assert.ok((await panel.innerText()).includes('8 B'))

          const prior = echoConnections
          await env.cmd('spoofRemoteOrigin')
          const rejected = await dial(remote.boundPort)
          await once(rejected, 'close', { signal: AbortSignal.timeout(5000) })
          assert.equal(echoConnections, prior, 'non-loopback forwarded origin blocked')
          await env.cmd('normalRemoteOrigin')
          await panel
            .getByTestId('tunnel-row')
            .filter({ hasText: '动态 SOCKS5' })
            .getByText('停止隧道', { exact: true })
            .click()
          await released(dynamic.boundPort)
          await stop(remote)
          await released(remote.boundPort)
          await echoData(a)
          await p.getByLabel('关闭隧道窗口').click()

          await login(p, peer, 'password', true, false, false, 'Independent tunnel')
          await peer.cmd('allow ' + dest)
          const other = (await bindings(p)).find((r) => r.profileId !== primary.profileId)
          const peerTunnel = await start(spec('local'), other.id)
          const peerSocket = await dial(peerTunnel.boundPort)
          await echoData(peerSocket)
          // Check the per-session bound with a separate live SSH connection.
          const additional = []
          for (let i = 0; i < 15; i++) additional.push(await start(spec('local'), primary.id))
          await assert.rejects(start(spec('local'), primary.id), /tunnelLimit/)
          const ownerTab = p.locator('.tab').filter({ hasText: 'Tunnel owner' })
          await ownerTab.locator('.tab-label').click()
          await ownerTab.locator('.tiny').click()
          await p
            .locator('.close-guard')
            .getByText(new RegExp('端口 ' + local.boundPort))
            .waitFor()
          await click(p, '确认关闭标签')
          await tasks(p, 2)
          await Promise.all([
            released(local.boundPort),
            ...additional.map((r) => released(r.boundPort)),
          ])
          await echoData(peerSocket)
          await p.locator('.profile').getByText('Tunnel owner').dblclick()
          await output(p, 'TEST password READY')
          await p.getByLabel('SSH 隧道').click()
          await panel.getByLabel('隧道模板').selectOption(newTemplate.id)
          assert.equal(await panel.getByLabel('模板名称').inputValue(), newTemplate.name)
          await panel.getByText('启动隧道', { exact: true }).click()
          primary = (await bindings(p)).find((r) => r.profileId === primary.profileId)
          const restored = await row('local')
          await echoData(await dial(restored.boundPort))
          await p.getByLabel('关闭隧道窗口').click()
          peerSocket.destroy()
          console.log(
            'T273 local/remote/dynamic concurrent forwarding, remote DNS, live bytes, origin policy, conflicts, template revision/persistence, limits, independent connection and port cleanup OK',
          )
        },
        { graceful: true },
      ),
    ),
  )
} finally {
  for (const socket of sockets) socket.destroy()
  await new Promise((resolve) => echo.close(resolve))
}
