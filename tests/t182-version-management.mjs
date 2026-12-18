import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, tasks, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { center, click, ipc } from './ops.mjs'

const current = JSON.parse(readFileSync('package.json', 'utf8')).version
const previous = '1.0.3'
const versions = [current, previous, '1.0.2']
const name = (version) => 'TideTerm_' + version + '_x64-setup.exe'
const sha = (filename) => createHash('sha256').update(readFileSync(filename)).digest('hex')
const marker = (root) => join(root, 'maintenance-result.json')
const panel = (p) => p.locator('.version-management')
const fixtureRecord = (root) => join(root, 'maintenance-installation.json')

function createArchives(root) {
  const archiveRoot = join(root, 'local-archives')
  mkdirSync(archiveRoot, { recursive: true })
  for (const version of versions) {
    const source = resolve('artifacts', version)
    const archive = join(archiveRoot, version)
    mkdirSync(archive, { recursive: true })
    copyFileSync(join(source, name(version)), join(archive, name(version)))
    copyFileSync(join(source, 'SHA256SUMS.txt'), join(archive, 'SHA256SUMS.txt'))
  }
  return archiveRoot
}

function registerFixture(root, version) {
  const directory = join(root, 'fixture-installed')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'tideterm.exe'), 'Synthetic registered executable')
  const uninstaller = join(directory, 'uninstall.exe')
  const nsis = Buffer.alloc(1024)
  nsis.write('MZ', 0)
  nsis.writeUInt32LE(1, 512)
  Buffer.from([0xef, 0xbe, 0xad, 0xde]).copy(nsis, 516)
  nsis.write('NullsoftInst', 520)
  nsis.writeUInt32LE(64, 532)
  nsis.writeUInt32LE(512, 536)
  writeFileSync(uninstaller, nsis)
  writeFileSync(fixtureRecord(root), JSON.stringify({ version, directory, uninstaller }))
  return { version, directory, uninstaller }
}

async function openPanel(p, english = false) {
  if (english) {
    await click(p, 'Operations center')
    await click(p, 'Configuration & versions')
  } else {
    await center(p, '配置与版本')
  }
  await panel(p)
    .getByRole('heading', {
      name: english ? 'Installation and version management' : '安装与版本管理',
    })
    .waitFor()
  await panel(p)
    .getByLabel(english ? 'Locally archived versions' : '本地已归档版本')
    .waitFor()
}

async function choose(p, version, english = false) {
  const ui = panel(p)
  await ui
    .getByLabel(english ? 'Locally archived versions' : '本地已归档版本')
    .selectOption(version)
  await ui
    .getByRole('button', { name: english ? 'Select archived version' : '选择归档版本' })
    .click()
  await ui.locator('.archive-picker button:not([disabled])').waitFor()
  await ui.getByText(english ? 'SHA-256 matches' : 'SHA-256 一致', { exact: true }).waitFor()
}

async function consent(p, action, english = false) {
  const ui = panel(p)
  const checkbox = ui.getByLabel(
    english
      ? 'I have verified that the installer and SHA-256 are from a trusted release source.'
      : '我已核对安装包及 SHA-256 来自可信的发布渠道。',
  )
  const button = ui.getByRole('button', { name: action, exact: true })
  assert.equal(await button.isDisabled(), true)
  await checkbox.check()
  await button.click()
  await p.locator('.window-guard').waitFor()
}

async function finish(p, root, app, stopping, action, version, english = false) {
  stopping()
  await p
    .locator('.window-guard')
    .getByRole('button', {
      name: english ? 'Back up and exit' : '备份并退出',
    })
    .click()
    .catch((error) => {
      if (!error.message.includes('Target page, context or browser has been closed')) throw error
    })
  for (let i = 0; i < 100 && app.exitCode === null; i++) await delay(100)
  assert.equal(app.exitCode, 0)
  const result = JSON.parse(readFileSync(marker(root), 'utf8'))
  assert.equal(result.action, action)
  assert.equal(result.version, version)
  assert.ok(result.snapshot && existsSync(join(root, 'snapshots', result.snapshot + '.bin')))
  return result.snapshot
}

