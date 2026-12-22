import assert from 'node:assert/strict'
import { join } from 'node:path'
import { existsSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { desktop } from './desktop.mjs'
import { login } from './fixture.mjs'
import { back, center, click, eventually, ipc } from './ops.mjs'
import {
  approve,
  bindings,
  control,
  digest,
  finished,
  fixtures,
  gate,
  readStatus,
  remoteFile,
  save,
  start,
  step,
  template,
} from './deploy.mjs'

const secret = {
  name: 'SECRET',
  label: 'Runtime secret',
  kind: 'secret',
  default: '',
  choices: [],
  required: true,
}
const old = 'fixture previous artifact'
const fresh = 'fixture release artifact'
const policy = {
  restoreArtifact: true,
  removeNewArtifact: true,
  script: 'printf fixture-rollback',
  timeoutSeconds: 15,
  checkHealth: false,
}
const changeTemporarily = (path, data) => {
  const info = statSync(path),
    before = readFileSync(path)
  writeFileSync(path, data)
  return () => {
    writeFileSync(path, before)
    utimesSync(path, info.atime, info.mtime)
  }
}
const request = (run, targets, checkedUnknown = false, values = {}) => ({
  request: { run, targets, checkedUnknown, values, keepOutput: true },
})
const rollbackPreview = (p, run, targets, checkedUnknown = false, values = {}) =>
  ipc(p, 'deploy_rollback_preview', request(run, targets, checkedUnknown, values))
async function beginRollback(p, run, targets, checkedUnknown = false, values = {}) {
  const r = await rollbackPreview(p, run, targets, checkedUnknown, values)
  await ipc(p, 'deploy_start', { token: r.token })
  return r
}

await fixtures(2, ([a, b]) =>
  desktop(
    async function deploymentRollback(p, root) {
      const pathA = remoteFile(a, 'deploy-app/app.tar.gz'),
        pathB = remoteFile(b, 'deploy-app/app.tar.gz')
      const artifact = join(root, 'rollback-package.tar.gz')
      writeFileSync(pathA, old)
      writeFileSync(artifact, fresh)
      await a.cmd('deployOriginal deploy-app/app.tar.gz')
      await login(p, a, 'password', true, false, true, 'Rollback A')
      await login(p, b, 'password', true, false, true, 'Rollback B')
      const targets = await bindings(p)
      const t = await save(
        p,
        template(targets, {
          name: 'Original release rollback fixture',
          parameters: [secret],
          steps: [
            {
              name: 'Apply',
              beforePublish: false,
              confirmBefore: false,
              body: 'printf fixture-after',
              timeoutSeconds: 10,
            },
          ],
          rollback: policy,
          approvePublish: false,
          schedule: { concurrency: 2, batchSize: 2, timeoutSeconds: 25, stopOnFailure: false },
        }),
      )
      await b.cmd('deployFault script unknown')
      const release = await start(p, t, targets, artifact, { SECRET: 'fixture-deploy-secret' })
      await approve(p, await gate(p, 'batchApproval'))
      const source = await finished(p, release.token)
      assert.equal(source.rows[0].phase, 'succeeded')
      assert.equal(source.rows[1].phase, 'unknown')
      assert.equal(readFileSync(pathA, 'utf8'), fresh)
      assert.equal(readFileSync(pathB, 'utf8'), fresh)
      const backup = remoteFile(a, source.rows[0].paths.backup)
      assert.equal(readFileSync(backup, 'utf8'), old)
      // The historical revision remains recoverable after the template is archived.
      await ipc(p, 'deploy_template_archive', { id: t.id, rev: t.rev })
      await assert.rejects(
        rollbackPreview(p, release.token, [targets[1]], false, { SECRET: 'fixture-deploy-secret' }),
        /checkUnknown/,
      )

      renameSync(backup, backup + '.hold')
      await assert.rejects(
        rollbackPreview(p, release.token, [targets[0]], false, { SECRET: 'fixture-deploy-secret' }),
        /backupChanged/,
      )
      renameSync(backup + '.hold', backup)
      let undo = changeTemporarily(pathA, 'newer deployment')
      await assert.rejects(
        rollbackPreview(p, release.token, [targets[0]], false, { SECRET: 'fixture-deploy-secret' }),
        /changed/,
      )
      undo()

      const values = { SECRET: 'fixture-deploy-secret' }
      let review = await beginRollback(p, release.token, [targets[0]], false, values)
      let confirm = await gate(p, 'rollbackApproval')
      await control(p, confirm, 'cancelPending')
      let result = await finished(p, review.token)
      assert.equal(readFileSync(pathA, 'utf8'), fresh)
      assert.equal(step(result, 0, 'rollbackArtifact').phase, 'skipped')

      review = await beginRollback(p, release.token, [targets[0]], false, values)
      confirm = await gate(p, 'rollbackApproval')
      undo = changeTemporarily(backup, 'tampered backup at gate')
      await approve(p, confirm)
      result = await finished(p, review.token)
      assert.equal(step(result, 0, 'rollbackArtifact').reason, 'backupChanged')
      assert.equal(readFileSync(pathA, 'utf8'), fresh)
      undo()

      const calls = (await a.cmd('deployStats')).requests.length
      // Normal history -> explicit host selection -> preview -> manual commit.
      await center(p, '自动化部署')
      await click(p, '部署历史')
      await p.getByLabel('筛选部署历史').fill('Original release rollback fixture')
      const row = p
        .locator('.deploy-history tbody tr')
        .filter({ hasText: 'Original release rollback fixture' })
        .filter({ hasNotText: '回滚记录' })
      await row.getByRole('button', { name: '查看部署记录' }).click()
      await click(p, '发起回滚')
      assert.ok(await p.getByRole('button', { name: '预览回滚', exact: true }).isDisabled())
      await p.getByLabel('回滚目标 Rollback A').check()
      await p.getByLabel('Runtime secret (SECRET)').fill(values.SECRET)
      await click(p, '预览回滚')
      await p.getByRole('heading', { name: /回滚执行预览/ }).waitFor()
      const shown = await p.locator('.deployment').innerText()
      assert.ok(shown.includes(digest(old)))
      assert.ok(shown.includes(digest(fresh)))
      assert.ok(shown.includes('核验备份并恢复原发布文件'))
      assert.ok(!shown.includes(values.SECRET))
      assert.equal(
        (await a.cmd('deployStats')).requests.length,
        calls,
        'rollback preview performs only SFTP reads',
      )
      await click(p, '确认并开始回滚预检')
      confirm = await gate(p, 'rollbackApproval')
      assert.equal(confirm.rows.length, 1)
      assert.equal(confirm.header.parent, release.token)
      await click(p, '确认继续本批回滚')
      result = await finished(p, confirm.header.run)
      assert.equal(result.rows[0].phase, 'succeeded')
      assert.equal(result.rows[0].facts.published.sha256, digest(old))
      assert.deepEqual(
        [
          result.rows[0].facts.published.mode,
          result.rows[0].facts.published.uid,
          result.rows[0].facts.published.gid,
        ],
        [0o640, 1201, 1202],
      )
      assert.equal(readFileSync(pathA, 'utf8'), old)
      assert.equal(readFileSync(backup, 'utf8'), old)
      assert.equal(readFileSync(pathB, 'utf8'), fresh)
      assert.equal(step(result, 0, 'rollbackScript').output, null)
      await assert.rejects(
        rollbackPreview(p, release.token, [targets[0]], false, values),
        /changed/,
      )
      console.log(
        'T269 archived source revision, exact host scope, verified backup/current, preview-only reads, pre-gate cancellation, tamper refusal, atomic restore and script parameters OK',
      )

      await b.cmd('deployReset')
      review = await beginRollback(p, release.token, [targets[1]], true, values)
      assert.equal(review.targets[0].recovery.action, 'remove')
      confirm = await gate(p, 'rollbackApproval')
      undo = changeTemporarily(pathB, 'changed before remove')
      await approve(p, confirm)
      result = await finished(p, review.token)
      assert.equal(step(result, 0, 'rollbackArtifact').reason, 'changed')
      assert.equal(readFileSync(pathB, 'utf8'), 'changed before remove')
      undo()
      review = await beginRollback(p, release.token, [targets[1]], true, values)
      await approve(p, await gate(p, 'rollbackApproval'))
      result = await finished(p, review.token)
      assert.equal(result.rows[0].phase, 'succeeded')
      assert.equal(result.rows[0].facts.removed, true)
      assert.equal(existsSync(pathB), false)
      assert.equal(
        (await b.cmd('deployStats')).requests.filter((r) => r.kind === 'rollback').length,
        1,
      )

      const protectedTemplate = await save(
        p,
        template([targets[1]], {
          artifactName: 'new-protected.tar.gz',
          approvePublish: false,
          rollback: { ...policy, removeNewArtifact: false, script: '' },
        }),
      )
      const protectedRun = await start(p, protectedTemplate, [targets[1]], artifact)
      await approve(p, await gate(p, 'batchApproval'))
      await finished(p, protectedRun.token)
      await assert.rejects(rollbackPreview(p, protectedRun.token, [targets[1]]), /rollbackPolicy/)
      assert.equal(readFileSync(remoteFile(b, 'deploy-app/new-protected.tar.gz'), 'utf8'), fresh)
      console.log(
        'T269 explicit first-release removal policy, unknown-state acknowledgement, changed-current guard, verified removal OK',
      )

      // Simulate an atomic rename which changed the file but lost its status.
      const uncertain = await save(
        p,
        template([targets[0]], {
          approvePublish: false,
          health: [
            {
              check: { kind: 'port', port: 8080 },
              timeoutSeconds: 5,
              attempts: 1,
              intervalSeconds: 1,
            },
          ],
          rollback: { ...policy, script: '', checkHealth: true },
        }),
      )
      await a.cmd('deployRenameUnknown')
      const uncertainRun = await start(p, uncertain, [targets[0]], artifact)
      await approve(p, await gate(p, 'batchApproval'))
      const lost = await finished(p, uncertainRun.token)
      assert.equal(step(lost, 0, 'publish').phase, 'unknown')
      assert.equal(lost.rows[0].facts.published, null)
      assert.equal(readFileSync(pathA, 'utf8'), fresh)
      await a.cmd('deployRenameNormal')
      await assert.rejects(rollbackPreview(p, uncertainRun.token, [targets[0]]), /checkUnknown/)
      review = await beginRollback(p, uncertainRun.token, [targets[0]], true)
      assert.equal(review.targets[0].recovery.action, 'restore')
      assert.equal(review.targets[0].recovery.current.sha256, digest(fresh))
      await approve(p, await gate(p, 'rollbackApproval'))
      result = await finished(p, review.token)
      assert.equal(result.rows[0].phase, 'succeeded')
      assert.equal(step(result, 0, 'health').phase, 'succeeded')
      assert.equal(readFileSync(pathA, 'utf8'), old)

      // A script-only rollback uses the original revision and still requires approval.
      const scriptOnly = await save(
        p,
        template([targets[1]], {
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
          rollback: policy,
        }),
      )
      const scriptRelease = await start(p, scriptOnly, [targets[1]])
      await approve(p, await gate(p, 'batchApproval'))
      await finished(p, scriptRelease.token)
      review = await beginRollback(p, scriptRelease.token, [targets[1]])
      assert.equal(review.targets[0].recovery.action, 'scriptOnly')
      assert.equal(
        review.stages.some((s) => s.kind === 'rollbackArtifact'),
        false,
      )
      confirm = await gate(p, 'rollbackApproval')
      await b.cmd('deployDelay 3')
      await approve(p, confirm)
      await eventually(
        async () =>
          (await b.cmd('deployStats')).requests.some((r) => r.kind === 'rollback' && !r.ended),
        'rollback script issued',
      )
      await b.cmd('drop')
      result = await finished(p, review.token)
      assert.equal(result.rows[0].phase, 'unknown')
      const report = await ipc(p, 'deploy_history_read', { run: review.token })
      assert.equal(report.header.parent, scriptRelease.token)
      assert.equal(report.rows[0].phase, 'unknown')
      console.log(
        'T269 lost publish acknowledgement reconciled by hashes, optional post-rollback health, script-only rollback and post-send disconnect retained as unknown',
      )
    },
    { graceful: true },
  ),
)
