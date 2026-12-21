import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { filesTest } from './files.mjs'
import { click, eventually, ipc } from './ops.mjs'
import { configureTransfers, uploadBatch } from './transfer-settings.mjs'

await filesTest(async ({ p, env, local, remote, start }) => {
  const files = ['resume-one.bin', 'resume-two.bin']
  for (const [i, name] of files.entries())
    writeFileSync(join(local, name), Buffer.alloc(2 * 1024 * 1024, 30 + i))
  await start()
  await configureTransfers(p, { taskRate: 256, autoResume: true })
  await uploadBatch(p, files)
  await eventually(async () => {
    const values = await p
      .locator('.task[data-status=running] progress')
      .evaluateAll((rows) => rows.map((r) => r.value))
    return values.length === 2 && values.every((value) => value >= 256 * 1024)
  }, 'two independent checkpoints before disconnect')
  await env.cmd('drop')
  await p.locator('.files').waitFor({ state: 'detached', timeout: 30_000 })
  for (const name of files) assert.ok(!existsSync(join(remote, name)))
  await p.locator('form input[type=password]').fill(env.password)
  await click(p, '登录')
  await eventually(
    async () => (await ipc(p, 'transfer_load')).active === 2,
    'both recovered tasks active',
    20_000,
  )
  await eventually(
    async () => (await p.locator('.task[data-status=done]').count()) === 2,
    'both recovered tasks completed',
    40_000,
  )
  for (const name of files)
    assert.ok(readFileSync(join(remote, name)).equals(readFileSync(join(local, name))))
  assert.equal((await ipc(p, 'transfer_load')).active, 0)
  assert.equal((await ipc(p, 'transfer_load')).waiting, 0)
  console.log(
    'T231 two files interrupted on one connection, authenticated reconnect, separate verified recovery and byte equality',
  )
})
