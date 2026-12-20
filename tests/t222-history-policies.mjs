import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { back, center, click, eventually, ipc } from './ops.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-history-policy-222-'))
const parent = 'History fixture'
const scope = (profile) =>
  JSON.stringify([
    profile.id,
    profile.host.toLowerCase(),
    profile.port,
    profile.user,
    profile.jumpId || '',
  ])
const read = (p, key, op = 'read', extra = {}) =>
  ipc(p, 'journal', { scope: key, request: { op, ...extra } })
const policies = (p, profiles) => ipc(p, 'journal_policies', { scopes: profiles.map(scope) })
const count = (p, enabled, total) =>
  p
    .locator('.history-policies .policy-count')
    .getByText(`${enabled} / ${total}`, { exact: true })
    .waitFor()

async function settings(p, expected, change) {
  await click(p, '终端设置')
  await click(p, '自动补全')
  const flag = p.getByLabel('新建 SSH 会话默认保存命令历史')
  assert.equal(await flag.isChecked(), expected)
  if (change !== undefined) await flag.setChecked(change)
  await click(p, '保存设置')
}
async function saveProfile(p, name) {
  await click(p, '新建 SSH 连接')
  await p.getByPlaceholder('默认使用主机地址').fill(name)
  await p.getByPlaceholder('IP 或域名').fill('history-fixture.invalid')
  await p.getByPlaceholder('登录用户').fill('fixture')
  await p.getByText('保存会话', { exact: true }).click()
  await click(p, '仅保存')
  return eventually(
    async () => (await ipc(p, 'profiles')).find((row) => row.name === name),
    'saved profile',
  )
}

