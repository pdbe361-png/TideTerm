import { desktop, output } from './desktop.mjs'
import { ipc } from './ops.mjs'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const directory = mkdtempSync(join(tmpdir(), 'TideTerm-history-upgrade-'))
const filename = join(directory, 'tideterm.db')
const before = new DatabaseSync(filename)
before.exec(`
CREATE TABLE history_item(scope TEXT NOT NULL, command TEXT NOT NULL, uses INTEGER NOT NULL, recent INTEGER NOT NULL, star INTEGER NOT NULL DEFAULT 0, category TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', PRIMARY KEY(scope,command));
CREATE TABLE history_policy(scope TEXT PRIMARY KEY);
CREATE TABLE command_archive(id INTEGER PRIMARY KEY,scope TEXT NOT NULL,command TEXT NOT NULL,body TEXT NOT NULL,recent INTEGER NOT NULL);
INSERT INTO history_policy VALUES('echo');
INSERT INTO history_item VALUES('echo','echo fixture-command',4,321,1,'fixture-category','fixture-note');
INSERT INTO command_archive VALUES(5,'echo','fixture-archive','fixture-output',123);
`)
before.close()
const run = async (again) =>
  desktop(
    async function historyUpgrade(p) {
      await output(p, '中文回显')
      const scope = 'echo'
      const data = await ipc(p, 'journal', { scope, request: { op: 'read' } })
      assert.ok(data.enabled)
      const item = data.entries.find((e) => e.star)
      assert.equal(item.text, 'echo fixture-command')
      assert.equal(item.count, 4)
      assert.equal(item.category, 'fixture-category')
      assert.equal(item.help, 'fixture-note')
      assert.equal(data.archives.length, 1)
      assert.equal(data.archives[0].text, 'fixture-archive')
      assert.equal(
        await ipc(p, 'archived_output', { scope, id: data.archives[0].id }),
        'fixture-output',
      )
      if (!again)
        await ipc(p, 'journal', { scope, request: { op: 'hit', command: 'echo fixture-new' } })
      else assert.equal(data.entries[0].text, 'echo fixture-new')
    },
    { directory, graceful: true },
  )
await run(false)
await run(true)
const db = new DatabaseSync(filename, { readOnly: true })
for (const table of ['history_item', 'command_archive'])
  assert.equal(db.prepare('SELECT count(*) AS n FROM ' + table).get().n, 0)
for (const table of ['protected_journal', 'protected_output'])
  assert.equal(db.prepare('SELECT typeof(payload) AS type FROM ' + table).get().type, 'blob')
db.close()
assert.equal(readFileSync(filename).includes(Buffer.from('fixture-')), false)
console.log(
  'T81 disk upgrade + two launches preserve metadata and archive, no fixture strings in test database',
)
