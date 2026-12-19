import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-layout-202-'))
const local = mkdtempSync(join(tmpdir(), 'TideTerm-local-202-'))
writeFileSync(join(local, 'local-fixture.txt'), 'fixture')
const label = (p, name) => p.locator('.tab').filter({ hasText: name }).locator('.tab-label')
const panel = (p) => p.locator('.files').filter({ visible: true })
const dual = (p) => panel(p).getByRole('button', { name: '双栏文件管理', exact: true })
const A = 'Layout host A'
const B = 'Layout host B'

async function paths(p) {
  const active = panel(p)
  await active.getByRole('button', { name: 'local-fixture.txt', exact: true }).waitFor()
  assert.equal(await active.getByLabel('本地目录', { exact: true }).inputValue(), local)
  await active.getByRole('button', { name: 'remote-fixture.txt', exact: true }).waitFor()
  assert.equal(await active.getByLabel('远程目录', { exact: true }).inputValue(), '/project')
}

await fixture(async (env) => {
  const project = join(env.root, 'remote', 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'remote-fixture.txt'), 'fixture')
  let expectedAuth = 0

  await desktop(
    async function rememberFilePanels(p) {
      await output(p, '中文回显')
      await click(p, '终端设置')
      await click(p, '工作区布局')
      await p.getByLabel('恢复上次打开的标签').check()
      await click(p, '保存设置')
      await p.locator('.preferences').waitFor({ state: 'hidden' })
      await login(p, env, 'password', true, false, true, A)
      await click(p, '远程文件')
      await dual(p).click()
      const localPath = panel(p).getByLabel('本地目录', { exact: true })
      await localPath.fill(local)
      await localPath.press('Enter')
      await p.getByRole('button', { name: 'project', exact: true }).click()
      await paths(p)
      await p.waitForFunction(
        async (value) =>
          (await window.__TAURI_INTERNALS__.invoke('workspace_preferences')).filesLocalDirectory ===
          value,
        local,
      )
      await panel(p).getByRole('button', { name: '关闭文件面板' }).click()
      await panel(p).waitFor({ state: 'hidden' })
      await click(p, '远程文件')
      await dual(p).waitFor()
      assert.equal(await dual(p).getAttribute('aria-pressed'), 'true')
      await paths(p)

      await login(p, env, 'password', false, false, true, B)
      await click(p, '远程文件')
      await dual(p).waitFor()
      assert.equal(
        await dual(p).getAttribute('aria-pressed'),
        'true',
        'new panel inherits the last selected mode',
      )
      await p.getByRole('button', { name: 'local-fixture.txt', exact: true }).waitFor()
      await dual(p).click()
      assert.equal(await dual(p).getAttribute('aria-pressed'), 'false')
      await label(p, A).click()
      await dual(p).waitFor()
      assert.equal(
        await dual(p).getAttribute('aria-pressed'),
        'true',
        'already open panel keeps its own mode',
      )
      await paths(p)
      await label(p, B).click()
      await dual(p).waitFor()
      assert.equal(await dual(p).getAttribute('aria-pressed'), 'false')
      await click(p, '垂直分屏')
      await p.getByRole('separator', { name: '调整分屏比例' }).press('ArrowLeft')
      expectedAuth = (await env.cmd('stats')).auth ?? (await env.cmd('stats')).active
      await p.screenshot({ path: 'test-results/phase111-file-layout.png' })
    },
    { directory, graceful: true },
  )

  await desktop(
    async function restoredLastTabs(p) {
      await label(p, A).waitFor()
      await label(p, B).waitFor()
      assert.deepEqual(
        await p
          .locator('.tab .tab-label')
          .allTextContents()
          .then((rows) => rows.map((row) => (row.includes(A) ? A : row.includes(B) ? B : 'echo'))),
        ['echo', A, B],
      )
      assert.ok((await p.locator('.tab.active').innerText()).includes(B))
      await tasks(p, 0)
      const previous = await ipc(p, 'last_window_layout')
      assert.equal(previous.layout.active, 2)
      assert.deepEqual(previous.layout.split, [2, 1])
      assert.equal(previous.layout.ratio, 45)
      assert.equal(await p.locator('.dormant:visible').count(), 2)
      assert.equal(
        await p.locator('.terminal-area').evaluate((el) => el.style.getPropertyValue('--ratio')),
        '45%',
      )
      assert.deepEqual(previous.files, [
        { index: 1, open: true, dual: true, localDirectory: local },
        { index: 2, open: true, dual: false, localDirectory: local },
      ])
      const stats = await env.cmd('stats')
      assert.equal(stats.active, 0)
      if (stats.auth != null) assert.equal(stats.auth, expectedAuth)
      await label(p, A).dblclick()
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await dual(p).waitFor({ timeout: 18000 })
      assert.equal(await dual(p).getAttribute('aria-pressed'), 'true')
      await paths(p)
      await tasks(p, 1)
      assert.equal((await env.cmd('stats')).active, 1)

      await click(p, '终端设置')
      await click(p, '工作区布局')
      await p.getByLabel('恢复上次打开的标签').uncheck()
      await click(p, '保存设置')
      await p.locator('.preferences').waitFor({ state: 'hidden' })
      console.log(
        'T202/T203 file panel close/reopen, per-tab single/dual, remembered local and remote directories, ordered offline tabs and explicit reconnect OK',
      )
    },
    { directory, graceful: true },
  )

  await desktop(
    async function disabledRestore(p) {
      await output(p, '中文回显')
      assert.equal(await p.locator('.tab .tab-label').count(), 1)
      assert.equal(await ipc(p, 'last_window_layout'), null)
      await tasks(p, 1)
      console.log(
        'T203 disabling startup restoration clears remembered tabs and restores the default echo window',
      )
    },
    { directory, graceful: true },
  )
})
