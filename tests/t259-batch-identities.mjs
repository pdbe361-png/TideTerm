import assert from 'node:assert/strict'
import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, back, ipc, eventually } from './ops.mjs'

async function bindings(p) {
  return p.evaluate(() =>
    document
      .querySelector('#app')
      .__vue_app__.config.globalProperties.$pinia.state.value.sessions.tabs.filter(
        (tab) => tab.target.type === 'ssh' && tab.phase === 'online',
      )
      .map((tab) => ({
        profileId: tab.target.profile.id,
        id: { tabId: tab.tabId, connectionId: tab.connectionId },
        readOnly: !!tab.target.readOnly,
      })),
  )
}
const finished = (p) =>
  eventually(
    async () => {
      const run = await ipc(p, 'batch_status')
      return run?.endedAt ? run : false
    },
    'batch completed',
    25000,
  )
const template = {
  mode: 'script',
  body: 'printf "%s" "$TIDE_PARAM_SECRET"',
  parameters: [
    { name: 'SECRET', label: 'Secret', kind: 'secret', default: '', choices: [], required: true },
  ],
}
const request = (targets) => ({
  name: 'Isolated identity fixture',
  template,
  source: null,
  targets: targets.map(({ profileId, id }) => ({ profileId, id })),
  values: { SECRET: 'fixture-batch-secret' },
  overrides: {},
  schedule: { concurrency: 2, batchSize: 2, timeoutSeconds: 30, stopOnFailure: false },
  retry: null,
})
await fixture((a) =>
  fixture((b) =>
    desktop(async function batchIdentityGuards(p) {
      await login(p, a, 'password', true, false, true, 'Endpoint A')
      await login(p, b, 'password', true, false, true, 'Endpoint B')
      let targets = await bindings(p)
      assert.equal(targets.length, 2)
      let review = await ipc(p, 'batch_preview', { request: request(targets) })
      assert.equal(review.targets.length, 2)
      assert.notEqual(review.targets[0].target.endpoint, review.targets[1].target.endpoint)
      assert.ok(review.targets.every((r) => !r.script.includes('fixture-batch-secret')))
      const profiles = await ipc(p, 'profiles'),
        profile = profiles[0],
        updated = { ...profile, user: 'fixture-changed' }
      await ipc(p, 'save_profile', { profile: updated, expected: profile })
      await assert.rejects(ipc(p, 'batch_start', { token: review.token }), /stale/)
      assert.equal(
        (await a.cmd('batchStats')).requests.length + (await b.cmd('batchStats')).requests.length,
        0,
      )
      await ipc(p, 'save_profile', { profile, expected: updated })
      review = await ipc(p, 'batch_preview', { request: request(targets) })
      await ipc(p, 'batch_start', { token: review.token })
      let run = await finished(p)
      assert.ok(run.rows.every((r) => r.phase === 'succeeded'))
      for (const row of run.rows) {
        const out = await ipc(p, 'batch_output', { run: run.run, profileId: row.target.profileId })
        assert.ok(out.stdout.includes('[hidden]'))
        assert.ok(!out.stdout.includes('fixture-batch-secret'))
      }
      assert.equal((await a.cmd('batchStats')).requests.length, 1)
      assert.equal((await b.cmd('batchStats')).requests.length, 1)
      await a.cmd('batchReset')
      await b.cmd('batchReset')
      await a.cmd('batchDelay 6')
      await b.cmd('batchDelay 1.5')
      review = await ipc(p, 'batch_preview', { request: request(targets) })
      await ipc(p, 'batch_start', { token: review.token })
      await eventually(
        async () => (await a.cmd('batchStats')).active === 1,
        'first endpoint started',
      )
      await a.cmd('drop')
      run = await finished(p)
      assert.deepEqual(
        run.rows.map((r) => r.phase),
        ['unknown', 'succeeded'],
      )
      assert.equal((await a.cmd('batchStats')).requests.length, 1)
      assert.equal((await b.cmd('batchStats')).requests.length, 1)
      // Open a read-only connection through the ordinary profile batch entry point.
      await center(p, '批量操作')
      await p.getByLabel('批量动作').selectOption('readOnly')
      await p.getByLabel('选择 Endpoint B').check()
      await click(p, '预览操作')
      await click(p, '确认批量只读连接')
      await p.locator('form input[type=password]:visible').fill(b.password)
      await p.getByRole('button', { name: '登录', exact: true }).filter({ visible: true }).click()
      await eventually(
        async () => (await bindings(p)).find((row) => row.readOnly),
        'read-only connection ready',
      )
      const readonly = (await bindings(p)).find((row) => row.readOnly)
      await assert.rejects(ipc(p, 'batch_preview', { request: request([readonly]) }), /readOnly/)
      assert.equal((await b.cmd('batchStats')).requests.length, 1)
      targets = (await bindings(p)).filter((v) => !v.readOnly && v.profileId === readonly.profileId)
      await b.cmd('batchReset')
      await b.cmd('batchDelay 8')
      const master = 'fixture-batch-lock-120'
      await ipc(p, 'security_configure', { enabled: true, password: master, idleMinutes: 15 })
      review = await ipc(p, 'batch_preview', { request: request(targets) })
      await ipc(p, 'batch_start', { token: review.token })
      await eventually(
        async () => (await b.cmd('batchStats')).active === 1,
        'locked-run fixture started',
      )
      await ipc(p, 'security_lock')
      const lock = p.getByRole('dialog', { name: 'TideTerm 已锁定' })
      await lock.waitFor()
      await lock.getByLabel('主密码').fill(master)
      await lock.getByRole('button', { name: '解锁', exact: true }).click()
      await lock.waitFor({ state: 'hidden' })
      run = await finished(p)
      assert.equal(run.rows[0].phase, 'unknown')
      assert.equal((await b.cmd('batchStats')).requests.length, 1)
      console.log(
        'T258/T259 two distinct SSH endpoints, identity change refusal, secret output redaction, disconnect isolation, read-only and lock cancellation OK',
      )
    }),
  ),
)
