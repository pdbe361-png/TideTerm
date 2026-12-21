import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, eventually, ipc } from './ops.mjs'
import { pathTo } from './files.mjs'
import { configureTransfers, uploadBatch } from './transfer-settings.mjs'

await fixture(async (env) => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'TideTerm-parallel-'))
  const local = join(env.root, 'local'),
    remote = join(env.root, 'remote')
  mkdirSync(local)
  const files = Array.from({ length: 5 }, (_, i) => 'lane-' + i + '.bin')
  for (const [i, name] of files.entries())
    writeFileSync(join(local, name), Buffer.alloc(2 * 1024 * 1024, i + 1))
  for (const name of ['speed-a.bin', 'speed-b.bin'])
    writeFileSync(join(local, name), Buffer.alloc(256 * 1024, 87))
  writeFileSync(join(remote, 'speed-down.bin'), Buffer.alloc(256 * 1024, 88))
  let cancelled
  await desktop(
    async function sameSessionTransfers(p) {
      await login(p, env, 'password', true, false, true, 'parallel fixture')
      assert.equal((await ipc(p, 'transfer_preferences')).perSession, 3)
      await click(p, '远程文件')
      await click(p, '双栏文件管理')
      await pathTo(p, '本地', local)
      await configureTransfers(p, { window: 2, taskRate: 256 })
      await env.cmd('moderateFiles')
      await env.cmd('fileIoReset')
      await uploadBatch(p, files)
      const initial = await eventually(async () => {
        const state = await ipc(p, 'transfer_load')
        return state.active === 2 && state.waiting === 1 && state.sessions.length === 1
          ? state
          : undefined
      }, 'two native slots and one native waiter')
      assert.equal(initial.sessions[0].active, 2)
      await click(p, '传输中心')
      const center = p.getByRole('dialog', { name: '传输中心' })
      const queued = center.locator('article[data-state=queued]').first()
      await queued.waitFor()
      const queuedText = await queued.innerText()
      cancelled = files.find((file) => queuedText.includes(file))
      assert.ok(cancelled)
      await queued.getByRole('button', { name: '取消任务', exact: true }).click()
      await center.locator('article[data-state=cancelled]').filter({ hasText: cancelled }).waitFor()
      await configureTransfers(p, { window: 4 }, true)
      await eventually(
        async () => (await ipc(p, 'transfer_load')).active === 3,
        'three same-session slots',
      )
      const io = await eventually(async () => {
        const observed = await env.cmd('fileIoStats')
        return observed.peak >= 2 && observed.peak <= 3 ? observed : undefined
      }, 'overlapping real SFTP writes on one session')
      await center
        .locator('article[data-state=running]')
        .getByText(/平均.*剩余/)
        .first()
        .waitFor()
      await center.getByRole('button', { name: '暂停本批', exact: true }).click()
      await eventually(
        async () => (await center.locator('article[data-state=paused]').count()) === 4,
        'all remaining batch jobs paused',
      )
      assert.equal((await ipc(p, 'transfer_load')).active, 0)
      assert.equal((await ipc(p, 'transfer_load')).waiting, 0)
      for (const name of files) assert.ok(!existsSync(join(remote, name)))
      await center.getByRole('button', { name: '继续本批', exact: true }).click()
      await eventually(
        async () => (await center.locator('article[data-state=done]').count()) === 4,
        'batch resumes',
        45_000,
      )
      for (const name of files.filter((name) => name !== cancelled))
        assert.ok(readFileSync(join(remote, name)).equals(readFileSync(join(local, name))))
      assert.ok(!existsSync(join(remote, cancelled)))
      await configureTransfers(
        p,
        { taskRate: 0, totalRate: 192, uploadRate: 128, downloadRate: 128, adaptive: true },
        true,
      )
      await click(p, '关闭传输中心')
      await env.cmd('fastFiles')
      const start = Date.now()
      await uploadBatch(p, ['speed-a.bin', 'speed-b.bin'])
      await p
        .locator('.directory:not(.local):visible')
        .getByRole('button', { name: '下载 speed-down.bin', exact: true })
        .click()
      await p.getByPlaceholder('填写完整路径或点击选择').fill(join(local, 'downloaded.bin'))
      await click(p, '加入队列')
      await eventually(
        async () => (await p.locator('.task[data-status=done]').count()) === 7,
        'aggregate-limited mixed transfers',
        25_000,
      )
      const elapsed = Date.now() - start
      assert.ok(elapsed >= 3850, `combined limits too fast: ${elapsed}ms`)
      for (const name of ['speed-a.bin', 'speed-b.bin'])
        assert.ok(readFileSync(join(remote, name)).equals(readFileSync(join(local, name))))
      assert.ok(
        readFileSync(join(local, 'downloaded.bin')).equals(
          readFileSync(join(remote, 'speed-down.bin')),
        ),
      )
      console.log(
        `T228–T230 three same-session slots, overlapping SFTP write peak ${io.peak}, window cap and queued cancel, batch pause/resume, mixed 768 KiB in ${elapsed}ms with rate caps`,
      )
    },
    { directory: dataDirectory, graceful: true },
  )
  await desktop(
    async function rememberedTransferSettings(p) {
      await output(p, '中文回显')
      const config = await ipc(p, 'transfer_preferences')
      assert.deepEqual(config, {
        perSession: 3,
        window: 4,
        taskRate: 0,
        totalRate: 192,
        uploadRate: 128,
        downloadRate: 128,
        adaptive: true,
        autoResume: false,
      })
      console.log('T229 transfer settings persisted in reopened isolated profile')
    },
    { directory: dataDirectory, graceful: true },
  )
})
