// Use the real archived 1.3.0 and new portable program with one disposable data directory.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import { bindings } from './deploy.mjs'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const oldVersion = '1.3.0'
const oldProgram = resolve('artifacts', oldVersion, 'TideTerm')
const newProgram = resolve(
  process.env.TIDE_PUBLIC_PROGRAM || join('artifacts', version, 'TideTerm'),
)
const directory = mkdtempSync(join(tmpdir(), 'TideTerm-network-rollback-'))
const options = {
  args: ['--portable'],
  dataDirectory: join(directory, 'TideTerm-data'),
  graceful: true,
  startupTimeout: 30000,
}
const program = join(directory, 'TideTerm.exe')
process.env.TIDE_EXE = program
function install(source) {
  copyFileSync(join(source, 'TideTerm.exe'), program)
  const loader = join(directory, 'WebView2Loader.dll')
  if (existsSync(join(source, 'WebView2Loader.dll')))
    copyFileSync(join(source, 'WebView2Loader.dll'), loader)
  else if (existsSync(loader)) rmSync(loader)
}

await fixture(async (env) => {
  const proxyId = randomUUID()
  const templateId = randomUUID()
  install(newProgram)
  await desktop(async function networkRollbackNew(p) {
    assert.equal((await ipc(p, 'scope_info')).version, version)
    await login(p, env, 'password', true, false, true, 'Rollback direct fixture')
    const [binding] = await bindings(p)
    await ipc(p, 'tunnel_template_save', {
      id: binding.id,
      template: {
        id: templateId,
        rev: 0,
        name: 'Rollback fixture tunnel',
        autoRestore: true,
        spec: { mode: 'local', listenPort: 0, targetHost: '127.0.0.1', targetPort: 22 },
      },
    })
    const profile = {
      id: proxyId,
      name: 'Rollback proxy fixture',
      host: '127.0.0.1',
      port: env.port,
      user: 'test',
      auth: 'password',
      group: '',
      keyPath: '',
      favorite: false,
      remember: false,
      blocked: false,
      jumpId: '',
      proxy: {
        kind: 'socks5',
        host: '127.0.0.1',
        port: env.port,
        user: '',
        remember: false,
        blocked: false,
      },
    }
    await ipc(p, 'save_profile', { profile })
    const saved = (await ipc(p, 'profiles')).find((r) => r.id === proxyId)
    assert.equal(saved.blocked, true)
    assert.equal(saved.proxy.blocked, false)
  }, options)

  install(oldProgram)
  const before = (await env.cmd('stats')).accepted
  await desktop(async function networkRollbackOld(p) {
    assert.equal((await ipc(p, 'scope_info')).version, oldVersion)
    const profile = (await ipc(p, 'profiles')).find((r) => r.id === proxyId)
    assert.equal(profile.blocked, true)
    assert.equal(profile.proxy, undefined)
    await p.locator('.profile').getByText('Rollback proxy fixture').dblclick()
    await p.getByRole('heading', { name: '编辑会话' }).waitFor()
    await p.getByRole('button', { name: '取消', exact: true }).click()
    assert.equal((await env.cmd('stats')).accepted, before)
  }, options)

  install(newProgram)
  await desktop(async function networkReupgrade(p) {
    const profile = (await ipc(p, 'profiles')).find((r) => r.id === proxyId)
    assert.equal(profile.proxy.kind, 'socks5')
    assert.equal(profile.proxy.blocked, false)
    await p.locator('.profile').getByText('Rollback direct fixture').dblclick()
    await p.locator('form input[type=password]').fill(env.password)
    await click(p, '登录')
    await output(p, 'TEST password READY')
    const [binding] = await bindings(p)
    const [template] = await ipc(p, 'tunnel_templates', { id: binding.id })
    assert.equal(template.id, templateId)
    assert.equal(template.autoRestore, true)
  }, options)
  console.log(
    version +
      ' -> ' +
      oldVersion +
      ' -> ' +
      version +
      ': proxy fail-closed in prior binary and persisted encrypted tunnel template verified',
  )
})
