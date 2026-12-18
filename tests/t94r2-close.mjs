import assert from 'node:assert/strict'
import { desktop, output, tasks, requestNativeClose } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const guard = (p) => p.locator('.close-guard')
const remember = (p) => guard(p).getByLabel('下次关闭普通标签时不再提示')
const preference = async (p) => JSON.parse(await ipc(p, 'terminal_preferences'))
const closeActive = (p) => p.locator('.tab.active .tab-close').click()
const settings = async (p) => {
  await click(p, '终端设置')
  await click(p, '标签与工具栏')
}
const pin = async (p, value) => {
  await p.locator('.tab.active .tab-label').click({ button: 'right' })
  await p
    .getByRole('menu', { name: '标签右键菜单' })
    .getByRole('menuitem', { name: '标签管理', exact: true })
    .click()
  await p.getByLabel('固定到左侧').setChecked(value)
  await click(p, '应用更改')
}

await fixture(async (env) => {
  let directory, profiles
  await desktop(
    async function rememberedClose(p, root, app) {
      directory = root
      await output(p, '中文回显')
      await settings(p)
      await p.getByLabel('关闭非当前标签时也要求确认').check()
      await p.getByLabel('悬停或聚焦显示标签预览').uncheck()
      await click(p, '保存设置')
      const original = await preference(p)
      assert.equal(original.confirmTabClose, true)
      await login(p, env, 'password', true, false, true, '关闭记忆测试')
      profiles = await ipc(p, 'profiles')
      await closeActive(p)
      await remember(p).check()
      await click(p, '取消')
      await tasks(p, 2)
      assert.deepEqual(await preference(p), original)
      await closeActive(p)
      assert.equal(await remember(p).isChecked(), false)
      await remember(p).check()
      await p.screenshot({ path: 'test-results/094r2-close-remember.png' })
      await click(p, '确认关闭标签')
      await guard(p).waitFor({ state: 'hidden' })
      await tasks(p, 1)
      assert.deepEqual(await preference(p), { ...original, confirmTabClose: false })
      await login(p, env, 'password', false, false, false, '普通快速关闭')
      await closeActive(p)
      await tasks(p, 1)
      assert.equal(await guard(p).count(), 0)

      await login(p, env, 'password', false, false, false, '保护检查')
      await pin(p, true)
      await closeActive(p)
      await guard(p).waitFor()
      assert.equal(await remember(p).count(), 0)
      await click(p, '取消')
      await pin(p, false)
      await click(p, '保护当前标签')
      assert.equal(await p.locator('.tab.active .tab-close').isDisabled(), true)
      await click(p, '解除标签保护')
      await p.getByLabel('SSH 隧道').click()
      await p.getByLabel('目标端口').fill(String(env.port))
      await p.getByText('启动隧道', { exact: true }).click()
      await p.getByTestId('listener').waitFor()
      await p.getByLabel('关闭隧道窗口').click()
      await closeActive(p)
      await guard(p)
        .getByText(/SSH 隧道正在监听/)
        .waitFor()
      assert.equal(await remember(p).count(), 0)
      await click(p, '取消')
      await p.getByLabel('SSH 隧道').click()
      await p.getByText('停止隧道', { exact: true }).click()
      await p.getByText('启动隧道', { exact: true }).waitFor()
      await p.getByLabel('关闭隧道窗口').click()
      await closeActive(p)
      await tasks(p, 1)
      assert.equal(await guard(p).count(), 0)
      await click(p, '新建回显标签')
      await tasks(p, 2)
      requestNativeClose(app)
      await p.locator('.window-guard').waitFor()
      assert.equal(await remember(p).count(), 0)
      await click(p, '取消')
      await tasks(p, 2)
      assert.deepEqual(await ipc(p, 'profiles'), profiles)
      console.log(
        'T154 R2 remember only on confirm, ordinary close skips modal, profile intact, pinned/protected/forward/window protections remain OK',
      )
    },
    { graceful: true },
  )

  await desktop(
    async function closePreferenceRestart(p) {
      await output(p, '中文回显')
      await settings(p)
      assert.equal(await p.getByLabel('关闭普通终端标签时要求确认').isChecked(), false)
      assert.equal(await p.getByLabel('关闭非当前标签时也要求确认').isDisabled(), true)
      await click(p, '取消')
      await login(p, env, 'password', false, false, false, '重启后快速关闭')
      await closeActive(p)
      await tasks(p, 1)
      assert.equal(await guard(p).count(), 0)
      await settings(p)
      await p.getByLabel('关闭普通终端标签时要求确认').check()
      await click(p, '保存设置')
      await login(p, env, 'password', false, false, false, '恢复确认')
      await closeActive(p)
      await guard(p).waitFor()
      assert.equal(await remember(p).isChecked(), false)
      await click(p, '确认关闭标签')
      await tasks(p, 1)
      assert.equal((await preference(p)).confirmTabClose, true)
      assert.deepEqual(await ipc(p, 'profiles'), profiles)
      console.log(
        'T154 R2 preferences restored on restart, confirmation can be re-enabled in settings OK',
      )
    },
    { directory, graceful: true },
  )
})
