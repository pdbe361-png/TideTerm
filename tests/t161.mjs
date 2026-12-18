import assert from 'node:assert/strict'
import { desktop, output, tasks, simulateNetwork } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import { injectPaste } from './paste.mjs'

await fixture(async (env) => {
  await env.cmd('native')
  await desktop(
    async function recovery95(p) {
      await login(p, env, 'password', true, false, true, '自动恢复A', true)
      await login(p, env, 'password', false, false, false, '独立会话B')
      const a = p.locator('.tab').filter({ hasText: '自动恢复A' })
      const b = p.locator('.tab').filter({ hasText: '独立会话B' })
      const select = (tab) => tab.locator('.tab-label').click()
      const network = (event) => simulateNetwork(p, event === 'online')
      const online = (tab) => tab.locator('.dot.online').waitFor({ timeout: 30000 })
      const offline = (tab) => tab.locator('.dot.offline').waitFor({ timeout: 15000 })
      const notice = (value) => p.locator('.tools').getByText(value).waitFor({ timeout: 15000 })
      const noNew = async (before, ms = 1300) => {
        await p.waitForTimeout(ms)
        const stats = await env.cmd('stats')
        assert.equal(stats.accepted, before.accepted)
        assert.equal(stats.auth, before.auth)
      }
      const waitStats = async (predicate, timeout = 35000) => {
        const deadline = Date.now() + timeout
        let stats
        do {
          stats = await env.cmd('stats')
          if (predicate(stats)) return stats
          await p.waitForTimeout(250)
        } while (Date.now() < deadline)
        assert.fail(JSON.stringify(stats))
      }

      await network('offline')
      await env.cmd('dropOne')
      await offline(a)
      await online(b)
      await tasks(p, 2)
      await select(a)
      await notice('等待网络恢复后重连')
      await p.screenshot({ path: 'test-results/095-recovery-waiting.png' })
      const disconnected = await env.cmd('stats')
      await noNew(disconnected)
      await click(p, '暂停自动重连')
      await notice('已暂停自动重连')
      await p.screenshot({ path: 'test-results/095-recovery-paused.png' })
      await network('online')
      await noNew(disconnected)
      await select(b)
      await p.locator('.terminal-host:visible .xterm-screen').click()
      await p.keyboard.insertText('peer-intact')
      await output(p, 'peer-intact')
      await select(a)
      await click(p, '恢复自动重连')
      // Recovery in A must preserve the active B confirmation and never replay input.
      await select(b)
      const typed = (await env.cmd('stats')).typed
      await injectPaste(p)
      await p.getByText('确认粘贴', { exact: true }).waitFor()
      await online(a)
      await tasks(p, 3)
      assert.equal(await p.getByText('确认粘贴', { exact: true }).count(), 1)
      await click(p, '取消')
      await select(a)
      await output(p, 'TEST password READY')
      let recovered = await env.cmd('stats')
      assert.equal(recovered.auth, disconnected.auth + 1)
      assert.equal(recovered.typed, typed)
      assert.equal(await p.locator('form input[type=password]').count(), 0)
      console.log(
        'T161 offline wait, manual pause/resume, saved credential lookup, B confirmation preserved, no replay',
      )

      await env.cmd('rejectNew')
      await env.cmd('dropNewest')
      await offline(a)
      await online(b)
      await waitStats((s) => s.rejected >= recovered.rejected + 4)
      await env.cmd('acceptNew')
      await p.evaluate(() => document.dispatchEvent(new Event('resume')))
      await online(a)
      await output(p, 'TEST password READY')
      const retried = await env.cmd('stats')
      assert.equal(retried.auth, recovered.auth + 1)
      assert.equal(retried.typed, typed)
      assert.equal(await p.locator('form input[type=password]').count(), 0)
      console.log('T161 continued recovery after four refused SSH transports and resume signal')

      await click(p, '终端设置')
      await p.getByText('终端增强', { exact: true }).click()
      const setting = p.getByLabel('SSH 网络断线后自动重连')
      await setting.uncheck()
      await click(p, '保存设置')
      await env.cmd('dropNewest')
      await offline(a)
      await notice('自动重连已关闭')
      await noNew(retried)
      await click(p, '重新连接')
      await online(a)
      await output(p, 'TEST password READY')
      await click(p, '终端设置')
      await p.getByText('终端增强', { exact: true }).click()
      await setting.check()
      await click(p, '保存设置')
      await network('offline')
      await env.cmd('dropNewest')
      await offline(a)
      const beforeEdit = await env.cmd('stats')
      const [profile] = await ipc(p, 'profiles')
      await ipc(p, 'save_profile', {
        profile: { ...profile, user: 'changed-user' },
        expected: profile,
      })
      await network('online')
      await notice(/登录目标或身份配置发生变化/)
      await noNew(beforeEdit)
      await ipc(p, 'save_profile', { profile, expected: { ...profile, user: 'changed-user' } })
      // This deliberately changes only the fixture's key. The real credential vault is untouched.
      await click(p, '重新连接')
      // Editing login identity intentionally invalidates the old saved credential.
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await online(a)
      await env.cmd('rotate')
      const beforeChanged = await env.cmd('stats')
      await env.cmd('dropNewest')
      await notice(/主机指纹已变化/)
      await p.evaluate(() => document.dispatchEvent(new Event('resume')))
      await p.waitForTimeout(1500)
      assert.equal((await env.cmd('stats')).auth, beforeChanged.auth)
      await online(b)
      console.log(
        'T161 global switch, manual takeover, edited identity guard and fingerprint refusal OK',
      )
    },
    { graceful: true },
  )
})
