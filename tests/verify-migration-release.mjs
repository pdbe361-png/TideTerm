// Production vault verification using only an isolated portable namespace and
// one synthetic loopback account. The imported credential is removed at teardown.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const version = process.argv[2] || '1.5.0'
const debug = resolve(process.env.TIDE_DEBUG_EXE || 'src-tauri/target/debug/tideterm.exe')
const release = resolve('artifacts', version, 'TideTerm')
const program = mkdtempSync(join(tmpdir(), 'TideTerm-vault-150-'))
for (const name of ['TideTerm.exe', 'WebView2Loader.dll']) {
  const file = join(release, name)
  if (existsSync(file)) copyFileSync(file, join(program, name))
}
const data = join(program, 'TideTerm-data')
const password = 'fixture-only-production-package'
const master = 'fixture-only-production-master'
const options = {
  ids: null,
  decisions: {},
  preferences: false,
  code: false,
  tools: false,
  credentials: true,
}
let envelope, id
await fixture(async (env) => {
  process.env.TIDE_EXE = debug
  await desktop(
    async function fixtureVaultExport(p, root) {
      await login(
        p,
        env,
        'password',
        true,
        false,
        true,
        'Production vault fixture',
        true,
        'Fixture',
      )
      const [profile] = await ipc(p, 'profiles')
      id = profile.id
      writeFileSync(
        join(root, 'hello-fixture.json'),
        JSON.stringify({ availability: 'available', result: 'verified' }),
      )
      const report = await ipc(p, 'migration_export', {
        options: {
          ids: [id],
          preferences: false,
          code: false,
          tools: false,
          credentials: true,
          sync: false,
        },
        password,
        master: null,
        openssh: false,
      })
      assert.equal(report.sshCredentials, 1)
      envelope = readFileSync(join(root, 'fixture-migration.tideconfig'), 'utf8')
      assert.ok(!envelope.includes(env.password))
    },
    { startupTimeout: 15000 },
  )
  process.env.TIDE_EXE = join(program, 'TideTerm.exe')
  await desktop(
    async function productionCredential150(p) {
      const scope = await ipc(p, 'scope_info')
      assert.equal(scope.portable, true)
      assert.equal(scope.version, version)
      assert.equal(resolve(scope.directory).toLowerCase(), resolve(data).toLowerCase())
      assert.equal((await ipc(p, 'profiles')).length, 0)
      await ipc(p, 'security_configure', {
        enabled: true,
        idleMinutes: 0,
        password: master,
        current: null,
        hello: false,
        english: false,
      })
      const args = { text: envelope, password, openssh: false, options, stamp: null, master: null }
      try {
        const manifest = await ipc(p, 'migration_import', args)
        assert.equal(manifest.sshCredentials, 1)
        const result = await ipc(p, 'migration_import', { ...args, stamp: manifest.stamp, master })
        assert.equal(result.restoredCredentials, 1)
        await p.reload()
        await p
          .locator('.profile')
          .getByText('Production vault fixture', { exact: true })
          .dblclick()
        await click(p, '信任并保存')
        await output(p, 'TEST password READY')
        assert.equal(await p.locator('form input[type=password]').count(), 0)
        console.log(
          'T279 actual signed-build binary verified encrypted fixture credentials through native isolated Windows Credential Manager and real loopback login',
        )
      } finally {
        const profile = (await ipc(p, 'profiles')).find((r) => r.id === id)
        if (profile?.remember) {
          await ipc(p, 'save_profile', {
            profile: { ...profile, remember: false },
            expected: profile,
          })
          assert.equal((await ipc(p, 'profiles')).find((r) => r.id === id).remember, false)
          console.log('T279 production fixture credential removed from isolated vault')
        }
      }
    },
    { args: ['--portable'], dataDirectory: data, startupTimeout: 30000 },
  )
})
