import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { proxyFixture } from './proxy-fixture.mjs'
import { center, click, eventually, ipc } from './ops.mjs'
import { bindings } from './deploy.mjs'

const passphrase = 'synthetic fixture migration envelope 150'
const opts = (ids, credentials = true) => ({
  ids,
  preferences: true,
  code: false,
  tools: true,
  credentials,
  sync: false,
})
const imports = (decisions = {}, credentials = true) => ({
  ids: null,
  decisions,
  preferences: false,
  code: false,
  tools: true,
  credentials,
})
const fixtureHello = (root, result) =>
  writeFileSync(
    join(root, 'hello-fixture.json'),
    JSON.stringify({ availability: 'available', result }),
  )
const profile = (index, overrides = {}) => ({
  id: randomUUID(),
  name: 'Migration node ' + index,
  group: 'Migration group ' + (index % 3),
  host: 'node-' + index + '.invalid',
  port: 22,
  user: 'fixture',
  auth: 'password',
  keyPath: '',
  remember: false,
  blocked: false,
  favorite: false,
  jumpId: '',
  ...overrides,
})

await fixture((env) =>
  proxyFixture('httpConnect', env, ['proxy-target.invalid'], async (proxy) => {
    let envelope, source, direct, proxied, conflict, meta
    await desktop(
      async function migrationExport150(p, root) {
        await login(
          p,
          env,
          'password',
          true,
          false,
          true,
          'Migration direct',
          true,
          'Migration group 0',
        )
        const [bound] = await bindings(p)
        const [first] = await ipc(p, 'profiles')
        direct = first
        await click(p, '新建 SSH 连接')
        await p.getByPlaceholder('默认使用主机地址').fill('Migration proxy')
        await p.getByPlaceholder('IP 或域名').fill('proxy-target.invalid')
        await p.locator('input[type=number]').fill(String(env.port))
        await p.getByPlaceholder('登录用户').fill('test')
        await p.getByLabel('代理方式').selectOption('httpConnect')
        await p.getByLabel('代理地址').fill('127.0.0.1')
        await p.getByLabel('代理端口').fill(String(proxy.port))
        await p.getByLabel('代理用户名（可选）').fill(proxy.user)
        await p.getByText('保存会话', { exact: true }).click()
        await p.getByLabel('记住代理密码').check()
        await p.getByLabel('在系统凭据库记住密码').check()
        await click(p, '连接')
        await p.getByLabel('代理密码', { exact: true }).fill(proxy.password)
        await click(p, '登录')
        await click(p, '信任并保存')
        await p.locator('form input[type=password]').fill(env.password)
        await click(p, '登录')
        await output(p, 'TEST password READY')
        proxied = (await ipc(p, 'profiles')).find((p) => p.name === 'Migration proxy')
        assert.ok(proxied.remember && proxied.proxy.remember)
        const rows = Array.from({ length: 83 }, (_, i) => profile(i))
        conflict = rows[0]
        meta = rows[1]
        rows[2].jumpId = conflict.id
        rows[3].jumpId = rows[2].id
        for (const row of rows) await ipc(p, 'save_profile', { profile: row })
        source = await ipc(p, 'profiles')
        assert.equal(source.length, 85)
        await ipc(p, 'ops_put', {
          item: {
            id: randomUUID(),
            name: 'Migration project',
            rev: 0,
            detail: { kind: 'project', members: [direct.id, rows[3].id] },
          },
        })
        await ipc(p, 'batch_catalog_put', {
          item: {
            id: randomUUID(),
            name: 'Migration targets',
            rev: 0,
            detail: { kind: 'targets', members: [direct.id, rows[3].id] },
          },
        })
        await ipc(p, 'tunnel_template_save', {
          id: bound.id,
          template: {
            id: randomUUID(),
            rev: 0,
            name: 'Migration tunnel',
            spec: { mode: 'local', listenPort: 10080, targetHost: '127.0.0.1', targetPort: 80 },
            autoRestore: true,
          },
        })
        await ipc(p, 'session_templates', {
          save: {
            id: randomUUID(),
            name: 'Migration session template',
            group: 'Migration group 1',
            user: 'fixture',
            port: 22,
            env: '测试',
            tags: 'fixture',
            owner: '',
          },
          remove: null,
        })
        await ipc(p, 'monitor_archive_settings', {
          save: { enabled: false, days: 14, budgetMib: 16 },
        })
        await ipc(p, 'ops_put', {
          item: {
            id: randomUUID(),
            name: 'Migration v2 plugin',
            rev: 0,
            detail: {
              kind: 'plugin',
              enabled: true,
              version: '1.0.0',
              rules: [],
              completions: [{ text: 'fixture-status', help: 'fixture status' }],
              tools: [],
            },
          },
        })
        fixtureHello(root, 'canceled')
        const args = {
          options: opts(source.map((p) => p.id)),
          password: passphrase,
          master: null,
          openssh: false,
        }
        await assert.rejects(ipc(p, 'migration_export', args), /hello_canceled/)
        assert.equal(existsSync(join(root, 'fixture-migration.tideconfig')), false)
        fixtureHello(root, 'verified')
        const result = await ipc(p, 'migration_export', args)
        assert.equal(result.profiles, 85)
        assert.equal(result.sshCredentials, 2)
        assert.equal(result.proxyCredentials, 1)
        envelope = readFileSync(join(root, 'fixture-migration.tideconfig'), 'utf8')
        assert.equal(JSON.parse(envelope).format, 'TideTerm/secure-1')
        for (const synthetic of [env.password, proxy.password, 'proxy-target.invalid'])
          assert.ok(!envelope.includes(synthetic))
        await assert.rejects(ipc(p, 'migration_export', { ...args, password: null }), /password/)
        await p.reload()
        await p.locator('.profile').first().waitFor()
        await center(p, '配置备份')
        await click(p, '跨设备配置与凭据迁移')
        await p.getByText('迁移已记住的 SSH 登录密码和代理密码', { exact: true }).waitFor()
        assert.equal(await p.locator('.migration-list .entry').count(), 85)
        await click(p, '多设备同步目录')
        await click(p, '选择同步目录')
        await p.getByText(/migration-sync/).waitFor()
        const status = await ipc(p, 'migration_sync', { choose: false, clear: false })
        assert.ok(status.directory.endsWith('migration-sync'))
        const sync = await ipc(p, 'migration_export', {
          options: { ...opts([rows[3].id], false), sync: true },
          password: passphrase,
          master: null,
          openssh: false,
        })
        assert.equal(sync.profiles, 3, 'dependency closure')
        const listed = await ipc(p, 'migration_sync', { choose: false, clear: false })
        assert.equal(listed.files.length, 1)
        const version = await ipc(p, 'migration_sync_read', { name: listed.files[0] })
        assert.equal(JSON.parse(version).format, 'TideTerm/secure-1')
        await assert.rejects(
          ipc(p, 'migration_sync_read', { name: '../outside.tideconfig' }),
          /invalid/,
        )
        const std = await ipc(p, 'migration_export', {
          options: opts(
            source.map((p) => p.id),
            false,
          ),
          password: null,
          master: null,
          openssh: true,
        })
        assert.equal(std.profiles, 84)
        const ssh = readFileSync(join(root, 'fixture-migration.sshconfig'), 'utf8')
        assert.match(ssh, /ProxyJump tide-/)
        assert.match(ssh, /LocalForward 127.0.0.1:10080/)
        assert.ok(!ssh.includes(proxy.password) && !ssh.includes('ProxyCommand'))
        console.log(
          'T279 source 85 profiles, 3 encrypted synthetic credentials, identity cancellation, OpenSSH export and versioned sync passed',
        )
      },
      { startupTimeout: 15000 },
    )

    await desktop(
      async function migrationImport150(p, root) {
        await login(
          p,
          env,
          'password',
          true,
          false,
          true,
          'Existing local direct',
          true,
          'Destination group',
        )
        const local = (await ipc(p, 'profiles'))[0]
        await ipc(p, 'save_profile', {
          profile: { ...conflict, host: 'collision.invalid', name: 'Existing conflicting local' },
        })
        await ipc(p, 'save_profile', { profile: { ...meta, name: 'Local metadata' } })
        const choices = { [conflict.id]: 'clone', [meta.id]: 'merge' }
        const options = imports(choices)
        const args = {
          text: envelope,
          password: passphrase,
          openssh: false,
          options,
          stamp: null,
          master: null,
        }
        await assert.rejects(
          ipc(p, 'migration_import', { ...args, password: 'wrong password' }),
          /password/,
        )
        const first = await ipc(p, 'migration_import', args)
        assert.equal(first.rows.length, 85)
        assert.equal(first.added, 83)
        assert.equal((await ipc(p, 'profiles')).length, 3, 'preview does not change destination')
        fixtureHello(root, 'canceled')
        await assert.rejects(
          ipc(p, 'migration_import', { ...args, stamp: first.stamp }),
          /hello_canceled/,
        )
        assert.equal((await ipc(p, 'profiles')).length, 3)
        fixtureHello(root, 'verified')
        await ipc(p, 'save_profile', { profile: { ...local, favorite: true }, expected: local })
        await assert.rejects(ipc(p, 'migration_import', { ...args, stamp: first.stamp }), /stale/)
        const preview = await ipc(p, 'migration_import', args)
        const result = await ipc(p, 'migration_import', { ...args, stamp: preview.stamp })
        assert.equal(result.added, 83)
        assert.equal(result.restoredCredentials, 2)
        assert.equal(result.preservedCredentials, 1)
        assert.equal(result.failedCredentials, 0)
        const saved = await ipc(p, 'profiles')
        assert.equal(saved.length, 86)
        assert.equal(saved.find((p) => p.id === conflict.id).host, 'collision.invalid')
        const mapped = result.rows.find((p) => p.id === conflict.id).target
        assert.notEqual(mapped, conflict.id)
        const child = source.find((p) => p.jumpId === conflict.id)
        assert.equal(saved.find((p) => p.id === child.id).jumpId, mapped)
        assert.equal(saved.find((p) => p.id === meta.id).name, meta.name)
        assert.equal(saved.find((p) => p.id === local.id).remember, true)
        assert.equal(saved.find((p) => p.id === proxied.id).proxy.remember, true)
        assert.ok(result.snapshot)
        assert.equal(
          (await ipc(p, 'session_templates', { save: null, remove: null })).find(
            (t) => t.name === 'Migration session template',
          ).user,
          'fixture',
        )
        assert.equal((await ipc(p, 'monitor_archive_settings', { save: null })).policy.days, 14)
        assert.equal(
          (await ipc(p, 'ops_list')).find((i) => i.name === 'Migration v2 plugin').detail.enabled,
          false,
        )
        await p.reload()
        await p.locator('.profile').first().waitFor()
        const proxyProfile = p.locator('.profile').getByText('Migration proxy', { exact: true })
        await proxyProfile.dblclick()
        // New devices deliberately establish their own trust pin.
        await click(p, '信任并保存')
        await output(p, 'TEST password READY')
        assert.equal(await p.locator('form input[type=password]').count(), 0)
        assert.ok(proxy.stats.authenticated >= 2)
        const repeat = await ipc(p, 'migration_import', args)
        const again = await ipc(p, 'migration_import', { ...args, stamp: repeat.stamp })
        assert.equal(again.added, 0)
        assert.equal(again.preservedCredentials, 3)
        assert.equal((await ipc(p, 'profiles')).length, 86)
        const stdText =
          'Host fixture-jump\n HostName jump.invalid\n User fixture\nHost fixture-target\n HostName ssh.invalid\n User fixture\n Port 2200\n ProxyJump fixture-jump\n IdentityFile "C:/fixture key"\n LocalForward 10081 localhost:80\n DynamicForward 10082\n ProxyCommand ignored fixture\n'
        const stdArgs = {
          text: stdText,
          password: null,
          openssh: true,
          options: imports({}, false),
          stamp: null,
          master: null,
        }
        const std = await ipc(p, 'migration_import', stdArgs)
        assert.equal(std.rows.length, 2)
        assert.ok(std.warnings.length)
        const add = await ipc(p, 'migration_import', { ...stdArgs, stamp: std.stamp })
        assert.equal(add.added, 2)
        const target = (await ipc(p, 'profiles')).find((p) => p.name === 'fixture-target')
        assert.equal(target.blocked, true)
        assert.equal(target.keyPath, 'C:/fixture key')
        assert.ok(target.jumpId)
        const localDb = new DatabaseSync(join(root, 'tideterm.db'), { readOnly: true })
        assert.ok(localDb.prepare('SELECT count(*) AS n FROM tunnel_template').get().n >= 3)
        assert.ok(!readFileSync(join(root, 'tideterm.db')).includes(Buffer.from(proxy.password)))
        localDb.close()
        console.log(
          'T279 destination 85 migrated, preflight/stale checks, clone dependency, merge and repeat, existing credential preserved, two imported credentials used in real loopback proxy/SSH, OpenSSH import passed',
        )
      },
      { startupTimeout: 15000 },
    )
  }),
)
