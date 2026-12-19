import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { createServer } from 'node:net'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, output, tasks, requestNativeClose, simulateNetwork } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import { pathTo } from './files.mjs'

const socket = createServer()
const childPort = await new Promise((resolve) =>
  socket.listen(0, '127.0.0.1', () => resolve(socket.address().port)),
)
await new Promise((resolve) => socket.close(resolve))

await fixture((a) =>
  fixture(async (b) => {
    await b.cmd('native')
    await desktop(
      async function independent95(p, root, app, markStopping) {
        const local = join(a.root, 'window-transfer')
        const remote = join(a.root, 'remote', 'interrupted.bin')
        mkdirSync(local)
        const bytes = randomBytes(5 * 1024 * 1024)
        writeFileSync(join(local, 'interrupted.bin'), bytes)
        for (let i = 1; i <= 3; i++)
          await login(p, a, 'password', i === 1, false, i !== 3, '主窗' + i)
        const [p1, p2] = await ipc(p, 'profiles')
        const pid = await ipc(p, 'open_window', { id: null })
        assert.ok(pid && pid !== app.pid)
        let browser,
          child,
          childClosed = false
        const select = (page, name) =>
          page.locator('.tab').filter({ hasText: name }).locator('.tab-label').click()
        const text = async (page, marker) => {
          await page.locator('.xterm-screen:visible').click()
          await page.keyboard.insertText(marker + '\r')
          await output(page, marker)
        }
        const waitClosed = async (page) => {
          for (let i = 0; i < 100 && !page.isClosed(); i++) await delay(100)
          assert.ok(page.isClosed(), 'native window remained open')
        }
        try {
          for (let i = 0; i < 70 && !browser; i++) {
            try {
              browser = await chromium.connectOverCDP('http://127.0.0.1:' + childPort, {
                timeout: 1000,
              })
            } catch {
              await delay(150)
            }
          }
          assert.ok(browser)
          const ctx = browser.contexts()[0]
          child = ctx.pages()[0] ?? (await ctx.waitForEvent('page', { timeout: 8000 }))
          child.setDefaultTimeout(8500)
          await output(child, '中文回显')
          assert.equal(await ipc(child, 'isolated_storage'), false)
          for (let i = 1; i <= 3; i++)
            await login(child, b, 'password', i === 1, false, i === 1, '子窗' + i)
          let c1 = (await ipc(child, 'profiles')).find((v) => v.name === '子窗1')
          let left = p1
          // Separate SQLite pools must serialize write transactions, preserving both edits.
          for (let i = 0; i < 10; i++) {
            const nextLeft = { ...left, group: '主窗口分组' + i }
            const nextRight = { ...c1, group: '子窗口分组' + i }
            await Promise.all([
              ipc(p, 'save_profile', { profile: nextLeft, expected: left }),
              ipc(child, 'save_profile', { profile: nextRight, expected: c1 }),
            ])
            left = nextLeft
            c1 = nextRight
          }
          const conflict = await Promise.allSettled([
            ipc(p, 'save_profile', { profile: { ...left, group: '主窗更新' }, expected: left }),
            ipc(child, 'save_profile', { profile: { ...left, group: '子窗更新' }, expected: left }),
          ])
          assert.equal(conflict.filter((v) => v.status === 'fulfilled').length, 1)
          assert.match(String(conflict.find((v) => v.status === 'rejected').reason), /stale/)
          assert.deepEqual(await ipc(p, 'profiles'), await ipc(child, 'profiles'))

          await select(p, '主窗1')
          await text(p, 'primary-only')
          await select(child, '子窗3')
          await text(child, 'child-only')
          assert.doesNotMatch(
            await child.locator('.xterm-rows:visible').innerText(),
            /primary-only/,
          )
          await p.locator('.xterm-screen:visible').click()
          await p.keyboard.insertText('R2LOG')
          await p.waitForFunction(
            () =>
              /\d{8} a{20}/.test(
                document.querySelector('.pane:not([inert]) .xterm-rows')?.textContent || '',
              ) ||
              [...document.querySelectorAll('.xterm-rows')].some((el) =>
                /\d{8} a{20}/.test(el.textContent),
              ),
          )
          await select(p, '主窗2')
          await click(p, '传输中心')
          await p.getByLabel('单任务限速').fill('128')
          await click(p, '应用限速')
          await click(p, '关闭传输中心')
          await click(p, '远程文件')
          await p.getByRole('button', { name: '资料', exact: true }).waitFor()
          await click(p, '双栏文件管理')
          await pathTo(p, '本地', local)
          await p
            .locator('.directory.local:visible')
            .getByRole('button', { name: '上传 interrupted.bin', exact: true })
            .click()
          await click(p, '开始上传')
          await p.waitForFunction(() =>
            [...document.querySelectorAll('.files progress')].some((el) => el.value > 256 * 1024),
          )
          await simulateNetwork(p, false)
          await a.cmd('dropNewest')
          await tasks(p, 3)
          await tasks(child, 4)
          const primary = await ipc(p, 'resources')
          const secondary = await ipc(child, 'resources')
          assert.equal(primary.registered, 3)
          assert.equal(secondary.registered, 4)
          assert.ok(primary.webview_available && secondary.webview_available)
          const latencies = []
          for (let i = 0; i < 15; i++) {
            const start = performance.now()
            await text(child, 'peer-' + i + '-ok')
            latencies.push(performance.now() - start)
          }
          assert.equal((await a.cmd('stats')).active, 2)
          assert.equal((await b.cmd('stats')).active, 3)
          assert.ok(!existsSync(remote), 'interrupted transfer completed too early')
          await p.screenshot({ path: 'test-results/095-window-primary.png' })
          await child.screenshot({ path: 'test-results/095-window-child.png' })
          markStopping()
          requestNativeClose(app)
          const guard = p.locator('.window-guard')
          await guard.waitFor()
          // Closing a pressured parent must wait for its SFTP checkpoint and leave the child alive.
          const closeStart = performance.now()
          await guard
            .getByRole('button', { name: '确认退出' })
            .click()
            .catch((err) => {
              if (!p.isClosed()) throw err
            })
          await waitClosed(p)
          for (let i = 0; i < 80 && app.exitCode === null; i++) await delay(100)
          assert.equal(app.exitCode, 0)
          const closeMs = performance.now() - closeStart
          await tasks(child, 4)
          await text(child, 'after-parent-exit')
          for (let i = 0; i < 40 && (await a.cmd('stats')).active; i++) await delay(100)
          assert.equal((await a.cmd('stats')).active, 0)
          assert.equal((await b.cmd('stats')).active, 3)
          assert.ok(!existsSync(remote))

          // The same saved endpoint in the surviving window can verify the checkpoint and resume.
          const saved = child
            .locator('.profile')
            .filter({ hasText: p2.name })
            .locator('button')
            .first()
          await saved.dblclick()
          await child.locator('form input[type=password]').fill(a.password)
          await click(child, '登录')
          await output(child, 'TEST password READY')
          await click(child, '远程文件')
          await child.getByRole('button', { name: /续传记录 · 1/ }).waitFor()
          await child.getByRole('button', { name: /续传记录 · 1/ }).click()
          await click(child, '核对并续传')
          await child.locator('.files:visible .task[data-status=done]').waitFor({ timeout: 40000 })
          assert.ok(readFileSync(remote).equals(bytes))
          await tasks(child, 5)
          await select(child, '子窗3')
          await text(child, 'after-resume')
          assert.equal((await b.cmd('stats')).active, 3)
          assert.deepEqual(
            (await ipc(child, 'profiles')).map((v) => v.id).sort(),
            [left.id, p2.id, c1.id].sort(),
          )
          console.log(
            'T162 10 concurrent profile merges + same-row conflict, independent primary/child resources:',
            JSON.stringify({
              primary,
              secondary,
              closeMs,
              peerP95Ms: latencies.sort((x, y) => x - y)[Math.ceil(latencies.length * 0.95) - 1],
            }),
          )
          console.log(
            'T162 six SSH sessions across two processes, one dropped, parent clean exit with active transfer, surviving child resumed exact bytes OK',
          )
          requestNativeClose({ pid })
          await child
            .locator('.window-guard')
            .getByRole('button', { name: '确认退出' })
            .click()
            .catch((err) => {
              if (!child.isClosed()) throw err
            })
          await waitClosed(child)
          childClosed = true
        } finally {
          if (!childClosed) {
            try {
              requestNativeClose({ pid })
              await child
                ?.locator('.window-guard')
                .getByRole('button', { name: '确认退出' })
                .click({ timeout: 2500 })
            } catch {}
          }
          await browser?.close().catch(() => {})
        }
      },
      { childPort, graceful: true },
    )
  }),
)
