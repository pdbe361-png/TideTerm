import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, ipc, eventually } from './ops.mjs'

await fixture(async (env) => {
  let root, firstRun
  await desktop(
    async function durableBatchHistory(p, dir) {
      root = dir
      await login(p, env, 'password', true, false, true, 'History fixture A')
      await login(p, env, 'password', false, false, true, 'History fixture B')
      await env.cmd('batchFault 2 fail')
      await center(p, '批量运维')
      await click(p, '选中结果')
      await p.getByLabel('任务名称', { exact: true }).fill('History fixture task')
      await p.getByLabel('任务脚本').fill('printf fixture')
      await p.getByLabel('保存脱敏输出到任务历史').check()
      await click(p, '预览批量任务')
      await click(p, '确认开始批量任务')
      const run = await eventually(
        async () => {
          const r = await ipc(p, 'batch_status')
          return r?.endedAt ? r : false
        },
        'history fixture completed',
        25000,
      )
      firstRun = run.run
      const history = await eventually(async () => {
        const rows = await ipc(p, 'batch_history_list')
        return rows[0]?.endedAt ? rows[0] : false
      }, 'durable history end')
      assert.equal(history.succeeded, 1)
      assert.equal(history.failed, 1)
      assert.equal(history.hasOutput, true)
      const persisted = await ipc(p, 'batch_history_output', {
        run: firstRun,
        profileId: run.rows[0].target.profileId,
      })
      assert.equal(persisted.stdout, 'batch fixture OK')
      const db = new DatabaseSync(join(dir, 'tideterm.db'), { readOnly: true })
      try {
        const row = db.prepare('select body from batch_history where run=?').get(firstRun)
        assert.ok(row.body.length > 0)
        assert.ok(!Buffer.from(row.body).includes(Buffer.from('batch fixture OK')))
      } finally {
        db.close()
      }
      await click(p, '批量任务历史')
      await p.getByLabel('筛选历史任务').fill('History fixture B')
      await p.getByLabel('历史结果筛选').selectOption('failed')
      await p.getByLabel('选择历史 History fixture task').check()
      await p.getByText('导出已保存的脱敏输出', { exact: false }).click()
      await click(p, '导出 CSV')
      await eventually(async () => existsSync(join(dir, 'fixture-batch-results.csv')), 'CSV export')
      assert.match(readFileSync(join(dir, 'fixture-batch-results.csv'), 'utf8'), /batch fixture OK/)
      await click(p, '导出 JSON')
      await eventually(
        async () => existsSync(join(dir, 'fixture-batch-results.json')),
        'JSON export',
      )
      assert.equal(
        JSON.parse(readFileSync(join(dir, 'fixture-batch-results.json'), 'utf8')).length,
        2,
      )
      await click(p, '查看历史任务')
      await p.getByRole('region', { name: '批量执行结果' }).waitFor()
      await click(p, '重试失败及未执行项')
      await env.cmd('batchReset')
      await click(p, '预览批量任务')
      await click(p, '确认开始批量任务')
      const retry = await eventually(
        async () => {
          const r = await ipc(p, 'batch_status')
          return r?.run !== firstRun && r.endedAt ? r : false
        },
        'historical retry completed',
        20000,
      )
      assert.equal(retry.rows.length, 1)
      assert.equal(retry.rows[0].phase, 'succeeded')
      assert.equal((await env.cmd('batchStats')).requests.length, 1)
      console.log(
        'T260 encrypted history, target/status search, CSV/JSON export, original-template failed-only repreview OK',
      )
    },
    { graceful: true },
  )
  await desktop(
    async function historyReopen(p) {
      await output(p, '中文回显')
      await center(p, '批量运维')
      await click(p, '批量任务历史')
      const history = await ipc(p, 'batch_history_list')
      assert.ok(history.some((r) => r.run === firstRun && r.failed === 1))
      assert.equal(history.length, 2)
      await p.getByLabel('历史结果筛选').selectOption('failed')
      await click(p, '查看历史任务')
      await p.getByRole('region', { name: '批量执行结果' }).waitFor()
      console.log(
        'T260 completed history retained after application restart without automatic execution',
      )
    },
    { directory: root, graceful: true },
  )
})
