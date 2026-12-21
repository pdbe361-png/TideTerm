import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, eventually, ipc } from './ops.mjs'
import { pathTo } from './files.mjs'
import { configureTransfers, uploadBatch } from './transfer-settings.mjs'

await fixture((env) =>
  desktop(async function transferPriority(p, root) {
    const local = join(env.root, 'priority-fixture')
    const remote = join(env.root, 'remote')
    mkdirSync(join(local, 'priority-tree', 'nested'), { recursive: true })
    mkdirSync(join(local, 'cancel-tree'))
    for (const [i, file] of ['hold.bin', 'normal-a.bin', 'normal-b.bin'].entries()) {
      writeFileSync(join(local, file), Buffer.alloc(512 * 1024, i + 1))
    }
    writeFileSync(
      join(local, 'priority-tree', 'nested', 'urgent.bin'),
      Buffer.alloc(128 * 1024, 13),
    )
    for (let i = 0; i < 410; i++) writeFileSync(join(local, 'cancel-tree', i + '.txt'), String(i))
    await login(p, env, 'password', true, false, true, 'priority fixture')
    await click(p, '远程文件')
    await click(p, '双栏文件管理')
    await pathTo(p, '本地', local)
    await configureTransfers(p, { perSession: 1, window: 1, taskRate: 64 })
    await uploadBatch(p, ['hold.bin'])
    await eventually(
      async () => (await ipc(p, 'transfer_load')).active === 1,
      'first active transfer',
    )
    await click(p, '暂停队列')
    await uploadBatch(p, ['normal-a.bin', 'normal-b.bin'])
    await uploadBatch(p, ['priority-tree'])
    await uploadBatch(p, ['cancel-tree'])
    await click(p, '传输中心')
    const center = p.getByRole('dialog', { name: '传输中心' })
    const search = center.getByLabel('搜索传输任务')
    const records = () => {
      const db = new DatabaseSync(join(root, 'tideterm.db'), { readOnly: true })
      try {
        return db.prepare('SELECT count(*) AS count FROM transfer_resume').get().count
      } finally {
        db.close()
      }
    }
    await eventually(async () => records() >= 416, 'all pending recovery records committed', 30_000)
    await search.fill('cancel-tree')
    await center.getByRole('button', { name: '取消本批', exact: true }).click()
    await eventually(async () => records() <= 6, 'bulk cancellation cleared all 411 records')
    await search.fill('normal-a.bin')
    await center.getByRole('button', { name: '优先本批', exact: true }).click()
    await center.getByRole('button', { name: '取消本批优先', exact: true }).click()
    await search.fill('urgent.bin')
    assert.equal(await center.locator('article').count(), 1)
    const urgent = center.locator('article')
    await urgent.getByRole('button', { name: '优先传输', exact: true }).click()
    await urgent.getByRole('button', { name: '取消优先', exact: true }).waitFor()
    await search.fill('absent-fixture')
    await center.getByText('没有符合筛选条件的任务。', { exact: true }).waitFor()
    await search.fill('')
    await eventually(async () => existsSync(join(remote, 'hold.bin')), 'first transfer completed')
    assert.equal(await ipc(p, 'transfer_load').then((x) => x.active), 0)
    assert.ok(!existsSync(join(remote, 'priority-tree')))
    await configureTransfers(p, { taskRate: 256 }, true)
    await env.cmd('lagFiles')
    await center.getByRole('button', { name: '恢复排队', exact: true }).click()
    const urgentPath = join(remote, 'priority-tree', 'nested', 'urgent.bin')
    await eventually(
      async () => existsSync(urgentPath),
      'prioritized file after its directory dependencies',
      45_000,
    )
    assert.ok(!existsSync(join(remote, 'normal-a.bin')))
    assert.ok(!existsSync(join(remote, 'normal-b.bin')))
    await eventually(async () => records() === 0, 'all completed records cleaned', 45_000)
    for (const file of [
      'hold.bin',
      'normal-a.bin',
      'normal-b.bin',
      'priority-tree/nested/urgent.bin',
    ]) {
      assert.ok(readFileSync(join(local, file)).equals(readFileSync(join(remote, file))))
    }
    assert.ok(!existsSync(join(remote, 'cancel-tree')))
    console.log(
      'T249 search, item/batch priority, ancestor order, paused queue and 411 cancelled records cleared atomically',
    )
  }),
)
