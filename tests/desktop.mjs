// Run against a freshly built app with embedded assets. Only bind an ephemeral local test WebView.
import { chromium } from 'playwright-core'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

export function requestNativeClose(app) {
  const sent = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-Process -Id ' + app.pid + ').CloseMainWindow()',
    ],
    { windowsHide: true, encoding: 'utf8' },
  )
  assert.equal(sent.trim(), 'True')
}

export async function desktop(
  test,
  {
    directory,
    graceful = false,
    childPort = 0,
    lockedStart = false,
    args = [],
    dataDirectory,
    startupTimeout = 8500,
  } = {},
) {
  const sock = createServer()
  const port = await new Promise((resolve) =>
    sock.listen(0, '127.0.0.1', () => resolve(sock.address().port)),
  )
  await new Promise((resolve) => sock.close(resolve))
  const root = directory ?? mkdtempSync(join(tmpdir(), 'TideTerm-test-'))
  const app = spawn(resolve(process.env.TIDE_EXE || 'src-tauri/target/debug/tideterm.exe'), args, {
    windowsHide: true,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      APPDATA: root,
      LOCALAPPDATA: root,
      TIDETERM_TEST_DIR: root,
      ...(childPort ? { TIDETERM_TEST_CHILD_PORT: String(childPort) } : {}),
      WEBVIEW2_USER_DATA_FOLDER: join(root, 'wv'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        '--remote-debugging-port=' +
        port +
        ' --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows',
    },
  })
  let browser, page
  let stopping = false
  let failed = false
  app.on('exit', (code, signal) => {
    if (!stopping) console.error('Unexpected desktop exit', code, signal)
  })
  const errors = []
  try {
    for (let i = 0; i < 100 && !browser; i++) {
      if (app.exitCode !== null) throw new Error('Application exit ' + app.exitCode)
      try {
        browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 1500 })
      } catch {
        await delay(150)
      }
    }
    if (!browser) throw Error('Test WebView did not start')
    const ctx = browser.contexts()[0]
    page = ctx.pages()[0] ?? (await ctx.waitForEvent('page'))
    page.setDefaultTimeout(8500)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.waitForSelector(lockedStart ? '.app-lock[open]' : '.shell', {
      timeout: startupTimeout,
    })
    assert.ok(
      existsSync(join(dataDirectory ?? root, 'tideterm.db')),
      'Desktop tests require an isolated debug build',
    )
    await page.evaluate((label) => {
      const mark = document.createElement('span')
      mark.textContent =
        '自动测试 · ' + (label === 'stress' ? '后台日志和前台回显延迟 · 输入 z 属于测试' : label)
      mark.style.cssText =
        'position:fixed;pointer-events:none;top:0;right:168px;z-index:200;background:#123327;color:#99f1d3;font-size:12px;padding:3px 12px;border-radius:0 0 5px 5px'
      document.body.append(mark)
    }, test.name)
    await test(page, root, app, () => {
      stopping = true
    })
    assert.deepEqual(errors, [])
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (page) {
      mkdirSync('test-results', { recursive: true })
      await page
        .screenshot({ path: 'test-results/' + test.name + '.png', timeout: 3000 })
        .catch(() => {})
    }
    stopping = true
    try {
      if (graceful && !failed && app.exitCode === null) {
        requestNativeClose(app)
        const guard = page.locator('.window-guard')
        if (
          await guard.waitFor({ timeout: 3500 }).then(
            () => true,
            () => false,
          )
        ) {
          try {
            await guard.getByRole('button', { name: /^(确认退出|Confirm exit)$/ }).click()
          } catch (error) {
            // WebView2 can disappear after the native window accepts the click
            // but before Playwright gets its reply. Still require a clean exit below.
            if (
              !page.isClosed() ||
              !error.message.includes('Target page, context or browser has been closed') ||
              !error.message.includes('performing click action')
            )
              throw error
          }
        }
        for (let i = 0; i < 100 && app.exitCode === null; i++) await delay(100)
        assert.equal(app.exitCode, 0, 'native shutdown')
      }
    } finally {
      await browser?.close().catch(() => {})
      if (app.exitCode === null) app.kill()
    }
  }
}
export const tasks = (page, n) =>
  page.waitForFunction(
    async (n) => (await window.__TAURI_INTERNALS__.invoke('active_tasks')) === n,
    n,
  )
export const simulateNetwork = (page, online) =>
  page.evaluate((available) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => available })
    window.dispatchEvent(new Event(available ? 'online' : 'offline'))
  }, online)
export const output = (page, part) =>
  page.waitForFunction(
    (part) =>
      Array.from(document.querySelectorAll('.terminal-host')).some(
        (el) => el.clientHeight && el.querySelector('.xterm-rows')?.textContent.includes(part),
      ),
    part,
  )
export async function t01(page) {
  await output(page, '中文回显')
  await tasks(page, 1)
  assert.equal(
    await page
      .locator('.xterm-rows')
      .innerText()
      .then((t) => t.includes('�')),
    false,
  )
  const rgb = await page
    .locator('.xterm-rows span')
    .filter({ hasText: '●' })
    .first()
    .evaluate((el) => getComputedStyle(el).color)
  assert.equal(rgb, 'rgb(103, 226, 186)')
  const before = await page.locator('footer').innerText()
  await page.getByLabel('展开或收起侧栏').click()
  await page.waitForFunction((s) => document.querySelector('footer').innerText !== s, before)
  await page.getByLabel('展开或收起侧栏').click()
  await page.locator('.xterm-screen').click()
  await page.keyboard.type('echo-44')
  await page.keyboard.insertText('中文')
  await output(page, 'echo-44中文')
  await page.keyboard.press('Control+d')
  await output(page, '^D')
  await page.getByLabel('关闭 本地回显', { exact: true }).click()
  await tasks(page, 0)
  assert.equal(await page.locator('.xterm').count(), 0)
  await page.getByText('打开本地回显', { exact: true }).click()
  await output(page, '中文回显')
  assert.equal((await page.locator('.xterm-rows').innerText()).includes('echo-44'), false)
  console.log('T01 OK', rgb, before, await page.locator('footer').innerText())
}
