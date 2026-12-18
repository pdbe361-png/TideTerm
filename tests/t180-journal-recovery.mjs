import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output, tasks } from './desktop.mjs'
import { ipc } from './ops.mjs'
import { createHotJournal, assertRecoveredJournal } from './interrupted-sqlite.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-hot-journal-'))
const filename = join(directory, 'tideterm.db')
const db = new DatabaseSync(filename)
db.exec(
  'CREATE TABLE profiles(id TEXT PRIMARY KEY, body TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1); BEGIN',
)
const put = db.prepare('INSERT INTO profiles(id,body) VALUES(?,?)')
const rows = Array.from({ length: 85 }, (_, i) => {
  const id = randomUUID()
  const body = JSON.stringify({
    id,
    name: 'Recovery fixture ' + i,
    host: 'recover-' + i + '.invalid',
    user: 'root',
    port: 22,
    group: 'Group ' + (i % 4),
    auth: 'password',
    keyPath: '',
    remember: false,
    favorite: false,
    blocked: false,
    jumpId: '',
  })
  put.run(id, body)
  return body
})
db.exec('COMMIT')
db.close()
createHotJournal(filename)

await desktop(
  async function interruptedDatabaseRecovery(p) {
    await output(p, '中文回显')
    await tasks(p, 1)
    const profiles = await ipc(p, 'profiles')
    assert.equal(profiles.length, 85)
    assert.equal(new Set(profiles.map((p) => p.group)).size, 4)
    assert.ok(!existsSync(join(directory, 'recovery')), 'a hot journal is not corruption')
  },
  { directory, graceful: true, startupTimeout: 30000 },
)

const recovered = new DatabaseSync(filename, { readOnly: true })
try {
  assert.deepEqual(
    recovered
      .prepare('SELECT body FROM profiles ORDER BY rowid')
      .all()
      .map((p) => p.body),
    rows,
  )
} finally {
  recovered.close()
}
assertRecoveredJournal(filename)
console.log(
  'T180 SQLite hot-journal recovery after interrupted writer: 85 committed profiles and 64 committed rows retained, no corruption isolation',
)
