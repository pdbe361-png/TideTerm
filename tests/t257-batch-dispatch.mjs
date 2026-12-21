import assert from 'node:assert/strict'
import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, ipc, eventually } from './ops.mjs'

await fixture((env) =>
  desktop(async function multiServerDispatch(p) {
    for (let i = 0; i < 5; i++)
      await login(p, env, 'password', i === 0, false, true, 'Batch node ' + (i + 1))
    await env.cmd('batchDelay 1.25')
    await center(p, '批量运维')
    await click(p, '选中结果')
    await p.getByLabel('任务名称', { exact: true }).fill('Parallel fixture')
    await p.getByLabel('任务脚本').fill('printf fixture')
    await p.getByLabel('同时执行上限').fill('2')
    await p.getByLabel('每批目标').fill('2')
    await click(p, '预览批量任务')
    assert.equal((await env.cmd('batchStats')).requests.length, 0)
    await click(p, '确认开始批量任务')
    await eventually(
      async () => (await env.cmd('batchStats')).active === 2,
      'two independent active exec channels',
    )
    await click(p, '暂停排队')
    await eventually(async () => {
      const run = await ipc(p, 'batch_status')
      return run.paused && run.rows.filter((r) => r.phase === 'succeeded').length === 2
    }, 'active wave drained while paused')
    assert.equal((await env.cmd('batchStats')).requests.length, 2)
    await click(p, '关闭运维中心')
    await center(p, '批量运维')
    await click(p, '恢复排队')
    const run = await eventually(
      async () => {
        const snapshot = await ipc(p, 'batch_status')
        return snapshot?.endedAt ? snapshot : false
      },
      'all five targets finished',
      30000,
    )
    assert.equal(run.rows.length, 5)
    assert.ok(run.rows.every((r) => r.phase === 'succeeded' && r.exitCode === 0 && r.elapsedMs > 0))
    const stats = await env.cmd('batchStats')
    assert.equal(stats.requests.length, 5)
    assert.equal(stats.peak, 2)
    const waves = stats.requests
    for (let i = 2; i < waves.length; i += 2)
      assert.ok(
        waves[i].started + 0.1 >= Math.max(waves[i - 1].ended, waves[i - 2].ended),
        'next wave waits for previous wave',
      )
    for (const row of run.rows) {
      const out = await ipc(p, 'batch_output', { run: run.run, profileId: row.target.profileId })
      assert.equal(out.stdout, 'batch fixture OK')
      assert.equal(out.stderr, 'batch stderr sample')
    }
    await assert.rejects(ipc(p, 'batch_start', { token: run.run }), /stale/)
    assert.equal((await env.cmd('batchStats')).requests.length, 5)
    console.log(
      'T257 five authenticated hosts, two lanes, wave boundaries, pause/resume across view, per-host exit code and output, single-use preview OK',
    )
  }),
)
