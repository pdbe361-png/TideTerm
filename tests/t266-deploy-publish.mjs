import assert from 'node:assert/strict'
import { join } from 'node:path'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { desktop } from './desktop.mjs'
import { login } from './fixture.mjs'
import { center, click, ipc } from './ops.mjs'
import {
  approve,
  bindings,
  digest,
  finished,
  fixtures,
  gate,
  preview,
  remoteFile,
  save,
  start,
  step,
  template,
} from './deploy.mjs'

const before = 'fixture original release\n'
const after = 'fixture artifact v1\n'.repeat(65536)
await fixtures(1, ([env]) =>
  desktop(async function deployFilePublication(p, root) {
    const destination = remoteFile(env, 'deploy-app/app.tar.gz')
    const artifact = join(root, 'build.tar.gz')
    writeFileSync(destination, before)
    writeFileSync(artifact, after)
    await env.cmd('deployOriginal deploy-app/app.tar.gz')
    await login(p, env, 'password', true, false, true, 'Publish fixture')
    const targets = await bindings(p)
    const t = await save(
      p,
      template(targets, {
        preflight: {
          minFreeMib: 16,
          service: 'fixture.service',
          port: { port: 8080, listening: true },
        },
      }),
    )

    // Exercise the normal visible template, review, start and approval entry points.
    await center(p, '自动化部署')
    await click(p, '使用此版本发起部署')
    await p.getByLabel('发布版本标识').fill('fixture-v1')
    await p.getByLabel('本地发布文件路径').fill(artifact)
    await click(p, '预览自动化部署')
    await p.getByRole('heading', { name: /部署执行预览/ }).waitFor()
    await click(p, '确认并开始部署预检')
    let run = await gate(p, 'batchApproval')
    const first = run.header.run
    assert.equal(step(run, 0, 'preflight').phase, 'succeeded')
    assert.ok(run.rows[0].facts.freeBytes > 16 * 1024 * 1024)
    assert.equal(run.rows[0].facts.original.sha256, digest(before))
    assert.deepEqual(readdirSync(remoteFile(env, 'deploy-app')), ['app.tar.gz'])
    // The package inside the review is immutable even if the local file changes.
    writeFileSync(artifact, 'changed local source')
    await click(p, '确认继续本批部署')
    run = await gate(p, 'publishApproval')
    const paths = run.rows[0].paths
    assert.equal(readFileSync(remoteFile(env, paths.upload), 'utf8'), after)
    assert.equal(readFileSync(remoteFile(env, paths.backup), 'utf8'), before)
    assert.equal(readFileSync(destination, 'utf8'), before)
    assert.equal(run.rows[0].facts.uploaded.sha256, digest(after))
    assert.equal(run.rows[0].facts.backup.sha256, digest(before))
    await click(p, '确认继续本批部署')
    run = await finished(p, first)
    assert.equal(run.rows[0].phase, 'succeeded')
    assert.equal(readFileSync(destination, 'utf8'), after)
    assert.ok(!existsSync(remoteFile(env, paths.upload)))
    assert.equal(readFileSync(remoteFile(env, paths.backup), 'utf8'), before)
    assert.deepEqual(
      [
        run.rows[0].facts.published.mode,
        run.rows[0].facts.published.uid,
        run.rows[0].facts.published.gid,
      ],
      [0o640, 1201, 1202],
    )
    await assert.rejects(ipc(p, 'deploy_start', { token: first }), /stale/)
    console.log(
      'T266 normal UI preflight, immutable local snapshot, SFTP upload/hash/verified backup, atomic replace and owner/mode preservation OK',
    )

    const next = 'fixture v2'
    writeFileSync(artifact, next)
    const previousFiles = readdirSync(remoteFile(env, 'deploy-app')).sort()
    for (const [fault, reason] of [
      ['lowDisk', 'disk'],
      ['service', 'service'],
      ['port', 'port'],
      ['permission', 'permission'],
      ['system', 'system'],
      ['malformed', 'preflightProtocol'],
    ]) {
      await env.cmd('deployReset')
      await env.cmd('deployFault preflight ' + fault)
      let review = await start(p, t, targets, artifact)
      run = await finished(p, review.token)
      assert.equal(step(run, 0, 'preflight').reason, reason)
      assert.equal(step(run, 0, 'upload').phase, 'skipped')
      assert.deepEqual(readdirSync(remoteFile(env, 'deploy-app')).sort(), previousFiles)
      assert.equal(readFileSync(destination, 'utf8'), after)
    }
    await env.cmd('deployReset')
    const nextGate = async () => {
      const review = await start(p, t, targets, artifact)
      await approve(p, await gate(p, 'batchApproval'))
      return [review, await gate(p, 'publishApproval')]
    }
    let [review, approval] = await nextGate()
    writeFileSync(remoteFile(env, approval.rows[0].paths.upload), 'tampered')
    await approve(p, approval)
    run = await finished(p, review.token)
    assert.equal(step(run, 0, 'publish').reason, 'hash')
    assert.equal(readFileSync(destination, 'utf8'), after)

    ;[review, approval] = await nextGate()
    writeFileSync(destination, 'operator changed after backup')
    await approve(p, approval)
    run = await finished(p, review.token)
    assert.equal(step(run, 0, 'publish').reason, 'changed')
    assert.equal(readFileSync(destination, 'utf8'), 'operator changed after backup')
    writeFileSync(destination, after)

    ;[review, approval] = await nextGate()
    writeFileSync(remoteFile(env, approval.rows[0].paths.backup), 'invalid backup')
    await approve(p, approval)
    run = await finished(p, review.token)
    assert.equal(step(run, 0, 'publish').reason, 'backupChanged')
    assert.equal(readFileSync(destination, 'utf8'), after)

    ;[review, approval] = await nextGate()
    await env.cmd('noAtomic')
    await approve(p, approval)
    run = await finished(p, review.token)
    assert.equal(step(run, 0, 'publish').reason, 'noReplace')
    assert.equal(readFileSync(destination, 'utf8'), after)
    console.log(
      'T266 insufficient space/system/service/port/permissions, tampered upload and backup, concurrent original change, unsupported atomic replacement stopped safely',
    )

    // First publication uses an exclusive non-overwriting SFTP rename.
    const fresh = await save(
      p,
      template(targets, {
        artifactName: 'fresh.tar.gz',
        newFileMode: 0o750,
        approvePublish: false,
      }),
    )
    review = await start(p, fresh, targets, artifact)
    await approve(p, await gate(p, 'batchApproval'))
    run = await finished(p, review.token)
    assert.equal(run.rows[0].phase, 'succeeded')
    assert.equal(readFileSync(remoteFile(env, 'deploy-app/fresh.tar.gz'), 'utf8'), next)
    assert.equal(run.rows[0].facts.original, null)
    assert.equal(run.rows[0].facts.published.mode, 0o750)
    console.log('T266 new publication mode and non-overwrite rename OK')
  }),
)
