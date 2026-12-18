import assert from 'node:assert/strict'
import { desktop, output, tasks, simulateNetwork } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

await fixture((env) =>
  desktop(
    async function resourceChurn95(p) {
      await output(p, '中文回显')
      const cdp = await p.context().newCDPSession(p)
      const js = async (collect = false) => {
        if (collect) await cdp.send('HeapProfiler.collectGarbage')
        return {
          ...(await cdp.send('Memory.getDOMCounters')),
          ...(await cdp.send('Runtime.getHeapUsage')),
        }
      }
      await login(p, env, 'password', true, false, true, '资源回收验收')
      const profiles = await ipc(p, 'profiles')
      await p.locator('.tab.active .tab-close').click()
      await click(p, '确认关闭标签')
      await tasks(p, 1)
      const warm = await ipc(p, 'resources')
      const warmDom = await js(true)
      const samples = []
      for (let wave = 0; wave < 6; wave++) {
        await simulateNetwork(p, true)
        for (let i = 0; i < 10; i++) {
          await p.locator('.profile button').first().dblclick()
          await p.locator('form:visible input[type=password]').fill(env.password)
          await click(p, '登录')
          await output(p, 'TEST password READY')
        }
        await tasks(p, 11)
        assert.equal((await env.cmd('stats')).active, 10)
        await click(p, '稳定性诊断')
        const dialog = p.getByRole('dialog', { name: '稳定性诊断' })
        await dialog
          .getByText('终端实例 / 尺寸观察', { exact: false })
          .getByText('11 / 1', { exact: true })
          .waitFor()
        const online = await ipc(p, 'resources')
        assert.equal(online.registered, 11)
        assert.ok(
          online.private_memory > 0 &&
            online.webview_available &&
            online.webview_processes > 0 &&
            online.webview_sampled > 0 &&
            online.webview_memory > 0,
        )
        if (wave === 0) await p.screenshot({ path: 'test-results/095-resources.png' })
        await click(p, '关闭诊断')
        // Keep the disconnected tabs open. Their native workers must already be gone.
        await simulateNetwork(p, false)
        await env.cmd('drop')
        await tasks(p, 1)
        assert.equal((await env.cmd('stats')).active, 0)
        let released = await ipc(p, 'resources')
        assert.equal(released.registered, 1)
        assert.equal(released.inputs, 0)
        assert.equal(released.pending, 0)
        await p.waitForFunction(
          () =>
            [...document.querySelectorAll('.tab')].filter((el) => el.querySelector('.dot.offline'))
              .length === 10,
        )
        for (let i = 0; i < 10; i++) {
          await p.locator('.tab').last().locator('.tab-close').click()
          await click(p, '确认关闭标签')
        }
        await tasks(p, 1)
        await p.waitForTimeout(600)
        await click(p, '稳定性诊断')
        await dialog
          .getByText('终端实例 / 尺寸观察', { exact: false })
          .getByText('1 / 1', { exact: true })
          .waitFor()
        await click(p, '关闭诊断')
        released = await ipc(p, 'resources')
        assert.equal(released.registered, 1)
        assert.equal(released.pending, 0)
        const heap = await js()
        samples.push({ online, released, heap })
        console.log('T159 wave', wave + 1, JSON.stringify({ online, released, heap }))
      }
      await simulateNetwork(p, true)
      const last = samples.at(-1).released,
        first = samples[0].released
      // A warm process can keep allocator pages, but handles and GUI resources must
      // not grow with every group of closed tabs.
      assert.ok(last.handles - first.handles < 80, JSON.stringify(samples))
      assert.ok(last.gdi - first.gdi < 12 && last.user - first.user < 12, JSON.stringify(samples))
      const finalDom = await js(true)
      await cdp.detach()
      assert.ok(finalDom.nodes <= warmDom.nodes + 400, JSON.stringify({ warmDom, finalDom }))
      assert.ok(
        finalDom.jsEventListeners <= warmDom.jsEventListeners + 80,
        JSON.stringify({ warmDom, finalDom }),
      )
      assert.ok(
        finalDom.usedSize <= warmDom.usedSize + 25 * 1024 * 1024,
        JSON.stringify({ warmDom, finalDom }),
      )
      assert.deepEqual(await ipc(p, 'profiles'), profiles)
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.insertText('after-resource-churn')
      await output(p, 'after-resource-churn')
      console.log(
        'T159 60 SSH opens/drops/closes, disconnected entries retired before tab closure, one visible observer, no stale input, samples',
        JSON.stringify({ warm, first, last, warmDom, finalDom }),
      )
    },
    { graceful: true },
  ),
)
