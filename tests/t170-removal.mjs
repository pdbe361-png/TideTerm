import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output, tasks } from './desktop.mjs'
import { ipc, click } from './ops.mjs'

const dir = mkdtempSync(join(tmpdir(), 'tideterm-retained-imports-'))
const dbPath = join(dir, 'tideterm.db')
const db = new DatabaseSync(dbPath)
db.exec(
  'CREATE TABLE profiles(id TEXT PRIMARY KEY,body TEXT NOT NULL,rev INTEGER NOT NULL DEFAULT 1); CREATE TABLE import_batches(id TEXT PRIMARY KEY,added INTEGER NOT NULL); CREATE TABLE import_items(source TEXT PRIMARY KEY,batch TEXT NOT NULL,target TEXT NOT NULL)',
)
const rows = []
const batch = randomUUID()
db.prepare('INSERT INTO import_batches VALUES(?,85)').run(batch)
for (let i = 0; i < 85; i++) {
  const profile = {
    id: randomUUID(),
    name: '旧会话 ' + i,
    group: i < 20 ? '组一' : i < 28 ? '组二' : i < 33 ? '组三' : '',
    host: '127.0.0.1',
    port: 2200 + i,
    user: 'root',
    auth: 'password',
    keyPath: '',
    remember: true,
    favorite: false,
    blocked: false,
    jumpId: '',
  }
  rows.push(profile)
  db.prepare('INSERT INTO profiles(id,body) VALUES(?,?)').run(profile.id, JSON.stringify(profile))
  db.prepare('INSERT INTO import_items VALUES(?,?,?)').run(
    'uuid:' + randomUUID(),
    batch,
    profile.id,
  )
}
const before = db.prepare('SELECT * FROM import_items ORDER BY source').all()
db.close()
await desktop(
  async function independentProduct(p) {
    await output(p, '中文回显')
    assert.deepEqual(await ipc(p, 'profiles'), rows)
    assert.equal(await p.getByText(/WindTerm/i).count(), 0)
    for (const command of ['choose_import', 'finish_import', 'undo_import'])
      await assert.rejects(ipc(p, command, {}))
    await click(p, '终端设置')
    await p.getByText('快捷键', { exact: true }).click()
    await p.getByLabel('快捷键方案').selectOption('classic')
    assert.equal(await p.getByText('经典终端快捷键', { exact: true }).count(), 1)
    await click(p, '保存设置')
    await tasks(p, 1)
    assert.deepEqual(await ipc(p, 'profiles'), rows)
  },
  { directory: dir, graceful: true },
)
const after = new DatabaseSync(dbPath, { readOnly: true })
assert.deepEqual(after.prepare('SELECT * FROM import_items ORDER BY source').all(), before)
assert.deepEqual(
  after
    .prepare('SELECT body FROM profiles ORDER BY rowid')
    .all()
    .map((row) => JSON.parse(row.body)),
  rows,
)
after.close()
console.log(
  'T170 migration feature fully removed, 85 historical profiles and source associations identical, classic shortcut scheme retained',
)
