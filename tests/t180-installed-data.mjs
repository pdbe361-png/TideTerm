// Run only the application from the unique installer QA directory.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output, tasks } from './desktop.mjs'
import { click, ipc } from './ops.mjs'
import { createHotJournal, assertRecoveredJournal } from './interrupted-sqlite.mjs'

const install = resolve(process.env.TIDE_INSTALL_DIR || '.')
assert.match(basename(install), /^installed-qa$/)
const phase = process.env.TIDE_INSTALL_PHASE
const version = process.env.TIDE_INSTALL_VERSION
const [major, minor, patch] = version.split('.').map(Number)
const supportsEnglish = major > 1 || (major === 1 && (minor > 0 || patch >= 3))
const data = join(install, 'TideTerm-data')
const database = join(data, 'tideterm.db')
const rows = Array.from({ length: 85 }, (_, i) => ({
  id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
  name: 'Installer fixture ' + i,
  host: 'installer-fixture-' + i + '.invalid',
  user: 'root',
  port: 22,
  group: 'Fixture group ' + (i % 4),
  auth: 'password',
  keyPath: '',
  remember: false,
  favorite: false,
  blocked: false,
  jumpId: '',
}))
const expected = rows.map((p) => JSON.stringify(p))

if (phase === 'first') assert.ok(!existsSync(database))

function populate() {
  const db = new DatabaseSync(database)
  try {
    db.exec('BEGIN IMMEDIATE')
    const insert = db.prepare('INSERT INTO profiles(id,body) VALUES(?,?)')
    for (const p of rows) insert.run(p.id, JSON.stringify(p))
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

function validateStored() {
  const db = new DatabaseSync(database, { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.deepEqual(
      db
        .prepare('SELECT body FROM profiles ORDER BY rowid')
        .all()
        .map((r) => r.body),
      expected,
    )
  } finally {
    db.close()
  }
}

if (phase === 'uninstalled') {
  assert.ok(!existsSync(join(install, 'tideterm.exe')))
  validateStored()
  console.log('T180 uninstall removed application files and retained all 85 synthetic sessions')
} else {
  assert.equal(
    resolve(process.env.TIDE_EXE).toLowerCase(),
    join(install, 'tideterm.exe').toLowerCase(),
  )
  await desktop(
    async function installedRelease(p) {
      const actual = await ipc(p, 'scope_info')
      assert.equal(actual.portable, true)
      assert.equal(actual.version, version)
      assert.equal(resolve(actual.directory).toLowerCase(), data.toLowerCase())
      await output(
        p,
        phase === 'reupgrade' || (phase === 'rollback' && supportsEnglish)
          ? 'Local echo'
          : '中文回显',
      )
      await tasks(p, 1)
      const profiles = await ipc(p, 'profiles')
      const count = phase === 'first' ? 0 : 85
      assert.equal(profiles.length, count)
      assert.equal(new Set(profiles.map((p) => p.group)).size, phase === 'first' ? 0 : 4)
      assert.equal(
        profiles.every((p) => p.user === 'root'),
        true,
      )
      await p.waitForFunction(
        (count) => document.querySelectorAll('.saved .profile').length === count,
        count,
      )
      if (phase === 'upgrade') {
        await click(p, '终端设置')
        await p.getByLabel('界面语言').selectOption('en-US')
        await click(p, '保存设置')
        await p.getByRole('button', { name: 'New SSH connection' }).waitFor()
        assert.equal(await ipc(p, 'ui_language'), 'en-US')
      }
      if (phase === 'rollback' || phase === 'reupgrade')
        assert.equal(JSON.parse(await ipc(p, 'terminal_preferences')).uiLanguage, 'en-US')
      console.log(
        'T180 installed release',
        version,
        phase,
        count,
        'sessions, no automatic remote login',
      )
    },
    { args: ['--portable'], dataDirectory: data, graceful: true, startupTimeout: 30000 },
  )
  if (phase === 'first') populate()
  validateStored()
  if (phase === 'rollback') createHotJournal(database)
  if (phase === 'reupgrade') {
    assertRecoveredJournal(database)
    console.log('T180 final Release installation recovered the interrupted SQLite transaction')
  }
}
