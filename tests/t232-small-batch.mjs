import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { filesTest } from './files.mjs'
import { configureTransfers, uploadBatch } from './transfer-settings.mjs'
import { click, eventually, ipc } from './ops.mjs'

await filesTest(async ({ p, env, local, remote, start }) => {
  const count = process.argv.includes('--quick') ? 1000 : 10_000
  const buckets = 10
  const tree = join(local, 'small-batch')
  for (let bucket = 0; bucket < buckets; bucket++) {
    const directory = join(tree, String(bucket))
    mkdirSync(directory, { recursive: true })
    for (let n = 0; n < count / buckets; n++)
      writeFileSync(join(directory, n + '.txt'), `fixture ${bucket}/${n}`)
  }
  for (const prefix of ['serial', 'parallel'])
    for (let n = 0; n < 3; n++)
      writeFileSync(join(local, `${prefix}-${n}.bin`), Buffer.alloc(128 * 1024, n + 13))
  await start()
  await env.cmd('lagFiles')
  const latency = {}
  for (const [prefix, concurrency] of [
    ['serial', 1],
    ['parallel', 3],
  ]) {
    await configureTransfers(p, { perSession: concurrency, window: 8 })
    await env.cmd('fileIoReset')
    const began = Date.now()
    await uploadBatch(
      p,
      Array.from({ length: 3 }, (_, n) => `${prefix}-${n}.bin`),
    )
    await eventually(
      async () => (await p.locator('.task[data-status=done]').count()) === 3,
      'high-latency batch',
      45_000,
    )
    latency[prefix] = Date.now() - began
    const io = await env.cmd('fileIoStats')
    assert.ok(io.peak <= concurrency && (concurrency === 1 ? io.peak === 1 : io.peak >= 2))
    for (let n = 0; n < 3; n++)
      assert.ok(
        readFileSync(join(local, `${prefix}-${n}.bin`)).equals(
          readFileSync(join(remote, `${prefix}-${n}.bin`)),
        ),
      )
    await click(p, '清记录')
  }
  assert.ok(latency.parallel < latency.serial * 0.85, JSON.stringify(latency))
  await env.cmd('fastFiles')
  await configureTransfers(p, { perSession: 8, window: 8 })
  const before = await env.cmd('fileIoStats')
  await p.getByLabel('选择本地 small-batch').check()
  await click(p, '上传所选')
  const preview = p.getByRole('dialog', { name: '批量传输预览' })
  await preview.getByText(new RegExp(`${count} 个文件 · 11 个目录`)).waitFor({ timeout: 90_000 })
  assert.ok((await preview.locator('.manifest > div').count()) <= 200)
  const began = Date.now()
  await click(p, '确认加入队列')
  const total = count + 11
  let peak = 0
  const ticker = setInterval(async () => {
    try {
      const state = await ipc(p, 'transfer_load')
      peak = Math.max(peak, state.active)
      console.log(
        'T232 progress',
        await p.locator('.queue-head button').first().innerText(),
        'active',
        state.active,
      )
    } catch {}
  }, 20_000)
  try {
    await eventually(
      async () => {
        const state = await ipc(p, 'transfer_load')
        peak = Math.max(peak, state.active)
        return (await p.locator('.queue-head button').first().innerText()).includes(
          `${total} / ${total}`,
        )
      },
      'all small batch entries completed',
      600_000,
    )
  } finally {
    clearInterval(ticker)
  }
  assert.ok((await p.locator('.task').count()) <= 88)
  const pages = p.locator('.queue-pages')
  const first = await p.locator('.task > span').first().innerText()
  await pages.getByRole('button', { name: '下一页', exact: true }).click()
  assert.notEqual(await p.locator('.task > span').first().innerText(), first)
  assert.ok((await p.locator('.task').count()) <= 88)
  await pages.getByRole('button', { name: '上一页', exact: true }).click()
  assert.equal(await p.locator('.task > span').first().innerText(), first)
  for (let bucket = 0; bucket < buckets; bucket++) {
    const directory = join(remote, 'small-batch', String(bucket))
    assert.equal(readdirSync(directory).length, count / buckets)
    for (let n = 0; n < count / buckets; n++)
      assert.equal(readFileSync(join(directory, n + '.txt'), 'utf8'), `fixture ${bucket}/${n}`)
  }
  const opened = (await env.cmd('fileIoStats')).opened - before.opened
  // Small jobs can finish between IPC samples. The high-latency comparison
  // establishes actual concurrency; sampled activity may be below the cap.
  assert.ok(peak <= 8)
  assert.ok(opened < count / 2, `expected channel reuse, opened ${opened}`)
  console.log(
    `T232 ${count} files and 11 directory jobs, ${peak} slots, ${opened} SFTP channel opens, ${Date.now() - began}ms, all contents checked. Delayed serial/parallel ${latency.serial}/${latency.parallel}ms`,
  )
})
