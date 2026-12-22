import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, back, click, ipc, eventually } from './ops.mjs'
import { interruptLine } from './remote-hints.mjs'

await fixture(async (env) => {
  await env.cmd('native')
  await desktop(
    async function extensions150(p, root) {
      await login(p, env, 'password', true, false, true, 'Plugin fixture')
      const manifest = {
        format: 'TideTerm/plugin-2',
        version: '1.0.0',
        name: 'Fixture extension',
        rules: [{ contains: 'QUEUE_SATURATED', level: '警告' }],
        completions: [{ text: 'fixture-inspect --safe', help: 'Inspect fixture queue' }],
        tools: [{ name: 'Inspect fixture', command: 'pwd', help: 'Inspect working directory' }],
      }
      await center(p, '插件管理')
      const upload = (m) =>
        p
          .getByLabel('选择插件文件')
          .setInputFiles({
            name: 'plugin.json',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify(m)),
          })
      await upload({ ...manifest, script: 'invalid fixture' })
      await p.getByRole('alert').filter({ hasText: '插件格式无效' }).waitFor()
      await upload(manifest)
      await p.getByText('Fixture extension', { exact: false }).first().waitFor()
      await click(p, '安装插件')
      await p.getByText(/已停用/).waitFor()
      const first = (await ipc(p, 'ops_list')).find((i) => i.name === manifest.name)
      assert.equal(first.detail.enabled, false)
      await click(p, '启用')
      await p.getByText(/已启用/).waitFor()
      const index = async () =>
        ipc(p, 'log_import_text', {
          id: null,
          name: 'plugin log fixture',
          text: 'QUEUE_SATURATED fixture\n',
        })
      const source = await index()
      assert.equal(
        (await ipc(p, 'log_query', { filter: { sources: [source], level: 'warn' } })).rows.length,
        1,
      )
      await back(p)
      await p.locator('.native-status').waitFor()
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.type('fixture-ins')
      await p
        .locator('.live-hints [role=option]')
        .filter({ hasText: 'fixture-inspect --safe' })
        .waitFor()
      await interruptLine(p)
      await center(p, '插件管理')
      const before = (await env.cmd('stats')).typed
      await click(p, 'Inspect fixture')
      await click(p, '确认并填入命令栏')
      assert.equal(await p.getByLabel('命令输入').inputValue(), 'pwd')
      assert.equal((await env.cmd('stats')).typed, before)
      await click(p, '关闭命令栏')
      await center(p, '插件管理')
      await upload({
        ...manifest,
        version: '2.0.0',
        completions: [{ text: 'fixture-next', help: 'New version' }],
      })
      await click(p, '更新插件')
      const updated = (await ipc(p, 'ops_list')).find((i) => i.id === first.id)
      assert.equal(updated.detail.version, '2.0.0')
      assert.equal(updated.detail.enabled, false)
      const disabled = await index()
      assert.equal(
        (await ipc(p, 'log_query', { filter: { sources: [disabled], level: 'warn' } })).rows.length,
        0,
      )
      const sqlite = new DatabaseSync(join(root, 'tideterm.db'), { readOnly: true })
      assert.equal(sqlite.prepare('SELECT count(*) n FROM organizer WHERE id=?').get(first.id).n, 0)
      assert.equal(
        sqlite.prepare('SELECT count(*) n FROM plugin_extensions WHERE id=?').get(first.id).n,
        1,
      )
      sqlite.close()
      await assert.rejects(
        ipc(p, 'ops_put', {
          item: {
            id: randomUUID(),
            name: 'Invalid fixture',
            rev: 0,
            detail: {
              kind: 'plugin',
              enabled: true,
              version: '1.0.0',
              rules: [],
              completions: [{ text: 'pwd\nrm x', help: 'bad' }],
              tools: [],
            },
          },
        }),
        /invalid/,
      )
      for (let i = 0; i < 8; i++) {
        const completions = Array.from({ length: 32 }, (_, j) => ({
          text: 'plugin-budget-' + i + '-' + j,
          help: 'fixture command',
        }))
        await ipc(p, 'ops_put', {
          item: {
            id: randomUUID(),
            name: 'Budget fixture ' + i,
            rev: 0,
            detail: {
              kind: 'plugin',
              enabled: true,
              version: '1.0.0',
              rules: [],
              completions,
              tools: [],
            },
          },
        })
      }
      await assert.rejects(
        ipc(p, 'ops_put', { item: { ...updated, detail: { ...updated.detail, enabled: true } } }),
        /pluginLimit/,
      )
      console.log(
        'T278 declarative v2 manifest, safe preview, enabled native hints and live log rules, tools fill only, version update, legacy table compatibility and aggregate limits passed',
      )
    },
    { startupTimeout: 15000 },
  )
})
