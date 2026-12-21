import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, ipc, eventually, back } from './ops.mjs'

const a = 'History monitor A',
  b = 'History monitor B'
const query = (p, profiles = []) =>
  ipc(p, 'monitor_archive_query', { profiles, from: Date.now() - 86400000, to: Date.now() })
await fixture(async (env) => {
  let directory, firstId, alertId
  await env.cmd('native')
  await desktop(
    async function monitoringHistory(p, root) {
      directory = root
      await login(p, env, 'password', true, false, true, a, false, 'Fixture group A')
      await login(p, env, 'password', false, false, true, b, false, 'Fixture group B')
      const profiles = await ipc(p, 'profiles')
      firstId = profiles.find((r) => r.name === a).id
      await center(p, '项目管理')
      await click(p, '新建项目')
      await p.getByLabel('项目名称').fill('Fixture monitor project')
      await p.getByLabel('选择 ' + a, { exact: true }).check()
      await click(p, '保存项目')
      await back(p)
      await center(p, '综合监控')
      const dashboard = p.locator('.monitor-dashboard')
      await dashboard.getByText('采样与告警设置', { exact: true }).click()
      await dashboard.getByLabel('基础采样间隔').selectOption('5')
      await dashboard.getByLabel('内存使用率', { exact: true }).fill('10')
      await click(p, '保存监控设置')
      await dashboard.getByText('监控设置已保存。').waitFor()
      await p.getByLabel('选择监控 ' + a, { exact: true }).check()
      await p.getByLabel('选择监控 ' + b, { exact: true }).check()
      await click(p, '开始监控')
      const history = await eventually(
        async () => {
          const data = await query(p)
          return data.points.length >= 2 && data.alerts.length >= 2 ? data : false
        },
        'numeric history and threshold alerts',
        22000,
      )
      assert.equal(new Set(history.points.map((r) => r.profileId)).size, 2)
      assert.ok(history.points.every((r) => typeof r.point.memory === 'number'))
      const first = (await query(p, [firstId])).alerts.find((r) => r.alert.kind === 'memory')
      assert.ok(first)
      alertId = first.alert.id
      await click(p, '停止综合监控')
      await dashboard.getByText('已停止', { exact: true }).first().waitFor()
      const archive = p.locator('.monitor-archive')
      await archive.locator('summary').click()
      await archive.getByText('历史异常排行', { exact: true }).waitFor()
      await archive.getByLabel('监控历史分组').selectOption('Fixture group A')
      await eventually(
        async () =>
          (await archive.locator('.archive-table').first().innerText()).includes(a) &&
          !(await archive.locator('.archive-table').first().innerText()).includes(b),
        'group filter',
      )
      await archive.getByLabel('监控历史分组').selectOption('')
      const projects = await ipc(p, 'ops_list')
      const project = projects.find((r) => r.name === 'Fixture monitor project')
      await archive.getByLabel('监控历史项目').selectOption(project.id)
      await eventually(
        async () =>
          (await archive.locator('.archive-table').first().innerText()).includes(a) &&
          !(await archive.locator('.archive-table').first().innerText()).includes(b),
        'project filter',
      )
      await archive.locator('canvas').waitFor()
      await archive.getByRole('button', { name: '确认告警', exact: true }).first().click()
      await eventually(
        async () => (await query(p, [firstId])).alerts.some((r) => r.acknowledged),
        'persisted acknowledgment',
      )
      alertId = (await query(p, [firstId])).alerts.find((r) => r.acknowledged).alert.id
      await archive.getByRole('button', { name: '导出 CSV' }).click()
      await eventually(() => existsSync(join(root, 'fixture-monitor-history.csv')), 'CSV')
      assert.match(readFileSync(join(root, 'fixture-monitor-history.csv'), 'utf8'), /alert,/)
      await archive.getByRole('button', { name: '导出 JSON' }).click()
      await eventually(() => existsSync(join(root, 'fixture-monitor-history.json')), 'JSON')
      assert.ok(
        JSON.parse(readFileSync(join(root, 'fixture-monitor-history.json'), 'utf8')).points.every(
          (r) => r.profileId === firstId,
        ),
      )
      const db = new DatabaseSync(join(root, 'tideterm.db'))
      try {
        const record = db
          .prepare("select body from monitor_archive where kind='point' limit 1")
          .get()
        assert.ok(!Buffer.from(record.body).includes(Buffer.from('memory')))
        // Synthetic payload sizes exercise budget accounting without writing megabytes of fake secrets.
        const at = Date.now() - 3600000
        const insert = db.prepare(
          'INSERT INTO monitor_archive(id,profile,kind,at,bytes,body) VALUES(?,?,?,?,?,?)',
        )
        insert.run(
          'fixture-old',
          firstId,
          'point',
          Date.now() - 3 * 86400000,
          100,
          Buffer.from('old'),
        )
        for (let i = 0; i < 10; i++)
          insert.run(
            'fixture-budget-' + i,
            firstId,
            'point',
            at + i,
            1048576,
            Buffer.from('budget'),
          )
        const saved = await ipc(p, 'monitor_archive_settings', {
          save: { enabled: true, days: 1, budgetMib: 8 },
        })
        assert.ok(saved.bytes <= 8 * 1048576)
        assert.equal(
          db.prepare("select count(*) n from monitor_archive where id='fixture-old'").get().n,
          0,
        )
        // Remove synthetic rows whose bodies are deliberately not encoded records.
        db.exec("DELETE FROM monitor_archive WHERE id LIKE 'fixture-budget-%'")
        const stats = await ipc(p, 'monitor_archive_settings', {
          save: { enabled: false, days: 1, budgetMib: 8 },
        })
        assert.ok(stats.records >= 4)
        assert.equal(stats.policy.enabled, false)
        assert.equal(stats.policy.days, 1)
      } finally {
        db.close()
      }
      console.log(
        'T261 numeric encrypted history, project/group filter, trend, ranking, alert ack, CSV/JSON, retention and budget verified',
      )
    },
    { graceful: true },
  )
  await desktop(
    async function monitorHistoryReopen(p) {
      await output(p, '中文回显')
      const settings = await ipc(p, 'monitor_archive_settings', { save: null })
      assert.equal(settings.policy.enabled, false)
      assert.equal(settings.policy.budgetMib, 8)
      const data = await query(p, [firstId])
      assert.ok(data.points.length)
      assert.ok(data.alerts.some((row) => row.alert.id === alertId && row.acknowledged))
      assert.equal((await ipc(p, 'monitor_status')).run, null)
      console.log('T261 monitoring retention settings, samples and acknowledgement survive restart')
    },
    { directory, graceful: true },
  )
})