await fixture(async (env) => {
  let original
  let enabledAfterGroup
  await desktop(
    async function bulkHistoryPolicies(p) {
      await output(p, '中文回显')
      const seeded = Array.from({ length: 86 }, (_, i) => ({
        id: randomUUID(),
        name: `History fixture ${String(i + 1).padStart(2, '0')}`,
        group: i < 24 ? parent : i < 46 ? `${parent}/Sub` : 'History peer group',
        host: '127.0.0.1',
        port: env.port,
        user: 'test',
        auth: 'password',
        keyPath: '',
        remember: false,
        favorite: false,
        blocked: false,
        jumpId: '',
      }))
      for (const profile of seeded) await ipc(p, 'save_profile', { profile })
      for (const profile of seeded.slice(0, 5)) await read(p, scope(profile), 'enable')
      await p.reload()
      await login(
        p,
        env,
        'password',
        true,
        false,
        true,
        'History live fixture',
        false,
        `${parent}/Sub`,
      )
      original = await ipc(p, 'profiles')
      assert.equal(original.length, 87)
      const live = original.find((profile) => profile.name === 'History live fixture')
      const key = scope(live)
      assert.equal((await read(p, key)).enabled, false)
      await click(p, 'Shell 集成')
      await click(p, '仅在本次 Bash 启用')
      await p.locator('.shell-status').waitFor()

      await click(p, '命令历史管理')
      await count(p, 5, 87)
      await p.screenshot({ path: 'test-results/phase116-history-policies.png' })
      await click(p, '开启全部匹配会话')
      await count(p, 87, 87)
      assert.ok((await policies(p, original)).every((row) => row.enabled))
      assert.equal((await read(p, 'echo')).enabled, false)
      await click(p, '关闭历史管理')
      const completed = async () =>
        (await p.locator('.terminal-host:visible .xterm-rows').innerText()).split('sample output')
          .length - 1
      const send = async (command) => {
        const previous = await completed()
        await p.locator('.xterm-screen:visible').click()
        await p.keyboard.type(command)
        await p.keyboard.press('Enter')
        await output(p, 'sample output')
        await eventually(async () => (await completed()) > previous, 'remote command delivered')
      }
      await send('echo batch-enabled-fixture')
      await eventually(
        async () =>
          (await read(p, key)).entries.some((row) => row.text === 'echo batch-enabled-fixture'),
        'active session recording after enabling',
      )

      await click(p, '命令历史管理')
      await p.getByLabel('历史分组').selectOption(parent)
      await count(p, 47, 47)
      await click(p, '关闭全部匹配会话')
      await count(p, 0, 47)
      let states = new Map((await policies(p, original)).map((row) => [row.scope, row.enabled]))
      assert.ok(
        original.every((row) => states.get(scope(row)) === (row.group === 'History peer group')),
      )
      assert.ok(
        (await read(p, key)).entries.some((row) => row.text === 'echo batch-enabled-fixture'),
      )
      await click(p, '关闭历史管理')
      await send('echo batch-disabled-fixture')
      await delay(400)
      assert.ok(
        !(await read(p, key)).entries.some((row) => row.text === 'echo batch-disabled-fixture'),
      )

      // A saved policy can also change in another independent desktop window.
      await ipc(p, 'journal_policies', { scopes: [key], enabled: true })
      await p.evaluate(() => window.dispatchEvent(new Event('focus')))
      await delay(500)
      await send('echo focus-enabled-fixture')
      await eventually(
        async () =>
          (await read(p, key)).entries.some((row) => row.text === 'echo focus-enabled-fixture'),
        'focused window refreshes the changed policy',
      )
      await ipc(p, 'journal_policies', { scopes: [key], enabled: false })
      await p.evaluate(() => window.dispatchEvent(new Event('focus')))
      await delay(500)
      await send('echo focus-disabled-fixture')
      await delay(400)
      assert.ok(
        !(await read(p, key)).entries.some((row) => row.text === 'echo focus-disabled-fixture'),
      )

      await center(p)
      await click(p, '新建项目')
      await p.getByLabel('项目名称').fill('History fixture project')
      for (const profile of seeded.slice(46, 48)) {
        await p.getByLabel('选择 ' + profile.name, { exact: true }).check()
      }
      await click(p, '保存项目')
      await back(p)
      await click(p, '命令历史管理')
      await p.getByLabel('历史项目').selectOption({ label: 'History fixture project' })
      await count(p, 2, 2)
      await click(p, '关闭全部匹配会话')
      await count(p, 0, 2)
      states = new Map((await policies(p, original)).map((row) => [row.scope, row.enabled]))
      assert.ok(seeded.slice(46, 48).every((row) => !states.get(scope(row))))
      assert.ok(states.get(scope(seeded[48])))
      await click(p, '开启全部匹配会话')
      await count(p, 2, 2)
      await click(p, '关闭历史管理')

      await click(p, '命令历史管理')
      await p.getByLabel('历史分组').selectOption(parent)
      await count(p, 0, 47)
      await click(p, '开启全部匹配会话')
      await count(p, 47, 47)
      await p.getByLabel('历史分组').selectOption({ label: '全部分组' })
      await count(p, 87, 87)
      await click(p, '关闭全部匹配会话')
      await count(p, 0, 87)
      assert.ok((await policies(p, original)).every((row) => !row.enabled))
      await p.getByLabel('历史分组').selectOption(parent)
      await count(p, 0, 47)
      await click(p, '开启全部匹配会话')
      await count(p, 47, 47)
      await click(p, '关闭历史管理')
      enabledAfterGroup = new Map(
        (await policies(p, original)).map((row) => [row.scope, row.enabled]),
      )

      await settings(p, false, true)
      const newer = await saveProfile(p, 'History default on fixture')
      assert.equal((await read(p, scope(newer))).enabled, true)
      states = new Map((await policies(p, original)).map((row) => [row.scope, row.enabled]))
      assert.deepEqual(states, enabledAfterGroup)
      console.log(
        'T222/T223 87 saved sessions bulk enable/disable, nested group filter, active recording, earlier history retention and default for new profiles OK',
      )
    },
    { directory, graceful: true },
  )
  await desktop(
    async function restoredHistoryDefault(p) {
      await output(p, '中文回显')
      await settings(p, true)
      assert.deepEqual(
        new Map((await policies(p, original)).map((row) => [row.scope, row.enabled])),
        enabledAfterGroup,
      )
      await click(p, '命令历史管理')
      await count(p, 48, 88)
      await click(p, '关闭历史管理')
      await settings(p, true, false)
      const newer = await saveProfile(p, 'History default off fixture')
      assert.equal((await read(p, scope(newer))).enabled, false)
      const old = (await ipc(p, 'profiles')).find(
        (row) => row.name === 'History default on fixture',
      )
      assert.equal((await read(p, scope(old))).enabled, true)
      await click(p, '命令历史管理')
      await count(p, 48, 89)
      await click(p, '关闭历史管理')
      console.log(
        'T224 bulk policy and new-profile default persist after restart; disabling the default preserves prior individual choices',
      )
    },
    { directory, graceful: true },
  )
})
