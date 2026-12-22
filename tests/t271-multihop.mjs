import assert from 'node:assert/strict'
import { desktop, tasks, output, simulateNetwork } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { ipc, click, eventually } from './ops.mjs'
import { bindings } from './deploy.mjs'

await fixture((outer) =>
  fixture((inner) =>
    fixture((target) =>
      fixture((peer) =>
        desktop(
          async function multihop140(p) {
            const profiles = () => ipc(p, 'profiles')
            const tab = (name) => p.locator('.tab').filter({ hasText: name })
            const online = (name) => tab(name).locator('.dot.online').waitFor({ timeout: 30000 })
            const offline = (name) => tab(name).locator('.dot.offline').waitFor({ timeout: 20000 })
            const select = (name) => tab(name).locator('.tab-label').click()
            const close = async () => {
              await p.locator('.tab.active .tiny').click()
              await click(p, '确认关闭标签')
              await tasks(p, 1)
            }
            const saved = async (name) => (await profiles()).find((v) => v.name === name)
            const routedLogin = async (env, name, gateway, hops) => {
              await click(p, '新建 SSH 连接')
              await p.getByPlaceholder('默认使用主机地址').fill(name)
              await p.getByPlaceholder('IP 或域名').fill('127.0.0.1')
              await p.locator('input[type=number]').fill(String(env.port))
              await p.getByPlaceholder('登录用户').fill('test')
              await p.getByLabel('跳板机').selectOption((await saved(gateway)).id)
              const preview = p.getByTestId('route-preview')
              assert.equal(await preview.locator('li').count(), hops + 1)
              const routeText = await preview.innerText()
              assert.ok(routeText.indexOf('Outer fixture') >= 0)
              assert.ok(routeText.indexOf('Outer fixture') < routeText.lastIndexOf(':' + env.port))
              if (hops === 2)
                assert.ok(routeText.indexOf('Outer fixture') < routeText.indexOf('Inner fixture'))
              await p.getByText('保存会话', { exact: true }).click()
              await p.getByLabel('在系统凭据库记住密码').check()
              await click(p, '连接')
              await p.locator('.endpoint').filter({ hasText: '目标主机' }).waitFor()
              await click(p, '信任并保存')
              await p.locator('form input[type=password]').fill(env.password)
              await click(p, '登录')
              await output(p, 'TEST password READY')
            }
            await login(p, outer, 'password', true, false, true, 'Outer fixture', true)
            await close()
            await outer.cmd('allow ' + inner.port)
            await routedLogin(inner, 'Inner fixture', 'Outer fixture', 1)
            await close()
            await inner.cmd('allow ' + target.port)
            await routedLogin(target, 'Target fixture', 'Inner fixture', 2)
            assert.equal((await outer.cmd('stats')).forwarded, 2)
            assert.equal((await inner.cmd('stats')).forwarded, 1)
            const targetProfile = await saved('Target fixture')
            const outerProfile = await saved('Outer fixture')
            const [binding] = await bindings(p)
            const request = {
              name: 'Route identity test',
              template: { mode: 'command', body: 'pwd', parameters: [] },
              source: null,
              targets: [binding],
              values: {},
              overrides: {},
              schedule: { concurrency: 1, batchSize: 1, timeoutSeconds: 30, stopOnFailure: false },
              retry: null,
            }
            const review = await ipc(p, 'batch_preview', { request })
            const route = review.targets[0].target.hops
            assert.equal(route.length, 2)
            assert.ok(route[0].endpoint.endsWith(':' + outer.port))
            assert.ok(route[1].endpoint.endsWith(':' + inner.port))
            assert.equal(
              new Set(route.map((v) => v.fingerprint).concat(review.targets[0].target.fingerprint))
                .size,
              3,
            )
            await ipc(p, 'file_folders', { id: binding.id, save: null })
            await assert.rejects(
              ipc(p, 'save_profile', {
                profile: { ...outerProfile, jumpId: targetProfile.id },
                expected: outerProfile,
              }),
              /jumpCycle/,
            )
            await login(p, peer, 'password', true, false, false, 'Peer fixture')
            await simulateNetwork(p, false)
            await outer.cmd('drop')
            await offline('Target fixture')
            await online('Peer fixture')
            await tasks(p, 2)
            await select('Peer fixture')
            await p.locator('.xterm-screen:visible').click()
            await p.keyboard.insertText('peer-intact')
            await output(p, 'peer-intact')
            await select('Target fixture')
            await simulateNetwork(p, true)
            await online('Target fixture')
            await output(p, 'TEST password READY')
            assert.equal((await inner.cmd('stats')).forwarded, 2)
            await simulateNetwork(p, false)
            await outer.cmd('drop')
            await offline('Target fixture')
            const accepted = (await outer.cmd('stats')).accepted
            const changed = {
              ...outerProfile,
              port: outerProfile.port === 65535 ? 65534 : outerProfile.port + 1,
            }
            await ipc(p, 'save_profile', { profile: changed, expected: outerProfile })
            await simulateNetwork(p, true)
            await p
              .locator('.tools')
              .getByText(/登录目标或身份配置发生变化/)
              .waitFor({ timeout: 15000 })
            assert.equal((await outer.cmd('stats')).accepted, accepted)
            await ipc(p, 'save_profile', { profile: outerProfile, expected: changed })
            await outer.cmd('rotate')
            await click(p, '重新连接')
            await p
              .locator('.tools')
              .getByText(/主机指纹已变化/)
              .waitFor({ timeout: 15000 })
            assert.equal((await inner.cmd('stats')).forwarded, 2)
            await online('Peer fixture')
            await eventually(
              async () =>
                (await target.cmd('stats')).active === 0 && (await inner.cmd('stats')).active === 0,
              'all old route transports closed',
            )
            console.log(
              'T271 ordered two jump hosts, three independent pins and auth, batch/SFTP identity, cycle guard, upstream recovery, edited route refusal, changed pin, peer isolation and cleanup OK',
            )
          },
          { graceful: true },
        ),
      ),
    ),
  ),
)
