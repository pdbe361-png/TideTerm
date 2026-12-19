import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { desktop, output } from './desktop.mjs'
import { back, center, click, ipc } from './ops.mjs'

const newer = '123.4.5'
const notice = (p) => p.getByRole('button', { name: '可用新版本 ' + newer, exact: true })
const settings = async (p) => {
  await click(p, '终端设置')
  await click(p, '桌面功能')
}
const setting = (p) => p.getByLabel('启动时检查发布版本')
let manifestChecks = 0
const server = createServer((req, res) => {
  if (req.url === '/pdbe361-png/TideTerm/releases/latest/download/latest.json') {
    manifestChecks++
    setTimeout(() => res.writeHead(404).end(), 400)
  } else res.writeHead(404).end()
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const publicKey = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8')).plugins.updater
  .pubkey

function directory(legacy = false) {
  const root = mkdtempSync(join(tmpdir(), 'TideTerm-update-notice-'))
  writeFileSync(join(root, 'release-fixture.json'), JSON.stringify({ tag_name: 'v' + newer }))
  writeFileSync(
    join(root, 'online-source.json'),
    JSON.stringify({ baseUrl: 'http://127.0.0.1:' + server.address().port, publicKey }),
  )
  if (legacy) {
    const db = new DatabaseSync(join(root, 'tideterm.db'))
    try {
      db.exec(
        'CREATE TABLE terminal_preferences(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL)',
      )
      db.prepare('INSERT INTO terminal_preferences VALUES(1,?)').run(
        JSON.stringify({ checkUpdatesOnStart: false, opacity: 65 }),
      )
    } finally {
      db.close()
    }
  }
  return root
}

async function checkBadgeLayout(p, oneRow = false) {
  const geometry = await p.locator('.brand').evaluate((el) => {
    const rect = (selector) => el.querySelector(selector).getBoundingClientRect()
    const header = el.getBoundingClientRect()
    const brand = rect('.brand-name'),
      version = rect('.brand-version'),
      badge = rect('.brand-update'),
      lock = rect('.brand-lock')
    return {
      adjacent:
        badge.left >= version.right - 1 &&
        badge.left - version.right < 8 &&
        Math.abs((badge.top + badge.bottom - version.top - version.bottom) / 2) < 2,
      fits:
        badge.right <= lock.left + 1 &&
        badge.bottom <= header.bottom + 1 &&
        lock.right <= header.right + 1,
      oneRow: Math.abs((brand.top + brand.bottom - version.top - version.bottom) / 2) < 2,
    }
  })
  assert.ok(
    geometry.adjacent && geometry.fits && (!oneRow || geometry.oneRow),
    JSON.stringify(geometry),
  )
}

try {
  await desktop(
    async function startupUpdateBadge(p) {
      await output(p, '中文回显')
      await notice(p).waitFor()
      assert.equal(await p.locator('.brand-update').innerText(), '新版本')
      assert.equal(await p.locator('.tabs button[aria-label^="可用新版本"]').count(), 0)
      await settings(p)
      assert.equal(await setting(p).isChecked(), true)
      await click(p, '取消')

      await notice(p).click()
      const versionPage = p.locator('.ops-center')
      await versionPage.getByRole('heading', { name: '配置与版本' }).waitFor()
      await versionPage.getByText('正在检查在线更新…').waitFor()
      await versionPage
        .getByRole('status')
        .filter({ hasText: '可用新版本 ' + newer })
        .waitFor()
      await versionPage.getByText('尚无可用的在线更新清单。').waitFor()
      assert.equal(manifestChecks, 1)
      await back(p)

      await center(p, '应用锁定')
      await p.getByLabel('启用主密码').check()
      await p.getByLabel('设置主密码', { exact: true }).fill('fixture-update-badge-176')
      await p.getByLabel('确认新主密码', { exact: true }).fill('fixture-update-badge-176')
      await click(p, '保存安全设置')
      await p.getByRole('status').filter({ hasText: '安全设置已保存' }).waitFor({ timeout: 15000 })
      await back(p)
      await p.locator('.brand-lock').waitFor()
      await checkBadgeLayout(p, true)
      await p.screenshot({ path: 'test-results/phase114-update-badge.png' })

      const resize = p.getByRole('separator', { name: '调整侧栏尺寸' })
      await resize.press('Home')
      await p.waitForFunction(
        () => document.querySelector('.sidebar').getBoundingClientRect().width <= 181,
      )
      await checkBadgeLayout(p)
      await click(p, '展开或收起侧栏')
      await p
        .locator('.tabs')
        .getByRole('button', { name: '可用新版本 ' + newer })
        .waitFor()
      assert.equal(await notice(p).count(), 1)
      await notice(p).click()
      await versionPage.getByText('尚无可用的在线更新清单。').waitFor()
      assert.equal(manifestChecks, 2)
      await back(p)
      await click(p, '展开或收起侧栏')
      await p.locator('.brand-update').waitFor()
      await click(p, '终端设置')
      await p.getByLabel('界面主题').selectOption('light')
      await p.getByLabel('界面语言').selectOption('en-US')
      await click(p, '保存设置')
      await p.getByRole('button', { name: 'New version available ' + newer, exact: true }).waitFor()
      assert.equal(await p.locator('.brand-update').innerText(), 'Update')
      await checkBadgeLayout(p)
      console.log(
        'T214 default startup badge, left version, direct online check, collapsed fallback, locked header, narrow and English light layout OK',
      )
    },
    { directory: directory(), graceful: true },
  )

  const legacy = directory(true)
  await desktop(
    async function migrateUpdateDefault(p) {
      await notice(p).waitFor()
      await settings(p)
      assert.equal(await setting(p).isChecked(), true)
      await setting(p).uncheck()
      await click(p, '保存设置')
      await notice(p).waitFor({ state: 'hidden' })
      const stored = JSON.parse(await ipc(p, 'terminal_preferences'))
      assert.equal(stored.checkUpdatesOnStart, false)
      assert.equal(stored.updateCheckPreferenceVersion, 1)
      assert.equal(stored.opacity, 65)
      console.log(
        'T213 legacy default migrated and explicit opt-out saved without changing other preferences',
      )
    },
    { directory: legacy, graceful: true },
  )

  await desktop(
    async function restartUpdateNotice(p, root) {
      await output(p, '中文回显')
      await settings(p)
      assert.equal(await setting(p).isChecked(), false)
      assert.equal(await notice(p).count(), 0)
      await setting(p).check()
      await click(p, '保存设置')
      await notice(p).waitFor()

      // Older versions and failed lookups must leave no update badge visible.
      for (const release of ['{"tag_name":"v0.1.0"}', 'invalid']) {
        await settings(p)
        await setting(p).uncheck()
        await click(p, '保存设置')
        await notice(p).waitFor({ state: 'hidden' })
        writeFileSync(join(root, 'release-fixture.json'), release)
        await settings(p)
        await setting(p).check()
        await click(p, '保存设置')
        await p.waitForTimeout(350)
        assert.equal(await p.locator('button[aria-label^="可用新版本"]').count(), 0)
      }
      console.log('T213 restart opt-out, reenable, older version and failed lookup OK')
    },
    { directory: legacy, graceful: true },
  )
} finally {
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
}
