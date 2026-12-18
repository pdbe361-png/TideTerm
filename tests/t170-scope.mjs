import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { desktop, output } from './desktop.mjs'
import { center, ipc, back } from './ops.mjs'

const root = mkdtempSync(join(tmpdir(), 'TideTerm-scope-'))
const defaultFolder = join(root, 'default')
mkdirSync(defaultFolder)
const executable = resolve(process.env.TIDE_EXE || 'src-tauri/target/debug/tideterm.exe')
const isolatedExe = join(root, 'TideTerm.exe')
copyFileSync(executable, isolatedExe)
copyFileSync(join(dirname(executable), 'WebView2Loader.dll'), join(root, 'WebView2Loader.dll'))
process.env.TIDE_EXE = isolatedExe
const name = 'isolated-test'
const namedFolder = join(defaultFolder, 'profiles', name)
const portableFolder = join(root, 'TideTerm-data')
const profile = {
  id: randomUUID(),
  name: 'fixture-default-only',
  host: '127.0.0.1',
  port: 22,
  user: 'test',
  auth: 'password',
  group: 'fixture-group',
  remember: true,
  keyPath: '',
  favorite: false,
  blocked: false,
  jumpId: '',
}

await desktop(
  async function defaultScope170(page) {
    await ipc(page, 'save_profile', { profile })
    await center(page, '配置与版本')
    await page.getByText('Windows 用户配置 · 默认配置').waitFor()
    const info = await ipc(page, 'scope_info')
    assert.equal(info.portable, false)
    assert.equal(info.directory.toLowerCase(), defaultFolder.toLowerCase())
    assert.equal(info.name, '')
    await assert.rejects(ipc(page, 'open_scope', { portable: false, name: '../escape' }), /profile/)
    await assert.rejects(ipc(page, 'open_scope', { portable: false, name: '' }), /same/)
    const [major, minor, patch] = info.version.split('.').map(Number)
    const nextVersion = `${major}.${minor}.${patch + 1}`
    writeFileSync(
      join(defaultFolder, 'release-fixture.json'),
      JSON.stringify({ tag_name: `v${nextVersion}` }),
    )
    await page.getByRole('button', { name: '检查发布版本' }).click()
    await page.getByText(`可用新版本 ${nextVersion}`).waitFor()
    writeFileSync(
      join(defaultFolder, 'release-fixture.json'),
      JSON.stringify({ tag_name: `v${info.version}` }),
    )
    assert.deepEqual(await ipc(page, 'check_release'), { available: false, version: info.version })
    const file = join(root, 'fixture-package.zip')
    const contents = 'synthetic release bytes'
    writeFileSync(file, contents)
    const expected = createHash('sha256').update(contents).digest('hex')
    assert.equal((await ipc(page, 'verify_release', { expected, testPath: file })).matched, true)
    assert.equal(
      (await ipc(page, 'verify_release', { expected: '0'.repeat(64), testPath: file })).matched,
      false,
    )
    await back(page)
  },
  { directory: defaultFolder, graceful: true },
)

await desktop(
  async function namedScope170(page) {
    await output(page, '中文回显')
    const info = await ipc(page, 'scope_info')
    assert.equal(info.name, name)
    assert.equal(info.directory.toLowerCase(), namedFolder.toLowerCase())
    assert.deepEqual(await ipc(page, 'profiles'), [])
    await ipc(page, 'save_profile', { profile: { ...profile, name: 'fixture-named-only' } })
    assert.equal((await ipc(page, 'profiles'))[0].name, 'fixture-named-only')
  },
  {
    directory: defaultFolder,
    args: ['--profile', name],
    dataDirectory: namedFolder,
    graceful: true,
  },
)

await desktop(
  async function portableScope170(page) {
    const info = await ipc(page, 'scope_info')
    assert.equal(info.portable, true)
    assert.equal(info.directory.toLowerCase(), portableFolder.toLowerCase())
    assert.deepEqual(await ipc(page, 'profiles'), [])
    await ipc(page, 'save_profile', { profile: { ...profile, name: 'fixture-portable-only' } })
  },
  { directory: defaultFolder, args: ['--portable'], dataDirectory: portableFolder, graceful: true },
)

await desktop(
  async function scopeDefaultPreserved170(page) {
    const info = await ipc(page, 'scope_info')
    assert.ok(info.profiles.includes(name))
    assert.equal((await ipc(page, 'profiles'))[0].name, profile.name)
    assert.ok(
      existsSync(join(namedFolder, 'tideterm.db')) &&
        existsSync(join(portableFolder, 'tideterm.db')),
    )
  },
  { directory: defaultFolder, graceful: true },
)
await desktop(
  async function portableRestart170(page) {
    assert.equal((await ipc(page, 'profiles'))[0].name, 'fixture-portable-only')
  },
  { directory: defaultFolder, args: ['--portable'], dataDirectory: portableFolder, graceful: true },
)
console.log(
  'T170 independent default/named/portable databases, path validation, persisted scopes, release comparison and SHA-256 verification OK',
)
