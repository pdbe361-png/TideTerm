import assert from 'node:assert/strict'
import { once } from 'node:events'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, ipc, eventually } from './ops.mjs'

await fixture(async (env) => {
  let directory, interrupted
  await desktop(async function interruptedBatch(p, root, app, markStopping) {
    directory = root
    await login(p, env, 'password', true, false, true, 'Interrupted fixture A')
    await login(p, env, 'password', false, false, true, 'Interrupted fixture B')
    await env.cmd('batchDelay 15')
    await center(p, '批量运维')
    await click(p, '选中结果')
    await p.getByLabel('任务名称', { exact: true }).fill('Interrupted fixture job')
    await p.getByLabel('任务脚本').fill('printf fixture')
    await p.getByLabel('同时执行上限').fill('1')
    await p.getByLabel('每批目标').fill('1')
    await click(p, '预览批量任务')
    await click(p, '确认开始批量任务')
    const running = await eventually(async () => {
      const status = await ipc(p, 'batch_status')
      return (await env.cmd('batchStats')).requests.length === 1 &&
        status?.rows.some((row) => row.phase === 'running')
        ? status
        : false
    }, 'first execution started')
    interrupted = running.run
    assert.equal(running.rows.filter((row) => row.phase === 'pending').length, 1)
    markStopping()
    const stopped = once(app, 'exit')
    app.kill()
    await stopped
  })
  await desktop(
    async function recoveredBatch(p) {
      await output(p, '中文回显')
      const row = (await ipc(p, 'batch_history_list')).find((item) => item.run === interrupted)
      assert.ok(row?.interrupted)
      assert.equal(row.unknown, 1)
      assert.equal(row.notRun, 1)
      const detail = await ipc(p, 'batch_history_read', { run: interrupted })
      assert.ok(detail.endedAt)
      assert.deepEqual(detail.rows.map((r) => r.phase).sort(), ['notStarted', 'unknown'])
      assert.equal(await ipc(p, 'batch_status'), null)
      assert.equal((await env.cmd('batchStats')).requests.length, 1)
      await center(p, '批量运维')
      await click(p, '批量任务历史')
      await p.getByText('上次执行中断', { exact: true }).waitFor()
      console.log(
        'T260 abrupt isolated process termination retains a running request as unknown, pending as not started, and performs no automatic rerun',
      )
    },
    { directory, graceful: true },
  )
})
