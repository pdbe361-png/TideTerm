// Test the packaged binary against a disposable multi-hop path and all three forwarding modes.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createServer, connect } from 'node:net'
import { once } from 'node:events'
import { desktop, output } from './desktop.mjs'
import { fixture } from './fixture.mjs'
import { click, ipc, eventually } from './ops.mjs'
import { bindings } from './deploy.mjs'
import { proxyFixture } from './proxy-fixture.mjs'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const program = resolve(process.env.TIDE_PUBLIC_PROGRAM || join('artifacts', version, 'TideTerm'))
const portable = mkdtempSync(join(tmpdir(), 'TideTerm-network-release-'))
for (const name of ['TideTerm.exe', 'WebView2Loader.dll'])
  if (existsSync(join(program, name))) copyFileSync(join(program, name), join(portable, name))
process.env.TIDE_EXE = join(portable, 'TideTerm.exe')

const host = '127.0.0.1',
  sockets = new Set(),
  listeners = []
const bytes = Buffer.from([0, 255, 17, 10])
const echo = createServer((c) => {
  sockets.add(c)
  c.on('error', () => {})
  c.once('close', () => sockets.delete(c))
  c.pipe(c)
})
echo.listen(0, host)
await once(echo, 'listening')
const echoPort = echo.address().port
function saved(name, addr, port, jumpId = '', proxy = undefined) {
  return {
    id: randomUUID(),
    name,
    host: addr,
    port,
    user: 'test',
    auth: 'password',
    group: 'Fixture',
    keyPath: '',
    favorite: false,
    remember: false,
    blocked: false,
    jumpId,
    proxy,
  }
}
async function dial(port) {
  const c = connect(port, host)
  sockets.add(c)
  c.on('error', () => {})
  c.once('close', () => sockets.delete(c))
  await once(c, 'connect', { signal: AbortSignal.timeout(5000) })
  return c
}
async function read(c, size) {
  while (!c.destroyed && !c.readableEnded) {
    const value = c.read(size)
    if (value) return value
    await once(c, 'readable', { signal: AbortSignal.timeout(8000) })
  }
  throw Error('Forwarded connection closed')
}
async function roundtrip(c) {
  c.write(bytes)
  assert.deepEqual(await read(c, bytes.length), bytes)
  c.destroy()
}

try {
  await fixture((outer) =>
    fixture((inner) =>
      fixture((target) =>
        proxyFixture('httpConnect', target, ['release-target.invalid'], (proxy) =>
          desktop(
            async function packagedNetwork(p) {
              assert.equal((await ipc(p, 'scope_info')).version, version)
              assert.equal(await p.locator('.brand-version').textContent(), version)
              await outer.cmd('allow ' + inner.port)
              await inner.cmd('allow ' + proxy.port)
              await target.cmd('allow ' + echoPort)
              const a = saved('Release outer', host, outer.port)
              const b = saved('Release inner', host, inner.port, a.id)
              const c = saved('Release target', 'release-target.invalid', target.port, b.id, {
                kind: 'httpConnect',
                host,
                port: proxy.port,
                user: proxy.user,
                remember: false,
                blocked: false,
              })
              for (const profile of [a, b, c]) await ipc(p, 'save_profile', { profile })
              await p.reload()
              await p.locator('.profile').getByText('Release target').dblclick()
              for (const env of [outer, inner]) {
                await p
                  .locator('.endpoint')
                  .filter({ hasText: ':' + env.port })
                  .waitFor()
                await click(p, '信任并保存')
                await p.locator('form input[type=password]').fill(env.password)
                await click(p, '登录')
              }
              await p.getByLabel('代理密码', { exact: true }).fill(proxy.password)
              await click(p, '登录')
              await p
                .locator('.endpoint')
                .filter({ hasText: ':' + target.port })
                .waitFor()
              await click(p, '信任并保存')
              await p.locator('form input[type=password]').fill(target.password)
              await click(p, '登录')
              await output(p, 'TEST password READY')
              const [binding] = await bindings(p)
              const { id } = binding
              const spec = (mode) => ({
                mode,
                listenPort: 0,
                targetHost: mode === 'dynamic' ? '' : host,
                targetPort: mode === 'dynamic' ? 0 : echoPort,
              })
              const template = await ipc(p, 'tunnel_template_save', {
                id,
                template: {
                  id: randomUUID(),
                  rev: 0,
                  name: 'Release tunnel',
                  spec: spec('local'),
                  autoRestore: true,
                },
              })
              const local = await ipc(p, 'tunnel_start', {
                id,
                spec: null,
                template: { id: template.id, rev: template.rev },
              })
              const remote = await ipc(p, 'tunnel_start', {
                id,
                spec: spec('remote'),
                template: null,
              })
              const dynamic = await ipc(p, 'tunnel_start', {
                id,
                spec: spec('dynamic'),
                template: null,
              })
              listeners.push(local.boundPort, remote.boundPort, dynamic.boundPort)
              await roundtrip(await dial(local.boundPort))
              await roundtrip(await dial(remote.boundPort))
              const socket = await dial(dynamic.boundPort)
              socket.write(Buffer.from([5, 1, 0]))
              assert.deepEqual(await read(socket, 2), Buffer.from([5, 0]))
              const port = Buffer.alloc(2)
              port.writeUInt16BE(echoPort)
              socket.write(Buffer.concat([Buffer.from([5, 1, 0, 1, 127, 0, 0, 1]), port]))
              assert.equal((await read(socket, 10))[1], 0)
              await roundtrip(socket)
              await eventually(
                async () =>
                  (await ipc(p, 'tunnel_list', { id })).every(
                    (row) => row.sent === bytes.length && row.received === bytes.length,
                  ),
                'all forwarded payloads',
              )
              assert.equal((await outer.cmd('stats')).forwarded, 1)
              assert.equal((await inner.cmd('stats')).forwarded, 1)
              assert.equal(proxy.stats.connected, 1)
              await click(p, '终端设置')
              await p.getByLabel('界面语言').selectOption('en-US')
              await click(p, '保存设置')
              await p.getByLabel('SSH tunnel', { exact: true }).click()
              await p.getByTestId('tunnel-row').first().waitFor()
              assert.equal(await p.getByTestId('tunnel-row').count(), 3)
              await p.getByLabel('Close tunnel window').click()
              console.log(
                version +
                  ' packaged portable: two SSH hops + HTTP CONNECT, three concurrent binary TCP forwards, template and version labels OK',
              )
            },
            {
              args: ['--portable'],
              dataDirectory: join(portable, 'TideTerm-data'),
              graceful: true,
              startupTimeout: 30000,
            },
          ),
        ),
      ),
    ),
  )
  for (const port of listeners)
    await eventually(async () => {
      const socket = connect(port, host)
      const refused = await once(socket, 'connect').then(
        () => false,
        (err) => err.code === 'ECONNREFUSED',
      )
      socket.destroy()
      return refused
    }, 'released packaged listener')
} finally {
  for (const socket of sockets) socket.destroy()
  await new Promise((resolve) => echo.close(resolve))
}