let firstDirectory, snapshot
await fixture(async (env) => {
  await env.cmd('native')
  await desktop(async function versionInstall(p, root, app, stopping) {
    firstDirectory = root
    const archiveRoot = createArchives(root)
    await login(p, env, 'password', true, false, true, 'Version fixture SSH')
    assert.equal((await ipc(p, 'maintenance_status')).installedVersion, null)
    await openPanel(p)
    await panel(p).getByText('尚未安装', { exact: true }).waitFor()
    assert.equal(await panel(p).getByRole('button', { name: '卸载已安装版本' }).isDisabled(), true)
    await choose(p, current)
    await panel(p).getByText('未找到 Authenticode 签名', { exact: true }).waitFor()
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 820,
      height: 530,
      deviceScaleFactor: 1.5,
      mobile: false,
    })
    const installButton = panel(p).getByRole('button', { name: '安装 TideTerm', exact: true })
    await installButton.scrollIntoViewIfNeeded()
    const bounds = await installButton.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return {
        x: rect.x,
        y: rect.y,
        right: rect.right,
        bottom: rect.bottom,
        width: innerWidth,
        height: innerHeight,
      }
    })
    assert.ok(
      bounds.x >= -1 &&
        bounds.y >= -1 &&
        bounds.right <= bounds.width + 1 &&
        bounds.bottom <= bounds.height + 1,
    )
    await cdp.send('Emulation.clearDeviceMetricsOverride')
    const expected = panel(p).getByLabel('预期 SHA-256', { exact: true })
    const matching = await expected.inputValue()
    assert.equal(matching, sha(join(archiveRoot, current, name(current))))
    await expected.fill('0'.repeat(64))
    await panel(p).getByRole('button', { name: '重新校验安装包' }).click()
    await panel(p).getByText('SHA-256 不一致', { exact: true }).waitFor()
    assert.equal(await panel(p).getByRole('button', { name: '安装 TideTerm' }).isDisabled(), true)
    await expected.fill(matching)
    await panel(p).getByRole('button', { name: '重新校验安装包' }).click()
    await panel(p).getByText('SHA-256 一致', { exact: true }).waitFor()
    await consent(p, '安装 TideTerm')
    await p.locator('.window-guard').getByRole('button', { name: '取消' }).click()
    await tasks(p, 2)
    assert.equal(existsSync(marker(root)), false)

    // Reject a renamed program and a package with a mismatched file version.
    const scratch = join(root, 'invalid-setup')
    mkdirSync(scratch)
    const wrong = join(scratch, name(current))
    copyFileSync(resolve('artifacts', current, 'TideTerm/TideTerm.exe'), wrong)
    await assert.rejects(
      ipc(p, 'maintenance_select_setup', { testPath: wrong, expected: sha(wrong) }),
      /installer/,
    )
    copyFileSync(join(archiveRoot, previous, name(previous)), wrong)
    await assert.rejects(
      ipc(p, 'maintenance_select_setup', { testPath: wrong, expected: sha(wrong) }),
      /installer/,
    )
    copyFileSync(join(archiveRoot, current, name(current)), wrong)
    const prepared = await ipc(p, 'maintenance_select_setup', {
      testPath: wrong,
      expected: sha(wrong),
    })
    const changed = readFileSync(wrong)
    changed[changed.length - 100] ^= 1
    writeFileSync(wrong, changed)
    await assert.rejects(ipc(p, 'maintenance_run', { token: prepared.token }), /changed/)
    assert.equal(existsSync(marker(root)), false)
    await tasks(p, 2)
    await assert.rejects(ipc(p, 'maintenance_run', { token: 'unknown' }), /stale/)
    await choose(p, current)
    await consent(p, '安装 TideTerm')
    snapshot = await finish(p, root, app, stopping, 'install', current)
    assert.equal((await env.cmd('stats')).auth, 1)
    console.log(
      'T182–T184 install selection, invalid file, checksum, tamper, cancel, live SSH guard and snapshot OK',
    )
  })
})

await desktop(
  async function versionSnapshot(p, root) {
    const profiles = await ipc(p, 'profiles')
    assert.equal(profiles.length, 1)
    const list = await ipc(p, 'config_snapshots', { op: 'list' })
    assert.ok(list.keys.includes(snapshot))
    const preview = (await ipc(p, 'config_snapshots', { op: 'preview', key: snapshot })).report
    assert.ok(preview && preview.profiles + preview.skipped >= 1)
    assert.ok(readdirSync(join(root, 'snapshots')).includes(snapshot + '.bin'))
  },
  { directory: firstDirectory, graceful: true },
)

await desktop(async function versionUpgrade(p, root, app, stopping) {
  createArchives(root)
  const registered = registerFixture(root, previous)
  await openPanel(p)
  assert.equal((await ipc(p, 'maintenance_status')).installedVersion, previous)
  assert.equal(await panel(p).getByRole('button', { name: '卸载已安装版本' }).isEnabled(), true)
  await choose(p, previous)
  await panel(p).getByRole('button', { name: '重新安装', exact: true }).waitFor()
  await choose(p, current)
  // The installed version can change between preview and execution.
  const candidate = await ipc(p, 'maintenance_select_setup', { archive: current })
  registerFixture(root, '1.0.2')
  await assert.rejects(ipc(p, 'maintenance_run', { token: candidate.token }), /stale/)
  assert.equal(existsSync(marker(root)), false)
  writeFileSync(fixtureRecord(root), JSON.stringify(registered))
  await choose(p, current)
  await consent(p, '升级版本')
  await finish(p, root, app, stopping, 'upgrade', current)
  console.log('T183 upgrade and changed registry protection OK')
})

await desktop(async function versionRollback(p, root, app, stopping) {
  createArchives(root)
  registerFixture(root, current)
  await output(p, '中文回显')
  await click(p, '终端设置')
  await p.getByLabel('界面语言').selectOption('en-US')
  await click(p, '保存设置')
  await p.getByRole('button', { name: 'New SSH connection' }).waitFor()
  await openPanel(p, true)
  await choose(p, previous, true)
  await consent(p, 'Roll back version', true)
  await finish(p, root, app, stopping, 'rollback', previous, true)
  console.log('T183 rollback and English version management UI OK')
})

await desktop(async function versionUninstall(p, root, app, stopping) {
  createArchives(root)
  const registered = registerFixture(root, current)
  // Only the uninstaller in the registered installation directory is accepted.
  writeFileSync(
    fixtureRecord(root),
    JSON.stringify({
      ...registered,
      uninstaller: join(root, 'other.exe'),
    }),
  )
  assert.equal((await ipc(p, 'maintenance_status')).canUninstall, false)
  await assert.rejects(ipc(p, 'maintenance_prepare_uninstall'), /not_installed/)
  writeFileSync(fixtureRecord(root), JSON.stringify(registered))
  await openPanel(p)
  await panel(p).getByRole('button', { name: '卸载已安装版本' }).click()
  await p.locator('.window-guard').waitFor()
  await finish(p, root, app, stopping, 'uninstall', current)
  console.log('T184 registered uninstaller validation and protected handoff OK')
})
