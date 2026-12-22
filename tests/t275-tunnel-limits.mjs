import assert from 'node:assert/strict'
import { createServer, connect } from 'node:net'
import { once } from 'node:events'
import { desktop, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { ipc, eventually, click } from './ops.mjs'
import { bindings } from './deploy.mjs'

const sockets = new Set()
const host = '127.0.0.1'
const echo = createServer((socket) => {
  sockets.add(socket)
  socket.on('error', () => {})
  socket.once('close', () => sockets.delete(socket))
  socket.pipe(socket)
})
echo.listen(0, host)
await once(echo, 'listening')
const port = echo.address().port
const spec = { mode: 'local', listenPort: 0, targetHost: host, targetPort: port }
async function open(bound) {
  const socket = connect(bound, host)
  sockets.add(socket)
  socket.on('error', () => {})
  socket.once('close', () => sockets.delete(socket))
  await once(socket, 'connect', { signal: AbortSignal.timeout(8000) })
  return socket
}
async function check(socket) {
  const response = once(socket, 'data', { signal: AbortSignal.timeout(10000) })
  socket.write(Buffer.from('limit-echo'))
  assert.deepEqual((await response)[0], Buffer.from('limit-echo'))
}
try {
  await fixture((env) =>
    fixture((peer) =>
      desktop(
        async function tunnelLimits140(p) {
          await login(p, env, 'password', true, false, false, 'Bounded SSH')
          await env.cmd('allow ' + port)
          const [owner] = await bindings(p)
          await login(p, peer, 'password', true, false, false, 'Independent SSH')
          await peer.cmd('allow ' + port)
          const other = (await bindings(p)).find((b) => b.profileId !== owner.profileId)
          const start = (id) => ipc(p, 'tunnel_start', { id, spec, template: null })
          const list = () => ipc(p, 'tunnel_list', { id: owner.id })
          const rows = await Promise.all(Array.from({ length: 5 }, () => start(owner.id)))
          const independent = await start(other.id)
          const outside = await open(independent.boundPort)
          await check(outside)
          const clients = []
          // Establish clients gradually enough to avoid stressing the test server's
          // own accept backlog; all 64 remain simultaneously connected.
          for (const row of rows.slice(0, 4)) {
            const group = await Promise.all(Array.from({ length: 16 }, () => open(row.boundPort)))
            clients.push(...group)
            await Promise.all(group.map(check))
          }
          await eventually(
            async () => {
              const infos = await list()
              return infos.reduce((sum, r) => sum + r.clients, 0) === 64
            },
            '64 active clients',
            15000,
          )
          for (const row of [rows[0], rows[4]]) {
            const added = await open(row.boundPort)
            if (!added.destroyed) await once(added, 'close', { signal: AbortSignal.timeout(5000) })
          }
          await eventually(
            async () => (await list()).filter((r) => r.lastError === 'tunnelLimit').length === 2,
            'per-tunnel and per-session rejection',
          )
          await check(outside)
          clients[0].destroy()
          await eventually(
            async () => (await list()).reduce((n, row) => n + row.clients, 0) === 63,
            'released client slot',
          )
          const replacement = await open(rows[4].boundPort)
          await check(replacement)
          for (const socket of clients) socket.destroy()
          replacement.destroy()
          const ownerTab = p.locator('.tab').filter({ hasText: 'Bounded SSH' })
          await ownerTab.locator('.tab-label').click()
          await ownerTab.locator('.tiny').click()
          await click(p, '确认关闭标签')
          await tasks(p, 2)
          await check(outside)
          await eventually(
            async () => (await env.cmd('stats')).active === 0,
            'bounded transport closed',
          )
          outside.destroy()
          console.log(
            'T275 64 concurrent tunnel clients, per-tunnel/session limits, reclaimed client slot and independent SSH verified',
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
