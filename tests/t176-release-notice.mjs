import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktop, output } from './desktop.mjs'
import { click, ipc } from './ops.mjs'

const newer = '123.4.5'
const notice = (p) => p.getByRole('button', { name: '可用新版本 ' + newer, exact: true })
const settings = async (p) => {
  await click(p, '终端设置')
  await click(p, '桌面功能')
}
let directory
await desktop(
  async function startupUpdateNotice(p, root) {
    directory = root
    writeFileSync(join(root, 'release-fixture.json'), JSON.stringify({ tag_name: 'v' + newer }))
    await output(p, '中文回显')
    assert.equal(await notice(p).count(), 0)
    await settings(p)
    const setting = p.getByLabel('启动时检查发布版本')
    assert.equal(await setting.isChecked(), false)
    await setting.check()
    await click(p, '保存设置')
    await notice(p).waitFor()
    await notice(p).click()
    const center = p.locator('.ops-center')
    await center.getByRole('heading', { name: '配置与版本' }).waitFor()
    await center
      .getByRole('status')
      .filter({ hasText: '可用新版本 ' + newer })
      .waitFor()
    await center.getByRole('button', { name: '查看版本说明' }).waitFor()
    await click(p, '关闭运维中心')
    assert.equal(JSON.parse(await ipc(p, 'terminal_preferences')).checkUpdatesOnStart, true)
  },
  { graceful: true },
)

await desktop(
  async function restartUpdateNotice(p, root) {
    await notice(p).waitFor()
    await settings(p)
    const setting = p.getByLabel('启动时检查发布版本')
    assert.equal(await setting.isChecked(), true)
    await setting.uncheck()
    await click(p, '保存设置')
    await notice(p).waitFor({ state: 'hidden' })
    // A failed lookup or an older release never produces a false update notification.
    writeFileSync(join(root, 'release-fixture.json'), '{"tag_name":"v0.1.0"}')
    await settings(p)
    await setting.check()
    await click(p, '保存设置')
    await p.waitForTimeout(350)
    assert.equal(await p.locator('button[aria-label^="可用新版本"]').count(), 0)
    await settings(p)
    await setting.uncheck()
    await click(p, '保存设置')
    writeFileSync(join(root, 'release-fixture.json'), 'invalid')
    await settings(p)
    await setting.check()
    await click(p, '保存设置')
    await p.waitForTimeout(350)
    assert.equal(await p.locator('button[aria-label^="可用新版本"]').count(), 0)
    console.log(
      'T176 opted-in update check, startup persistence, release notice/navigation, disable, older version and failed lookup OK',
    )
  },
  { directory, graceful: true },
)
