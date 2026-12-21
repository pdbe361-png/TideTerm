import assert from 'node:assert/strict'
import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, ipc, eventually } from './ops.mjs'

const snapshot = (p) => ipc(p, 'batch_status')
async function ended(p) {
  return eventually(
    async () => {
      const result = await snapshot(p)
      return result?.endedAt ? result : false
    },
    'batch ended',
    30000,
  )
}
async function start(p) {
  await click(p, '预览批量任务')
  await click(p, '确认开始批量任务')
}
await fixture((env) =>
  desktop(async function batchUncertainAndRetry(p) {
    for (let i = 0; i < 3; i++)
      await login(p, env, 'password', i === 0, false, true, 'Guard node ' + (i + 1))
    await env.cmd('batchFault 1 fail')
    await center(p, '批量运维')
    await click(p, '选中结果')
    await p.getByLabel('任务名称', { exact: true }).fill('Guard fixture')
    await p.getByLabel('任务脚本').fill('printf fixture')
    await p.getByLabel('同时执行上限').fill('1')
    await p.getByLabel('每批目标').fill('1')
    await start(p)
    let run = await ended(p)
    assert.deepEqual(
      run.rows.map((r) => r.phase),
      ['failed', 'skipped', 'skipped'],
    )
    assert.equal(run.rows[0].exitCode, 7)
    assert.equal((await env.cmd('batchStats')).requests.length, 1)
    await env.cmd('batchReset')
    await env.cmd('batchFault 1 unknown')
    await click(p, '重试失败及未执行项')
    await start(p)
    run = await ended(p)
    assert.deepEqual(
      run.rows.map((r) => r.phase),
      ['unknown', 'skipped', 'skipped'],
    )
    assert.equal(run.rows[0].exitCode, null)
    assert.equal(await p.getByRole('button', { name: '重新预览状态未知项' }).isDisabled(), true)
    await env.cmd('batchReset')
    await p.getByLabel('已核查状态未知目标的远端结果').check()
    await click(p, '重新预览状态未知项')
    await start(p)
    run = await ended(p)
    assert.deepEqual(
      run.rows.map((r) => r.phase),
      ['succeeded'],
    )
    assert.equal((await env.cmd('batchStats')).requests.length, 1)
    await click(p, '配置批量任务')
    await click(p, '选中结果')
    await env.cmd('batchReset')
    await env.cmd('batchFault 1 timeout')
    await p.getByLabel('每目标超时（秒）').fill('5')
    await start(p)
    run = await ended(p)
    assert.equal(run.rows[0].phase, 'unknown')
    assert.equal(run.rows[0].reason, 'timeout')
    assert.ok(run.rows.slice(1).every((r) => r.phase === 'skipped'))
    await click(p, '配置批量任务')
    await env.cmd('batchReset')
    await env.cmd('batchDelay 8')
    await p.getByLabel('每目标超时（秒）').fill('30')
    await start(p)
    await eventually(
      async () => (await env.cmd('batchStats')).active === 1,
      'active cancellable batch',
    )
    await click(p, '取消全部任务')
    await click(p, '确认取消全部任务')
    run = await ended(p)
    assert.equal(run.rows[0].phase, 'unknown')
    assert.ok(run.rows.slice(1).every((r) => r.phase === 'cancelled'))
    assert.equal((await env.cmd('batchStats')).requests.length, 1)
    console.log(
      'T258 failure stop, exact failed subset retry, absent exit status, explicit unknown acknowledgement, timeout/cancel uncertainty and no automatic replay OK',
    )
  }),
)
