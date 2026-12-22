import assert from 'node:assert/strict'
import { join } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output } from './desktop.mjs'
import { login } from './fixture.mjs'
import { center, click, eventually, ipc } from './ops.mjs'
import {
  approve,
  bindings,
  digest,
  finished,
  fixtures,
  gate,
  remoteFile,
  save,
  start,
  template,
} from './deploy.mjs'

const health = [
  { kind: 'http', url: 'http://127.0.0.1:8080/health', status: 204 },
  { kind: 'port', port: 8080 },
  { kind: 'process', name: 'fixture.app' },
  { kind: 'docker', name: 'fixture-app' },
  { kind: 'service', unit: 'fixture.service' },
].map((check) => ({ check, timeoutSeconds: 5, attempts: 2, intervalSeconds: 1 }))
await fixtures(2, async ([a, b]) => {
  let directory, id
  await desktop(
    async function deploymentHealthAndReport(p, root) {
      directory = root
      for (const [i, env] of [a, b].entries()) {
        writeFileSync(remoteFile(env, 'deploy-app/app.tar.gz'), 'fixture last release')
        await login(p, env, 'password', true, false, true, 'Health node ' + (i + 1))
      }
      const artifact = join(root, 'artifact.tar.gz')
      writeFileSync(artifact, 'fixture next release')
      const targets = await bindings(p)
      const t = await save(
        p,
        template(targets, {
          name: '=Fixture rollout',
          approvePublish: false,
          health,
          parameters: [
            {
              name: 'SECRET',
              label: 'Fixture secret',
              kind: 'secret',
              default: '',
              choices: [],
              required: true,
            },
          ],
          steps: [
            {
              name: 'Apply',
              beforePublish: false,
              confirmBefore: false,
              body: 'printf fixture-after',
              timeoutSeconds: 10,
            },
          ],
          schedule: { concurrency: 2, batchSize: 2, timeoutSeconds: 30, stopOnFailure: false },
        }),
      )
      await a.cmd('deployFault health-http once')
      await b.cmd('deployFault health-port fail')
      const review = await start(p, t, targets, artifact, { SECRET: 'fixture-deploy-secret' })
      id = review.token
      await approve(p, await gate(p, 'batchApproval'))
      const run = await finished(p, id)
      assert.equal(run.rows[0].phase, 'succeeded')
      assert.equal(run.rows[1].phase, 'failed')
      const getHealth = (row, index) =>
        run.rows[row].steps[
          run.header.stages.findIndex((s) => s.kind === 'health' && s.index === index)
        ]
      assert.equal(getHealth(0, 0).attempts, 2)
      assert.equal(getHealth(1, 1).attempts, 2)
      assert.equal(getHealth(1, 1).reason, 'health')
      assert.ok([2, 3, 4].every((i) => getHealth(1, i).phase === 'skipped'))
      assert.ok([0, 1, 2, 3, 4].every((i) => getHealth(0, i).phase === 'succeeded'))
      for (const env of [a, b]) {
        assert.equal(
          readFileSync(remoteFile(env, 'deploy-app/app.tar.gz'), 'utf8'),
          'fixture next release',
        )
      }
      assert.deepEqual(
        (await a.cmd('deployStats')).requests.map((r) => r.kind),
        [
          'preflight',
          'script',
          'health-http',
          'health-http',
          'health-port',
          'health-process',
          'health-docker',
          'health-service',
        ],
      )
      assert.deepEqual(
        (await b.cmd('deployStats')).requests.map((r) => r.kind),
        ['preflight', 'script', 'health-http', 'health-port', 'health-port'],
      )
      assert.equal(
        run.rows[0].steps[run.header.stages.findIndex((s) => s.name === 'Apply')].output,
        null,
      )
      assert.ok(!JSON.stringify(run).includes('fixture-deploy-secret'))
      const summary = (await ipc(p, 'deploy_history_list')).find((r) => r.run === id)
      assert.equal(summary.counts.succeeded, 1)
      assert.equal(summary.counts.failed, 1)
      assert.equal(summary.targets.length, 2)
      const db = new DatabaseSync(join(root, 'tideterm.db'), { readOnly: true })
      try {
        const cells = db.prepare('select body from deploy_rows where run=?').all(id)
        assert.equal(cells.length, 2)
        for (const cell of cells) {
          assert.ok(!Buffer.from(cell.body).includes(Buffer.from('fixture health OK')))
          assert.ok(!Buffer.from(cell.body).includes(Buffer.from('Health node')))
        }
      } finally {
        db.close()
      }
      await center(p, '自动化部署')
      await click(p, '部署历史')
      await p.getByLabel('筛选部署历史').fill('Health node 2')
      await p.getByLabel('历史结果筛选').selectOption('failed')
      await click(p, '查看部署记录')
      await p.getByRole('region', { name: '部署执行结果' }).waitFor()
      await p.locator('.deploy-target-result').first().locator('summary').click()
      assert.ok((await p.locator('.deploy-results').innerText()).includes('fixture health OK'))
      await click(p, '导出 JSON')
      const jsonPath = join(root, 'fixture-deployment-report.json')
      await eventually(() => existsSync(jsonPath), 'JSON report')
      const report = JSON.parse(readFileSync(jsonPath, 'utf8'))
      assert.equal(report.counts.failed, 1)
      assert.equal(report.artifact.sha256, digest('fixture next release'))
      assert.ok(report.rows.every((r) => r.wave === 1))
      assert.ok(report.rows.every((r) => r.steps.every((s) => s.output === null)))
      await p.getByLabel('导出已保存的脱敏输出').check()
      await click(p, '导出 CSV')
      const csvPath = join(root, 'fixture-deployment-report.csv')
      await eventually(() => existsSync(csvPath), 'CSV report')
      const csv = readFileSync(csvPath, 'utf8')
      assert.ok(csv.includes('"\'=Fixture rollout"'))
      assert.ok(csv.includes('fixture health OK'))
      assert.ok(csv.includes(digest('fixture last release')))
      assert.ok(!csv.includes('fixture-deploy-secret'))
      console.log(
        'T268 five health checks, bounded retry, per-host failure isolation, no automatic rollback, encrypted history/search and JSON/CSV output export OK',
      )
    },
    { graceful: true },
  )
  await desktop(
    async function deploymentHistoryRestart(p) {
      await output(p, '中文回显')
      await center(p, '自动化部署')
      await click(p, '部署历史')
      await p.getByLabel('筛选部署历史').fill('fixture-release-v1')
      await click(p, '查看部署记录')
      await p.getByRole('region', { name: '部署执行结果' }).waitFor()
      const stored = await ipc(p, 'deploy_history_read', { run: id })
      assert.equal(stored.rows.length, 2)
      assert.equal(stored.header.counts.failed, 1)
      assert.equal(stored.rows[0].facts.published.sha256, digest('fixture next release'))
      assert.equal(await ipc(p, 'deploy_status'), null)
      console.log('T268 history, chosen release and proofs retained across restart')
    },
    { directory, graceful: true },
  )
})
