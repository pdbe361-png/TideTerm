import assert from 'node:assert/strict'
import { once } from 'node:events'
import { desktop, output } from './desktop.mjs'
import { login } from './fixture.mjs'
import { ipc, eventually } from './ops.mjs'
import { approve, bindings, fixtures, gate, save, start, template } from './deploy.mjs'

await fixtures(2, async ([a, b]) => {
  let directory, id
  await desktop(async function interruptedDeployment(p, root, app, markStopping) {
    directory = root
    await login(p, a, 'password', true, false, true, 'Interrupted deployment A')
    await login(p, b, 'password', true, false, true, 'Interrupted deployment B')
    await a.cmd('deployDelay 15')
    const targets = await bindings(p)
    const t = await save(
      p,
      template(targets, {
        artifactName: '',
        steps: [
          {
            name: 'Apply',
            beforePublish: false,
            confirmBefore: false,
            body: 'printf fixture-after',
            timeoutSeconds: 30,
          },
        ],
        schedule: { concurrency: 1, batchSize: 1, timeoutSeconds: 30, stopOnFailure: true },
      }),
    )
    // Preflight is fast; use the delay only for the dispatched script.
    await a.cmd('deployDelay .04')
    const review = await start(p, t, targets)
    id = review.token
    const confirm = await gate(p, 'batchApproval')
    await a.cmd('deployDelay 15')
    await approve(p, confirm)
    await eventually(
      async () =>
        (await a.cmd('deployStats')).requests.some((r) => r.kind === 'script' && !r.ended),
      'the script was sent',
    )
    markStopping()
    const stopped = once(app, 'exit')
    app.kill()
    await stopped
  })
  await desktop(
    async function recoveredDeployment(p) {
      await output(p, '中文回显')
      const history = (await ipc(p, 'deploy_history_list')).find((r) => r.run === id)
      assert.equal(history.stopReason, 'interrupted')
      assert.equal(history.counts.unknown, 1)
      assert.equal(history.counts.incomplete, 1)
      const saved = await ipc(p, 'deploy_history_read', { run: id })
      assert.deepEqual(
        saved.rows.map((r) => r.phase),
        ['unknown', 'notStarted'],
      )
      assert.equal(saved.rows[0].steps[2].phase, 'unknown')
      assert.equal(saved.header.gate, null)
      assert.equal(await ipc(p, 'deploy_status'), null)
      assert.equal((await a.cmd('deployStats')).requests.length, 2)
      assert.equal((await b.cmd('deployStats')).requests.length, 0)
      console.log(
        'T267 abnormal termination recovered durable per-step unknown/not-started states without replay',
      )
    },
    { directory, graceful: true },
  )
})
