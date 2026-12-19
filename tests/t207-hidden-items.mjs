import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-hidden-207-'))
const local = mkdtempSync(join(tmpdir(), 'TideTerm-hidden-local-'))
writeFileSync(join(local, '.hidden-local.txt'), 'local fixture')
writeFileSync(join(local, 'visible-local.txt'), 'local fixture')
const panel = (p) => p.locator('.files:visible')
const hidden = (p, side) => panel(p).getByLabel('显示' + side + '隐藏文件')

await fixture(async (env) => {
  writeFileSync(join(env.root, 'remote', '.hidden-remote.txt'), 'remote fixture')
  await desktop(
    async function rememberHidden(p) {
      await output(p, '中文回显')
      await login(p, env, 'password', true, false, true, 'Hidden items fixture')
      await click(p, '远程文件')
      assert.equal(await hidden(p, '远程').isChecked(), false)
      await hidden(p, '远程').check()
      await panel(p).getByRole('button', { name: '.hidden-remote.txt', exact: true }).waitFor()
      await panel(p).getByRole('button', { name: '双栏文件管理', exact: true }).click()
      const path = panel(p).getByLabel('本地目录', { exact: true })
      await path.fill(local)
      await path.press('Enter')
      await panel(p).getByRole('button', { name: 'visible-local.txt', exact: true }).waitFor()
      assert.equal(await hidden(p, '本地').isChecked(), false)
      await hidden(p, '本地').check()
      await panel(p).getByRole('button', { name: '.hidden-local.txt', exact: true }).waitFor()
      await hidden(p, '本地').uncheck()
      await p.waitForFunction(async () => {
        const state = await window.__TAURI_INTERNALS__.invoke('workspace_preferences')
        return state.filesRemoteHidden && !state.filesLocalHidden
      })
      await panel(p).getByRole('button', { name: '关闭文件面板' }).click()
      await panel(p).waitFor({ state: 'hidden' })
      await click(p, '远程文件')
      await panel(p).getByRole('button', { name: '.hidden-remote.txt', exact: true }).waitFor()
      assert.equal(await hidden(p, '远程').isChecked(), true)
      assert.equal(await hidden(p, '本地').isChecked(), false)
      console.log(
        'T207 independent local and remote hidden-items settings survive panel close and reopen',
      )
    },
    { directory, graceful: true },
  )

  await desktop(
    async function restoredHidden(p) {
      await output(p, '中文回显')
      const state = await ipc(p, 'workspace_preferences')
      assert.equal(state.filesRemoteHidden, true)
      assert.equal(state.filesLocalHidden, false)
      await p.getByText('Hidden items fixture', { exact: true }).first().dblclick()
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await click(p, '远程文件')
      await panel(p).getByRole('button', { name: '.hidden-remote.txt', exact: true }).waitFor()
      assert.equal(await hidden(p, '远程').isChecked(), true)
      assert.equal(await hidden(p, '本地').isChecked(), false)
      await hidden(p, '本地').check()
      await panel(p).getByRole('button', { name: '.hidden-local.txt', exact: true }).waitFor()
      await hidden(p, '远程').uncheck()
      assert.equal(await hidden(p, '本地').isChecked(), true)
      await p.waitForFunction(async () => {
        const state = await window.__TAURI_INTERNALS__.invoke('workspace_preferences')
        return !state.filesRemoteHidden && state.filesLocalHidden
      })
      console.log(
        'T207 checked and unchecked states restored after restart; later changes stay independent',
      )
    },
    { directory, graceful: true },
  )
})
