import assert from 'node:assert/strict'
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { bindings } from './deploy.mjs'
import { center, back, click, eventually, ipc } from './ops.mjs'

await fixture(async (env) => {
  await env.cmd('native')
  const file = join(env.root, 'remote', 'live-fixture.log')
  writeFileSync(file, '{"level":"warn","message":"file-start fixture"}\n')
  await desktop(
    async function liveLog150(p, root) {
      await login(p, env, 'password', true, false, true, 'Live source 1', false, 'Log fixture')
      const [binding] = await bindings(p)
      const policy = await ipc(p, 'log_policy')
      assert.deepEqual(policy.enabled, [])
      const options = { ...policy.settings, newSessions: true }
      const enabled = await ipc(p, 'log_policy_save', {
        settings: options,
        ids: [binding.profileId],
        enabled: true,
      })
      assert.deepEqual(enabled.enabled, [binding.profileId])
      const start = (kind, id = binding.id) => ipc(p, 'log_start', { id, kind, automatic: false })
      const terminal = await start({ kind: 'terminal' })
      const remote = await start({ kind: 'file', path: '/live-fixture.log', fromStart: true })
      assert.equal(await start({ kind: 'terminal' }), terminal, 'one capture per generation')
      await assert.rejects(start({ kind: 'docker', object: 'name;echo bad' }), /invalid/)
      const docker = await start({ kind: 'docker', object: 'orders' })
      const journal = await start({ kind: 'systemd', object: 'orders.service' })
      const query = (filter) => ipc(p, 'log_query', { filter })
      const find = async (sources, queryText) => (await query({ sources, query: queryText })).rows
      await eventually(
        async () => (await find([remote], 'file-start fixture')).length,
        'remote file first record',
      )
      await eventually(async () => (await find([docker], 'docker fixture')).length, 'Docker log')
      await eventually(async () => (await find([journal], 'journal fixture')).length, 'journal log')
      await p.locator('.pane:visible .xterm-screen').click()
      await p.keyboard.insertText('jsonlog')
      await p.keyboard.press('Enter')
      await output(p, 'ERROR ordinary fixture')
      await eventually(
        async () => (await find([terminal], 'ERROR ordinary fixture')).length,
        'terminal archive',
      )
      await login(p, env, 'password', false, false, true, 'Live source 2', false, 'Log fixture')
      const all = await bindings(p)
      const second = all.find((b) => b.profileId !== binding.profileId)
      const automatic = await eventually(
        async () =>
          (await ipc(p, 'log_sources')).find((x) => x.profileId === second.profileId && x.active),
        'automatically enabled new profile',
      )
      await p.locator('.pane:visible .xterm-screen').click()
      await p.keyboard.insertText('jsonlive')
      await p.keyboard.press('Enter')
      await output(p, 'LIVE SECOND')
      await eventually(
        async () => (await find([automatic.id], 'LIVE SECOND')).length,
        'second source',
      )
      appendFileSync(
        file,
        'warn repeated fixture\n'.repeat(126) + '{"password":"synthetic-secret-fixture"}\n',
      )
      await eventually(
        async () => (await find([remote], 'repeated fixture')).length === 100,
        'bounded first page',
      )
      const page1 = await query({
        sources: [remote],
        level: 'warn',
        query: 'repeated.*fixture',
        regex: true,
        repeats: true,
      })
      assert.equal(page1.rows.length, 100)
      assert.ok(page1.next)
      const page2 = await query({
        sources: [remote],
        level: 'warn',
        query: 'repeated.*fixture',
        regex: true,
        repeats: true,
        cursor: page1.next,
      })
      assert.equal(page2.rows.length, 26)
      assert.equal(page2.next, null)
      await ipc(p, 'log_bookmark', { id: page1.rows[0].id, marked: true })
      assert.equal((await query({ sources: [remote], marked: true })).rows.length, 1)
      assert.equal((await find([remote], 'synthetic-secret-fixture')).length, 0)
      renameSync(file, file + '.1')
      writeFileSync(file, '{"level":"error","message":"rotated fixture"}\n')
      await eventually(
        async () => (await find([remote], 'rotated fixture')).length,
        'file rotation',
      )
      assert.ok((await find([remote], 'file truncated or rotated')).length)
      assert.ok(
        (await query({ sources: [terminal, automatic.id], level: 'error' })).rows.length >= 2,
      )
      assert.equal(
        await ipc(p, 'log_export', { filter: { sources: [remote], marked: true }, json: true }),
        1,
      )
      assert.match(readFileSync(join(root, 'fixture-log.jsonl'), 'utf8'), /repeated fixture/)
      await center(p, '日志分析')
      await p.getByRole('region').count()
      await p.getByText('Live source 1', { exact: true }).first().waitFor()
      await p.getByLabel('搜索实时日志').fill('rotated fixture')
      await p.locator('.live-row').filter({ hasText: 'rotated fixture' }).waitFor()
      await p
        .locator('.live-row')
        .filter({ hasText: 'rotated fixture' })
        .getByLabel('选择日志行')
        .check()
      await click(p, 'AI 分析选中日志')
      await p.getByLabel('AI 上下文').waitFor()
      assert.match(await p.getByLabel('AI 上下文').inputValue(), /rotated fixture/)
      await back(p)
      for (const id of [terminal, remote, docker, journal, automatic.id])
        await ipc(p, 'log_stop', { source: id })
      assert.equal((await ipc(p, 'log_sources')).filter((s) => s.active).length, 0)
      assert.equal(existsSync(join(root, 'logs.db')), true)
      const db = new DatabaseSync(join(root, 'logs.db'), { readOnly: true })
      const chunks = db.prepare('SELECT body FROM log_chunks').all()
      assert.ok(chunks.length > 0)
      assert.ok(!chunks.some((r) => Buffer.from(r.body).includes(Buffer.from('rotated fixture'))))
      db.close()
      console.log(
        'T276a live SSH, two sources, SFTP rotation, Docker/systemd, regex and pagination, bookmark, export, AI context, DPAPI and automatic policy passed',
      )
    },
    { startupTimeout: 15000 },
  )
})
