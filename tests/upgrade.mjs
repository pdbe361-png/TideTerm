import { desktop, tasks, output } from './desktop.mjs'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

// Minimal 0.1.0 database, deliberately missing both the 'snippets' table and the new jumpId field.
const directory = mkdtempSync(join(tmpdir(), 'TideTerm-upgrade-'))
const filename = join(directory, 'tideterm.db')
const db = new DatabaseSync(filename)
db.exec(
  'CREATE TABLE profiles(id TEXT PRIMARY KEY,body TEXT NOT NULL,rev INTEGER NOT NULL DEFAULT 1)',
)
const add = db.prepare('INSERT INTO profiles(id,body) VALUES(?,?)')
const raw = Array.from({ length: 85 }, (_, i) => {
  const id = randomUUID()
  const body = JSON.stringify({
    id,
    name: 'Fixture ' + i,
    host: 'test-' + i + '.invalid',
    user: 'root',
    port: 22,
    group: 'Group ' + (i % 7),
    keyPath: '',
    auth: 'password',
    favorite: false,
    remember: true,
    blocked: false,
  })
  add.run(id, body)
  return body
})
db.close()
await desktop(
  async function upgrade(page) {
    await output(page, '中文回显')
    await page.waitForFunction(() => document.querySelectorAll('.profile').length === 85)
    assert.equal(await page.locator('.saved details').count(), 7)
    await tasks(page, 1)
    const info = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('profiles'))
    assert.ok(info.every((p) => p.user === 'root' && p.remember && p.jumpId === ''))
    assert.equal(await page.locator('.tab').count(), 1)
    assert.deepEqual(await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('snippets')), [])
    await page.getByPlaceholder('搜索会话、地址或分组').fill('test-84.invalid')
    assert.equal(await page.locator('.profile').count(), 1)
  },
  { directory, graceful: true },
)
const after = new DatabaseSync(filename, { readOnly: true })
assert.deepEqual(
  after
    .prepare('SELECT body FROM profiles ORDER BY rowid')
    .all()
    .map((p) => p.body),
  raw,
)
after.close()
console.log(
  'Upgrade OK: 85 synthetic profiles in 7 groups, root + remember, no rewrite or auto-connect',
)
