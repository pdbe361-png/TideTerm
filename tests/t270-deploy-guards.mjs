import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { desktop } from './desktop.mjs'
import { login } from './fixture.mjs'
import { center, click, ipc, eventually } from './ops.mjs'
import {
  approve,
  bindings,
  finished,
  fixtures,
  gate,
  preview,
  save,
  start,
  template,
} from './deploy.mjs'

await fixtures(1, ([env]) =>
  desktop(
    async function deploymentGuards(p, root, app) {
      await login(p, env, 'password', true, false, true, 'Deployment guard fixture')
      const targets = await bindings(p)
      const t = await save(
        p,
        template(targets, {
          artifactName: '',
          steps: [
            {
              name: 'Apply',
              beforePublish: false,
              confirmBefore: false,
              body: 'printf fixture-after',
              timeoutSeconds: 15,
            },
          ],
        }),
      )
      let review = await preview(p, t, targets)
      const profile = (await ipc(p, 'profiles')).find((v) => v.id === targets[0].profileId)
      const changed = { ...profile, user: 'different-fixture-user' }
      await ipc(p, 'save_profile', { profile: changed, expected: profile })
      await assert.rejects(ipc(p, 'deploy_start', { token: review.token }), /stale/)
      await ipc(p, 'save_profile', { profile, expected: changed })
      assert.equal((await env.cmd('deployStats')).requests.length, 0)

      const master = 'fixture-deploy-app-lock-130'
      await ipc(p, 'security_configure', { enabled: true, password: master, idleMinutes: 15 })
      async function lockAndUnlock() {
        await ipc(p, 'security_lock')
        const lock = p.getByRole('dialog', { name: 'TideTerm 已锁定' })
        await lock.waitFor()
        await assert.rejects(ipc(p, 'deploy_status'), /locked/)
        await lock.getByLabel('主密码').fill(master)
        await lock.getByRole('button', { name: '解锁', exact: true }).click()
        await lock.waitFor({ state: 'hidden' })
      }
      review = await preview(p, t, targets)
      await lockAndUnlock()
      await assert.rejects(ipc(p, 'deploy_start', { token: review.token }), /stale/)
      assert.equal((await env.cmd('deployStats')).requests.length, 0)

      review = await start(p, t, targets)
      const confirm = await gate(p, 'batchApproval')
      await env.cmd('deployDelay 5')
      await approve(p, confirm)
      await eventually(
        async () =>
          (await env.cmd('deployStats')).requests.some((r) => r.kind === 'script' && !r.ended),
        'issued script before lock',
      )
      await lockAndUnlock()
      let run = await finished(p, review.token)
      assert.equal(run.header.stopReason, 'locked')
      assert.equal(run.rows[0].phase, 'unknown')
      assert.equal(
        (await env.cmd('deployStats')).requests.filter((r) => r.kind === 'script').length,
        1,
      )

      // Inject an isolated lease with a live PID and the recorded birth time.
      // A reused PID with a different creation time must not block new work.
      const db = new DatabaseSync(join(root, 'tideterm.db'))
      const birthQuery = db.prepare('SELECT owner_birth FROM deploy_runs WHERE run=?')
      birthQuery.setReadBigInts(true)
      const birth = birthQuery.get(run.header.run).owner_birth
      assert.ok(birth > 0n)
      const claim = db.prepare('INSERT INTO deploy_lease(id,run,owner,owner_birth) VALUES(1,?,?,?)')
      claim.run('fixture-active-lease', app.pid, birth)
      review = await preview(p, t, targets)
      await assert.rejects(ipc(p, 'deploy_start', { token: review.token }), /busy/)
      assert.equal((await env.cmd('deployStats')).requests.length, 2)
      db.prepare('DELETE FROM deploy_lease WHERE id=1').run()
      claim.run('fixture-recycled-pid', app.pid, 1)
      db.close()
      await env.cmd('deployReset')
      await env.cmd('deployDelay .05')
      review = await start(p, t, targets)
      await approve(p, await gate(p, 'batchApproval'))
      run = await finished(p, review.token)
      assert.equal(run.rows[0].phase, 'succeeded')

      // Exercise the normal read-only SSH open flow and reject it at native preview.
      await center(p, '批量操作')
      await p.getByLabel('批量动作').selectOption('readOnly')
      await p.getByLabel('选择 Deployment guard fixture').check()
      await click(p, '预览操作')
      await click(p, '确认批量只读连接')
      await p.locator('form input[type=password]:visible').fill(env.password)
      await p.getByRole('button', { name: '登录', exact: true }).filter({ visible: true }).click()
      const readonly = await eventually(
        () =>
          p.evaluate(() => {
            const tabs =
              document.querySelector('#app').__vue_app__.config.globalProperties.$pinia.state.value
                .sessions.tabs
            const tab = tabs.find(
              (t) => t.target.type === 'ssh' && t.target.readOnly && t.phase === 'online',
            )
            return tab
              ? {
                  profileId: tab.target.profile.id,
                  id: { tabId: tab.tabId, connectionId: tab.connectionId },
                }
              : null
          }),
        'read-only connection',
      )
      await assert.rejects(preview(p, t, [readonly]), /readOnly/)
      assert.equal(
        (await env.cmd('deployStats')).requests.filter((r) => r.kind === 'script').length,
        1,
      )
      console.log(
        'T270 changed SSH identity, app lock preview invalidation and active cancellation, live/recycled process lease and read-only guards OK',
      )
    },
    { graceful: true },
  ),
)
