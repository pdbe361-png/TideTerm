import assert from 'node:assert/strict'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import { bindings } from './deploy.mjs'
import { proxyFixture } from './proxy-fixture.mjs'

await fixture((gateway) =>
  fixture((target) =>
    proxyFixture('httpConnect', target, ['http-target.invalid', '127.0.0.1'], (http) =>
      proxyFixture('socks5', target, ['socks-target.invalid'], (socks) =>
        desktop(
          async function proxy140(p) {
            const rows = () => ipc(p, 'profiles')
            const saved = async (name) => (await rows()).find((profile) => profile.name === name)
            const close = async () => {
              await p.locator('.tab.active .tiny').click()
              await click(p, '确认关闭标签')
              await tasks(p, 1)
            }
            const form = async (name, host, kind, proxy, gatewayId = '', remember = false) => {
              await click(p, '新建 SSH 连接')
              await p.getByPlaceholder('默认使用主机地址').fill(name)
              await p.getByPlaceholder('IP 或域名').fill(host)
              await p.locator('input[type=number]').fill(String(target.port))
              await p.getByPlaceholder('登录用户').fill('test')
              if (gatewayId) await p.getByLabel('跳板机').selectOption(gatewayId)
              await p.getByLabel('代理方式').selectOption(kind)
              await p.getByLabel('代理地址').fill('127.0.0.1')
              await p.getByLabel('代理端口').fill(String(proxy.port))
              await p.getByLabel('代理用户名（可选）').fill(proxy.user)
              if (remember) {
                await p.getByText('保存会话', { exact: true }).click()
                await p.getByLabel('记住代理密码').check()
                await p.getByLabel('在系统凭据库记住密码').check()
              }
              assert.ok(
                (await p.getByTestId('route-preview').innerText()).includes(String(proxy.port)),
              )
              await click(p, '连接')
            }
            const proxyAuth = async (proxy, password = proxy.password) => {
              await p.getByRole('heading', { name: '代理身份验证' }).waitFor()
              assert.ok((await p.locator('.endpoint').innerText()).includes(':' + proxy.port))
              await p.getByLabel('代理密码', { exact: true }).fill(password)
              await click(p, '登录')
            }
            const sshAuth = async () => {
              await click(p, '信任并保存')
              await p.locator('form input[type=password]').fill(target.password)
              await click(p, '登录')
              await output(p, 'TEST password READY')
            }
            await form('HTTP route fixture', 'http-target.invalid', 'httpConnect', http, '', true)
            await proxyAuth(http)
            await sshAuth()
            assert.deepEqual(http.stats.destinations, ['http-target.invalid:' + target.port])
            const profile = await saved('HTTP route fixture')
            assert.equal(profile.blocked, true, 'legacy reader must block proxy profiles')
            assert.equal(profile.proxy.blocked, false)
            assert.ok(!JSON.stringify(profile).includes(http.password))
            await assert.rejects(ipc(p, 'check_connection', { expected: profile }), /proxy/)
            await close()
            await p.locator('.profile').getByText('HTTP route fixture').dblclick()
            await output(p, 'TEST password READY')
            assert.equal(http.stats.authenticated, 2, 'remembered proxy credentials')
            const [binding] = await bindings(p)
            const request = {
              name: 'Proxy proof',
              template: { mode: 'command', body: 'pwd', parameters: [] },
              source: null,
              targets: [binding],
              values: {},
              overrides: {},
              schedule: { concurrency: 1, batchSize: 1, timeoutSeconds: 30, stopOnFailure: false },
              retry: null,
            }
            const proof = await ipc(p, 'batch_preview', { request })
            assert.ok(proof.targets[0].target.proxy.includes('HTTP CONNECT'))
            const changed = {
              ...profile,
              proxy: { ...profile.proxy, port: http.port === 65535 ? 65534 : http.port + 1 },
            }
            await ipc(p, 'save_profile', { profile: changed, expected: profile })
            await assert.rejects(ipc(p, 'batch_start', { token: proof.token }), /stale/)
            await ipc(p, 'save_profile', { profile, expected: changed })
            await close()
            await login(p, gateway, 'password', true, false, true, 'Gateway fixture', true)
            await close()
            await gateway.cmd('allow ' + socks.port)
            await form(
              'SOCKS route fixture',
              'socks-target.invalid',
              'socks5',
              socks,
              (await saved('Gateway fixture')).id,
              true,
            )
            await proxyAuth(socks)
            await sshAuth()
            assert.equal((await gateway.cmd('stats')).forwarded, 1)
            assert.deepEqual(socks.stats.destinations, ['socks-target.invalid:' + target.port])
            await close()
            const before = (await target.cmd('stats')).accepted
            await form('Bad authorization', '127.0.0.1', 'httpConnect', http)
            await proxyAuth(http, 'wrong-fixture-only')
            await p
              .locator('.tools')
              .getByText(/代理身份验证未通过/)
              .waitFor()
            assert.equal((await target.cmd('stats')).accepted, before, 'no direct fallback on 407')
            await close()
            http.reject()
            await form('Denied route', '127.0.0.1', 'httpConnect', http)
            await proxyAuth(http)
            await p
              .locator('.tools')
              .getByText(/代理或上一跳拒绝转发请求/)
              .waitFor()
            assert.equal(
              (await target.cmd('stats')).accepted,
              before,
              'no direct fallback on CONNECT denial',
            )
            await close()
            console.log(
              'T272 HTTP CONNECT auth and remembered password, SOCKS5 remote DNS via SSH hop, proxy identity, downgrade guard, 407/403 fail-closed OK',
            )
          },
          { graceful: true },
        ),
      ),
    ),
  ),
)
