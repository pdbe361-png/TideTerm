import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

export function createHotJournal(filename) {
  const db = new DatabaseSync(filename)
  try {
    db.exec(
      'PRAGMA journal_mode=DELETE; CREATE TABLE crash_probe(id INTEGER PRIMARY KEY, data BLOB NOT NULL); BEGIN',
    )
    const probe = db.prepare('INSERT INTO crash_probe(data) VALUES(zeroblob(8192))')
    for (let i = 0; i < 64; i++) probe.run()
    db.exec('COMMIT')
  } finally {
    db.close()
  }

  // Deliberately terminate a separate SQLite writer without committing.
  // A tiny cache forces dirty pages to spill while the rollback journal exists.
  const writer = [
    'import os, sqlite3, sys',
    'db=sqlite3.connect(sys.argv[1])',
    'db.execute("PRAGMA journal_mode=DELETE")',
    'db.execute("PRAGMA synchronous=FULL")',
    'db.execute("PRAGMA cache_size=2")',
    'db.execute("PRAGMA cache_spill=ON")',
    'db.execute("BEGIN IMMEDIATE")',
    'db.execute("DELETE FROM profiles")',
    'db.execute("UPDATE crash_probe SET data=randomblob(8192)")',
    'os._exit(0)',
  ].join('\n')
  execFileSync('python', ['-c', writer, filename], { windowsHide: true })
  const journal = filename + '-journal'
  assert.ok(existsSync(journal) && statSync(journal).size > 512)
  assert.throws(() => {
    const reader = new DatabaseSync(filename, { readOnly: true })
    try {
      reader.prepare('SELECT COUNT(*) FROM profiles').get()
    } finally {
      reader.close()
    }
  }, /read.?only/i)
}

export function assertRecoveredJournal(filename) {
  const recovered = new DatabaseSync(filename, { readOnly: true })
  try {
    assert.equal(recovered.prepare('PRAGMA quick_check').get().quick_check, 'ok')
    assert.equal(
      recovered.prepare('SELECT COUNT(*) AS n FROM crash_probe WHERE data=zeroblob(8192)').get().n,
      64,
    )
  } finally {
    recovered.close()
  }
  assert.equal(existsSync(filename + '-journal'), false)
}
