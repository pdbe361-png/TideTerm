// Run only the application from the unique installer QA directory.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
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
const supportsMonitoring = major > 1 || (major === 1 && minor >= 1)
const supportsEditorSelection =
  major > 1 || (major === 1 && (minor > 1 || (minor === 1 && patch >= 1)))
const currentVersion = JSON.parse(readFileSync('package.json', 'utf8'))
  .version.split('.')
  .map(Number)
const monitorUpgrade = currentVersion[0] > 1 || (currentVersion[0] === 1 && currentVersion[1] >= 1)
const editorUpgrade =
  currentVersion[0] > 1 ||
  (currentVersion[0] === 1 &&
    (currentVersion[1] > 1 || (currentVersion[1] === 1 && currentVersion[2] >= 1)))
const deploymentUpgrade =
  currentVersion[0] > 1 || (currentVersion[0] === 1 && currentVersion[1] >= 3)
const supportsDeployment = major > 1 || (major === 1 && minor >= 3)
const deploymentId = '00000000-0000-4000-8001-000000000130'
function checkEditorPreferences(raw) {
  const stored = JSON.parse(raw)
  assert.equal(stored.remoteFileAction, 'external')
  assert.deepEqual(stored.externalEditor, { kind: 'vscode', path: '' })
  assert.equal(stored.restoreLastTabs, true)
}
function checkMonitorPreferences(raw) {
  const stored = JSON.parse(raw).monitor
  assert.equal(stored.interval, 15)
  assert.equal(stored.cpuThreshold, 77)
}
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
    if (deploymentUpgrade && ['upgrade', 'rollback', 'reupgrade', 'uninstalled'].includes(phase)) {
      const record = db
        .prepare('SELECT body FROM deploy_template_versions WHERE id=? AND rev=1')
        .get(deploymentId)
      assert.ok(record?.body.length)
      assert.ok(!Buffer.from(record.body).includes(Buffer.from('Installer deployment fixture')))
    }
    if (phase === 'uninstalled' && (monitorUpgrade || editorUpgrade)) {
      const raw = db.prepare('SELECT body FROM terminal_preferences WHERE id=1').get().body
      if (monitorUpgrade) checkMonitorPreferences(raw)
      if (editorUpgrade) checkEditorPreferences(raw)
    }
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
        if (deploymentUpgrade && supportsDeployment) {
          const deployed = await ipc(p, 'deploy_template_save', {
            template: {
              id: deploymentId,
              rev: 0,
              name: 'Installer deployment fixture',
              members: [rows[0].id],
              environment: '',
              directory: '/opt/fixture',
              artifactName: '',
              newFileMode: 0o644,
              parameters: [],
              preflight: { minFreeMib: 64, service: '', port: null },
              steps: [
                {
                  name: 'Apply',
                  beforePublish: false,
                  confirmBefore: true,
                  body: 'printf fixture-after',
                  timeoutSeconds: 15,
                },
              ],
              schedule: { concurrency: 1, batchSize: 1, timeoutSeconds: 30, stopOnFailure: true },
              approveEachBatch: true,
              approvePublish: false,
              health: [],
              rollback: {
                restoreArtifact: false,
                removeNewArtifact: false,
                script: 'printf fixture-rollback',
                timeoutSeconds: 30,
                checkHealth: false,
              },
            },
          })
          assert.equal(deployed.rev, 1)
        }
        if (supportsMonitoring) {
          await click(p, '打开综合监控')
          const panel = p.locator('.monitor-dashboard')
          await panel.getByText('采样与告警设置', { exact: true }).click()
          await panel.getByLabel('基础采样间隔').selectOption('15')
          await panel.getByLabel('CPU 使用率', { exact: true }).fill('77')
          await panel.getByRole('button', { name: '保存监控设置' }).click()
          await panel.getByText('监控设置已保存。').waitFor()
          assert.equal((await ipc(p, 'monitor_status')).run, null)
          await click(p, '关闭运维中心')
          checkMonitorPreferences(await ipc(p, 'terminal_preferences'))
        }
        await click(p, '终端设置')
        await p.getByLabel('界面语言').selectOption('en-US')
        if (supportsEditorSelection) {
          await click(p, '文件管理')
          await p.getByLabel('本地编辑器', { exact: true }).selectOption('vscode')
          await p.getByLabel('远程文件激活操作').selectOption('external')
          await click(p, '工作区布局')
          await p.getByLabel('恢复上次打开的标签').check()
        }
        await click(p, '保存设置')
        await p.getByRole('button', { name: 'New SSH connection' }).waitFor()
        assert.equal(await ipc(p, 'ui_language'), 'en-US')
      }
      if (phase === 'rollback' || phase === 'reupgrade') {
        const stored = await ipc(p, 'terminal_preferences')
        assert.equal(JSON.parse(stored).uiLanguage, 'en-US')
        if (monitorUpgrade) checkMonitorPreferences(stored)
        if (editorUpgrade) checkEditorPreferences(stored)
        if (phase === 'reupgrade' && deploymentUpgrade && supportsDeployment) {
          const saved = await ipc(p, 'deploy_template_read', { id: deploymentId, rev: 1 })
          assert.equal(saved.name, 'Installer deployment fixture')
          assert.deepEqual(saved.members, [rows[0].id])
          assert.equal(await ipc(p, 'deploy_status'), null)
          console.log('T270 encrypted deployment template preserved across rollback and re-upgrade')
        }
        if (phase === 'reupgrade' && supportsMonitoring) {
          assert.equal((await ipc(p, 'monitor_status')).run, null)
          await click(p, 'Open monitoring overview')
          const panel = p.locator('.monitor-dashboard')
          await panel.getByText('Sampling and alert settings', { exact: true }).click()
          assert.equal(await panel.getByLabel('Resource sample interval').inputValue(), '15')
          assert.equal(
            await panel.getByLabel('CPU utilization', { exact: true }).inputValue(),
            '77',
          )
          await click(p, 'Close operations center')
          console.log(
            'T196 monitoring settings preserved across Windows upgrade and rollback, sampling inactive',
          )
        }
        if (phase === 'reupgrade' && supportsEditorSelection) {
          await click(p, 'Terminal settings')
          await click(p, 'File management')
          assert.equal(await p.getByLabel('Local editor', { exact: true }).inputValue(), 'vscode')
          await click(p, 'Workspace layout')
          assert.equal(await p.getByLabel('Restore last open tabs').isChecked(), true)
          await click(p, 'Cancel')
          console.log('T200 editor preferences preserved across Windows upgrade and rollback')
        }
      }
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
