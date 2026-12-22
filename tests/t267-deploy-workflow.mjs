import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop } from './desktop.mjs'
import { login } from './fixture.mjs'
import { back, center, click, ipc, eventually } from './ops.mjs'
import {
  approve,
  bindings,
  control,
  finished,
  fixtures,
  gate,
  readStatus,
  save,
  start,
  status,
  step,
  template,
} from './deploy.mjs'

const steps = [
  {
    name: 'Before',
    beforePublish: true,
    confirmBefore: true,
    body: 'printf fixture-before',
    timeoutSeconds: 5,
  },
  {
    name: 'After',
    beforePublish: false,
    confirmBefore: false,
    body: 'printf fixture-after',
    timeoutSeconds: 5,
  },
]
const requests = async (env) => (await env.cmd('deployStats')).requests
await fixtures(3, (peers) =>
  desktop(async function deploymentWaves(p) {
    const [a, b, c] = peers
    for (const [i, env] of peers.entries()) {
      await login(
        p,
        env,
        'password',
        true,
        false,
        true,
        'Deployment node ' + (i + 1),
        false,
        '',
        i === 2 ? '生产' : '',
      )
      await env.cmd('deployDelay 1.25')
    }
    const targets = await bindings(p)
    assert.equal(targets.length, 3)
    const t = await save(p, template(targets, { artifactName: '', steps }))
    const begin = async (config = t, selected = targets) => {
      for (const env of peers) await env.cmd('deployReset')
      return start(p, config, selected)
    }
    let review = await begin()
    let g = await gate(p, 'batchApproval', 1)
    assert.equal(g.header.gate.targets.length, 2)
    assert.equal(
      await ipc(p, 'deploy_status', { known: { run: g.header.run, sequence: g.header.sequence } }),
      null,
    )
    assert.equal((await requests(c)).length, 0)
    await assert.rejects(control(p, g, 'approve', 'wrong gate'), /stale/)
    await assert.rejects(ipc(p, 'deploy_start', { token: review.token }), /busy|stale/)
    await approve(p, g)
    g = await gate(p, 'scriptApproval', 1)
    await center(p, '自动化部署')
    await p.getByRole('button', { name: '暂停派发', exact: true }).waitFor()
    await approve(p, g)
    // Both independent SSH targets issue this stage concurrently.
    await eventually(async () => {
      const [first, second] = await Promise.all([requests(a), requests(b)])
      return (
        first.some((r) => r.kind === 'before' && !r.ended) &&
        second.some((r) => r.kind === 'before' && !r.ended)
      )
    }, 'two concurrent authenticated script requests')
    await click(p, '暂停派发')
    await status(
      p,
      (s) =>
        s.header.paused &&
        step(s, 0, 'Before').phase === 'succeeded' &&
        step(s, 1, 'Before').phase === 'succeeded',
      'active steps drain during pause',
    )
    assert.equal((await requests(a)).filter((r) => r.kind === 'script').length, 0)
    assert.equal((await requests(c)).length, 0)
    await back(p)
    await center(p, '自动化部署')
    await click(p, '继续派发')
    g = await gate(p, 'batchApproval', 2)
    assert.equal(g.header.gate.targets.length, 1)
    for (const env of [a, b]) {
      const history = await requests(env)
      assert.deepEqual(
        history.map((r) => r.kind),
        ['preflight', 'before', 'script'],
      )
      assert.ok(history.every((r) => r.ended))
    }
    const [ha, hb, hc] = await Promise.all(peers.map(requests))
    assert.ok(hc[0].started >= Math.max(ha[2].ended, hb[2].ended) - 0.05)
    await approve(p, g)
    await approve(p, await gate(p, 'scriptApproval', 2))
    let result = await finished(p, review.token)
    assert.ok(result.rows.every((r) => r.phase === 'succeeded'))
    assert.deepEqual(result.header.counts, {
      succeeded: 3,
      failed: 0,
      unknown: 0,
      incomplete: 0,
      running: 0,
    })
    console.log(
      'T267 three independent SSHs, two lanes, stage/wave barriers, one-use previews and exact gate, pause/resume after closing view OK',
    )

    review = await begin()
    await a.cmd('deployFault before fail')
    await approve(p, await gate(p, 'batchApproval', 1))
    await approve(p, await gate(p, 'scriptApproval', 1))
    result = await finished(p, review.token)
    assert.equal(result.header.stopReason, 'failureStop')
    assert.equal(step(result, 0, 'Before').phase, 'failed')
    assert.equal(step(result, 0, 'Before').exitCode, 7)
    assert.ok(result.rows.every((r) => r.phase !== 'succeeded'))
    assert.equal((await requests(c)).length, 0)
    assert.equal(
      (await requests(b)).some((r) => r.kind === 'script'),
      false,
    )

    review = await begin()
    await approve(p, await gate(p, 'batchApproval', 1))
    await approve(p, await gate(p, 'scriptApproval', 1))
    await eventually(
      async () => (await requests(a)).some((r) => r.kind === 'before' && !r.ended),
      'active deployment before cancel pending',
    )
    await control(p, await readStatus(p), 'cancelPending')
    result = await finished(p, review.token)
    assert.equal(result.header.stopReason, 'cancelledPending')
    assert.equal(step(result, 0, 'Before').phase, 'succeeded')
    assert.equal(step(result, 0, 'After').phase, 'skipped')
    assert.equal((await requests(c)).length, 0)
    console.log('T267 failure stops later steps/waves and stop-pending drains the active step OK')

    const productionTemplate = await save(
      p,
      template(targets, { artifactName: '', steps: [{ ...steps[1] }], approveEachBatch: false }),
    )
    review = await begin(productionTemplate)
    await approve(p, await gate(p, 'batchApproval', 1))
    g = await gate(p, 'batchApproval', 2)
    assert.equal(g.rows[2].target.environment, '生产')
    await control(p, g, 'cancelPending')
    result = await finished(p, review.token)
    assert.equal(step(result, 2, 'After').phase, 'skipped')
    assert.equal(
      (await requests(c)).some((r) => r.kind === 'script'),
      false,
    )

    // A post-send timeout or disconnect is tracked as unknown, even if other
    // independent targets can finish with the stop-on-failure policy disabled.
    const isolated = await save(
      p,
      template(targets, {
        artifactName: '',
        steps: [{ ...steps[1] }],
        schedule: { concurrency: 2, batchSize: 2, timeoutSeconds: 15, stopOnFailure: false },
      }),
    )
    review = await begin(isolated, targets.slice(0, 2))
    await a.cmd('deployFault script timeout')
    await approve(p, await gate(p, 'batchApproval', 1))
    result = await finished(p, review.token)
    assert.equal(step(result, 0, 'After').phase, 'unknown')
    assert.equal(step(result, 0, 'After').reason, 'timeout')
    assert.equal(result.rows[1].phase, 'succeeded')
    assert.equal((await requests(a)).filter((r) => r.kind === 'script').length, 1)

    review = await begin(isolated, targets.slice(0, 2))
    await approve(p, await gate(p, 'batchApproval', 1))
    await eventually(
      async () => (await requests(a)).some((r) => r.kind === 'script' && !r.ended),
      'active deployment before disconnect',
    )
    await a.cmd('drop')
    result = await finished(p, review.token)
    assert.equal(result.rows[0].phase, 'unknown')
    assert.equal(result.rows[1].phase, 'succeeded')
    assert.equal((await requests(a)).filter((r) => r.kind === 'script').length, 1)
    assert.equal((await requests(b)).filter((r) => r.kind === 'script').length, 1)

    review = await begin(isolated, [targets[1]])
    await b.cmd('deployDelay 2.5')
    await approve(p, await gate(p, 'batchApproval'))
    await eventually(
      async () => (await requests(b)).some((r) => r.kind === 'script' && !r.ended),
      'active deployment to cancel',
    )
    await control(p, await readStatus(p), 'cancelAll')
    result = await finished(p, review.token)
    assert.equal(result.header.stopReason, 'cancelled')
    assert.equal(result.rows[0].phase, 'unknown')
    assert.equal((await requests(b)).filter((r) => r.kind === 'script').length, 1)
    console.log(
      'T267 production gate, timeout/disconnect isolation, post-send cancellation and no automatic replay OK',
    )
  }),
)
