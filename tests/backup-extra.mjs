import { desktop, output } from './desktop.mjs'
import { ipc } from './ops.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
let text
await desktop(async function exportOptional(p, root) {
  await output(p, '中文回显')
  const put = (detail) =>
    ipc(p, 'ops_put', { item: { id: randomUUID(), name: 'item-' + detail.kind, rev: 0, detail } })
  await put({ kind: 'script', body: 'printf ok' })
  await put({ kind: 'plugin', enabled: true, rules: [{ contains: 'demo', level: '警告' }] })
  await ipc(p, 'save_settings', { settings: { font: 19, sidebar: true } })
  await ipc(p, 'save_snippet', {
    item: {
      id: randomUUID(),
      name: 'hello',
      body: 'echo demo',
      category: '验收',
      star: true,
      rank: 7,
    },
  })
  await ipc(p, 'export_backup', { includeCode: true })
  text = readFileSync(join(root, 'fixture-backup.json'), 'utf8')
  assert.equal(JSON.parse(text).items[1].detail.enabled, false)
})
await desktop(async function restoreOptional(p) {
  await output(p, '中文回显')
  const restore = async (includeCode) => {
    const { stamp } = await ipc(p, 'restore_backup', { text, apply: false, includeCode })
    return ipc(p, 'restore_backup', { text, apply: true, includeCode, stamp })
  }
  const prior = await ipc(p, 'restore_backup', { text, apply: false, includeCode: false })
  await assert.rejects(
    ipc(p, 'restore_backup', { text, apply: true, includeCode: true, stamp: prior.stamp }),
  )
  assert.deepEqual(await ipc(p, 'ops_list'), [])
  const first = await restore(false)
  assert.equal(first.profiles, 0)
  assert.equal(first.items, 1)
  assert.equal(first.code, 2)
  assert.equal((await ipc(p, 'ops_list'))[0].detail.enabled, false)
  assert.equal((await ipc(p, 'snippets')).length, 0)
  assert.equal((await ipc(p, 'settings')).font, 19)
  await ipc(p, 'save_settings', { settings: { font: 12, sidebar: true } })
  const second = await restore(true)
  assert.equal(second.snippets, 1)
  assert.equal(second.items, 1)
  assert.equal((await ipc(p, 'settings')).font, 12)
  assert.equal((await ipc(p, 'ops_list')).length, 2)
  const [snippet] = await ipc(p, 'snippets')
  assert.equal(snippet.body, 'echo demo')
  assert.equal(snippet.category, '验收')
  assert.equal(snippet.star, true)
  assert.equal(snippet.rank, 7)
  console.log(
    'Extra backup: disabled plugins, opt-in scripts/snippets, preserve existing settings OK',
  )
})
