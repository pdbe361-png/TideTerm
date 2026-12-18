import assert from 'node:assert/strict'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const master = 'fixture-only-language-master-178'
let directory

async function setLanguage(page, language, english) {
  await click(page, english ? 'Terminal settings' : '终端设置')
  await page.getByLabel(english ? 'Interface language' : '界面语言').selectOption(language)
  await click(page, english ? 'Save settings' : '保存设置')
  await page.locator('.preferences').waitFor({ state: 'hidden' })
  await page.waitForFunction((lang) => document.documentElement.lang === lang, language)
  assert.equal(await ipc(page, 'ui_language'), language)
  assert.equal(JSON.parse(await ipc(page, 'terminal_preferences')).uiLanguage, language)
}

async function unlock(page) {
  const guard = page.getByRole('dialog', { name: 'TideTerm is locked' })
  await guard.waitFor()
  await guard.getByLabel('Master password', { exact: true }).fill(master)
  await guard.getByRole('button', { name: 'Unlock', exact: true }).click()
  await guard.waitFor({ state: 'hidden' })
}

await fixture(async (env) => {
  await env.cmd('native')
  await desktop(
    async function languageLiveSession(p, root) {
      directory = root
      await output(p, '中文回显')
      assert.equal(await ipc(p, 'ui_language'), 'zh-CN')
      await login(p, env, 'password', true, false, true, '生产', false, '测试')
      const [profile] = await ipc(p, 'profiles')
      await setLanguage(p, 'en-US', false)
      await p.getByRole('button', { name: 'New SSH connection', exact: true }).waitFor()
      await output(p, 'TEST password READY')
      await tasks(p, 2)
      assert.equal((await env.cmd('stats')).auth, 1)
      assert.equal((await ipc(p, 'profiles'))[0].name, '生产')
      assert.equal((await ipc(p, 'profiles'))[0].group, '测试')
      await click(p, 'Session manager')
      const library = p.locator('.library')
      const row = library.locator('[data-library-profile="' + profile.id + '"]')
      await row.getByText('生产', { exact: true }).waitFor()
      assert.ok((await library.innerText()).includes('测试'))
      await row.click({ button: 'right' })
      await library.getByRole('menu', { name: 'Session context menu' }).waitFor()
      await p.keyboard.press('Escape')
      await click(p, 'Close session manager')
      await click(p, 'Remote files')
      await p.getByRole('button', { name: 'Close file panel' }).waitFor()
      await click(p, 'Close file panel')
      await click(p, 'Operations center')
      await click(p, 'Application lock')
      await p.getByLabel('Enable master password').check()
      await p.getByLabel('Set master password', { exact: true }).fill(master)
      await p.getByLabel('Confirm new master password').fill(master)
      await click(p, 'Save security settings')
      await p.getByRole('status').filter({ hasText: 'Security settings saved.' }).waitFor()
      await click(p, 'Close operations center')
      await click(p, 'Lock application')
      await unlock(p)
      await output(p, 'TEST password READY')
      assert.equal((await env.cmd('stats')).auth, 1)
      const cdp = await p.context().newCDPSession(p)
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 820,
        height: 530,
        deviceScaleFactor: 1.5,
        mobile: false,
      })
      await click(p, 'Terminal settings')
      const dialog = p.locator('.preferences')
      const save = dialog.getByRole('button', { name: 'Save settings', exact: true })
      for (const locator of [dialog, save]) {
        const rect = await locator.evaluate((el) => {
          const r = el.getBoundingClientRect()
          return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, w: innerWidth, h: innerHeight }
        })
        assert.ok(
          rect.x >= -1 && rect.y >= -1 && rect.right <= rect.w + 1 && rect.bottom <= rect.h + 1,
          JSON.stringify(rect),
        )
      }
      await click(p, 'Cancel')
      await cdp.send('Emulation.clearDeviceMetricsOverride')
      console.log(
        'T178 live language switching, saved user data, SSH and file UI, English lock and compact layout OK',
      )
    },
    { graceful: true },
  )
})

await desktop(
  async function languageRestart(p) {
    assert.equal(await ipc(p, 'ui_language'), 'en-US')
    await unlock(p)
    await p.getByRole('button', { name: 'New SSH connection', exact: true }).waitFor()
    await output(p, 'Local echo')
    await setLanguage(p, 'zh-CN', true)
    await p.getByRole('button', { name: '新建 SSH 连接', exact: true }).waitFor()
    assert.equal((await ipc(p, 'profiles'))[0].name, '生产')
    console.log(
      'T178 native language preference persists during locked startup and switches back to Chinese',
    )
  },
  { directory, lockedStart: true, graceful: true },
)
