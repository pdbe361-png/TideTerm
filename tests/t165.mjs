import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { desktop, output, tasks } from './desktop.mjs'
import { center, click, ipc, seed } from './ops.mjs'

const secret = 'fixture-only-1.0-口令'
let file, encrypted, original, sourceDir
await desktop(
  async function encryptedExport(p, root) {
    sourceDir = root
    const rows = await seed(p, 85)
    original = {
      ...rows[0],
      group: '备份分组',
      user: 'fixture',
      auth: 'key',
      keyPath: 'C:/fixture/private-never-export.pem',
      remember: true,
    }
    await ipc(p, 'save_profile', { profile: original, expected: rows[0] })
    await ipc(p, 'save_settings', {
      settings: { font: 19, sidebar: true },
      terminal: JSON.stringify({ theme: 'forest', confirmTabClose: false }),
    })
    await ipc(p, 'update_workspace', { change: { op: 'sidebar', width: 319 } })
    await center(p, '配置备份')
    await p.getByText(/使用口令加密备份/).click()
    await p.getByLabel('备份口令', { exact: true }).fill(secret)
    await p.getByLabel('确认备份口令').fill(secret)
    await click(p, '另存为备份')
    await p.getByText('已创建备份 · 85 个会话').waitFor({ timeout: 25000 })
    file = join(root, 'fixture-backup.tidebackup')
    encrypted = readFileSync(file, 'utf8')
    assert.equal(JSON.parse(encrypted).format, 'TideTerm/secure-1')
    assert.doesNotMatch(encrypted, /fixture-only|备份分组|private-never-export|forest/)
    assert.equal(await p.getByLabel('备份口令', { exact: true }).inputValue(), '')
  },
  { graceful: true },
)

await desktop(
  async function encryptedRestore(p) {
    await center(p, '配置备份')
    await p.getByLabel('选择配置备份').setInputFiles(file)
    await p.getByLabel('解密备份口令').fill('incorrect fixture password')
    await click(p, '预览恢复')
    await p.getByText(/备份口令错误/).waitFor({ timeout: 25000 })
    assert.equal((await ipc(p, 'profiles')).length, 0)
    await p.getByLabel('解密备份口令').fill(secret)
    await click(p, '预览恢复')
    await p.getByText(/新增 85 个会话/).waitFor({ timeout: 25000 })
    assert.equal((await ipc(p, 'profiles')).length, 0)
    await click(p, '确认恢复')
    await p.getByText(/已恢复 85 个会话/).waitFor({ timeout: 25000 })
    const rows = await ipc(p, 'profiles')
    assert.equal(rows.length, 85)
    const restored = rows.find((v) => v.id === original.id)
    assert.equal(restored.group, original.group)
    assert.equal(restored.user, original.user)
    assert.equal(restored.keyPath, '')
    assert.equal(restored.remember, false)
    assert.equal(JSON.parse(await ipc(p, 'terminal_preferences')).theme, 'forest')
    assert.equal((await ipc(p, 'workspace_preferences')).sidebarWidth, 319)
    assert.equal((await ipc(p, 'settings')).font, 19)
    await tasks(p, 1)
    const tamper = JSON.parse(encrypted)
    const bytes = Buffer.from(tamper.data, 'base64')
    bytes[0] ^= 1
    tamper.data = bytes.toString('base64')
    await assert.rejects(
      ipc(p, 'restore_backup', {
        text: JSON.stringify(tamper),
        password: secret,
        includeCode: false,
        apply: false,
      }),
    )
    assert.equal((await ipc(p, 'profiles')).length, 85)
  },
  { graceful: true },
)

await desktop(
  async function versionRecovery(p) {
    await output(p, '中文回显')
    const first = await ipc(p, 'config_snapshots', { op: 'list' })
    assert.equal(first.automatic.length, 1)
    const automatic = first.automatic[0]
    assert.ok(
      !readFileSync(join(sourceDir, 'automatic-snapshots', automatic + '.bin')).includes(
        Buffer.from('备份分组'),
      ),
    )
    const changed = {
      ...original,
      name: '临时更名',
      group: '临时分组',
      keyPath: 'C:/fixture/current-private.pem',
      remember: false,
    }
    await ipc(p, 'save_profile', { profile: changed, expected: original })
    await ipc(p, 'save_settings', {
      settings: { font: 15, sidebar: false },
      terminal: JSON.stringify({ theme: 'dusk' }),
    })
    let preview = await ipc(p, 'config_snapshots', {
      op: 'preview',
      key: automatic,
      automatic: true,
      replaceExisting: true,
    })
    assert.equal(preview.report.updatedProfiles, 1)
    const another = { ...changed, group: '并发编辑' }
    await ipc(p, 'save_profile', { profile: another, expected: changed })
    await assert.rejects(
      ipc(p, 'config_snapshots', {
        op: 'apply',
        key: automatic,
        automatic: true,
        replaceExisting: true,
        stamp: preview.report.stamp,
      }),
    )
    assert.equal((await ipc(p, 'profiles')).find((q) => q.id === original.id).group, '并发编辑')
    preview = await ipc(p, 'config_snapshots', {
      op: 'preview',
      key: automatic,
      automatic: true,
      replaceExisting: true,
    })
    await ipc(p, 'config_snapshots', {
      op: 'apply',
      key: automatic,
      automatic: true,
      replaceExisting: true,
      stamp: preview.report.stamp,
    })
    const recovered = (await ipc(p, 'profiles')).find((q) => q.id === original.id)
    assert.equal(recovered.name, original.name)
    assert.equal(recovered.group, original.group)
    assert.equal(recovered.keyPath, changed.keyPath)
    assert.equal(recovered.remember, changed.remember)
    assert.equal(JSON.parse(await ipc(p, 'terminal_preferences')).theme, 'forest')
    assert.equal((await ipc(p, 'settings')).font, 19)
    assert.equal((await ipc(p, 'config_snapshots', { op: 'auto-off' })).automaticEnabled, false)
    assert.equal((await ipc(p, 'config_snapshots', { op: 'auto-on' })).automaticEnabled, true)
    assert.equal(readdirSync(join(sourceDir, 'automatic-snapshots')).length, 1)
  },
  { directory: sourceDir, graceful: true },
)

console.log(
  'T165 encrypted backup (85 profiles), wrong password and tamper rejected, complete settings restored, version snapshot, stale metadata conflict and credential binding preservation OK',
)
