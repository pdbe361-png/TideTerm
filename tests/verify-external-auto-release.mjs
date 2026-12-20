// Optional acceptance against the real Windows Release and an isolated VS Code instance.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, eventually, ipc } from './ops.mjs'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const program = resolve(process.env.TIDE_PUBLIC_PROGRAM || join('artifacts', version, 'TideTerm'))
const editorExe = resolve(
  process.env.TIDE_QA_VSCODE ||
    join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe'),
)
assert.ok(existsSync(editorExe), 'VS Code must be installed for this test')
const directory = mkdtempSync(join(tmpdir(), 'TideTerm-auto-release-'))
const data = join(directory, 'TideTerm-data')
const codeData = join(directory, 'code-appdata')
const userSettings = join(codeData, 'Code', 'User')
mkdirSync(userSettings, { recursive: true })
writeFileSync(
  join(userSettings, 'settings.json'),
  JSON.stringify({
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
    'workbench.startupEditor': 'none',
    'files.autoSave': 'off',
  }),
)
for (const file of ['TideTerm.exe', 'WebView2Loader.dll']) {
  if (existsSync(join(program, file))) copyFileSync(join(program, file), join(directory, file))
}
process.env.TIDE_EXE = join(directory, 'TideTerm.exe')
process.env.PATH = dirname(editorExe) + ';' + process.env.PATH
// Installed VS Code and the native editor launch use the same private app data.
process.env.VSCODE_APPDATA = codeData
process.env.VSCODE_EXTENSIONS = join(directory, 'code-extensions')
delete process.env.VSCODE_PORTABLE
delete process.env.VSCODE_IPC_HOOK

const socket = createServer()
const port = await new Promise((done) =>
  socket.listen(0, '127.0.0.1', () => done(socket.address().port)),
)
await new Promise((done) => socket.close(done))
const code = spawn(
  editorExe,
  [
    '--new-window',
    '--disable-extensions',
    '--skip-welcome',
    '--skip-release-notes',
    '--user-data-dir=' + join(codeData, 'Code'),
    '--shared-data-dir=' + join(directory, 'code-shared'),
    '--remote-debugging-port=' + port,
    '--remote-debugging-address=127.0.0.1',
  ],
  { stdio: 'ignore', windowsHide: true, env: process.env },
)
let browser
let codePage
async function verifyContent(path, expected) {
  for (let i = 0; i < 120 && readFileSync(path, 'utf8') !== expected; i++) await delay(100)
  assert.equal(readFileSync(path, 'utf8'), expected)
}

try {
  for (let i = 0; i < 75 && !codePage; i++) {
    try {
      const targets = await fetch('http://127.0.0.1:' + port + '/json/list').then((response) =>
        response.json(),
      )
      if (targets.some((target) => target.type === 'page')) {
        browser ??= await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 1000 })
        codePage = browser
          .contexts()
          .flatMap((context) => context.pages())
          .find((page) => page.url().includes('workbench'))
      }
    } catch {
      if (browser && !browser.isConnected()) browser = undefined
    }
    if (!codePage) await delay(200)
  }
  assert.ok(codePage, 'The isolated VS Code debug window must start')
  await codePage.locator('.monaco-workbench').waitFor({ timeout: 20000 })
  const name = 'tideterm-auto-' + randomUUID() + '.yaml'

  await fixture(async (env) => {
    const remote = join(env.root, 'remote', name)
    writeFileSync(remote, 'name: fixture\n')
    await desktop(
      async function actualExternalAutoSave(p) {
        assert.equal((await ipc(p, 'scope_info')).version, version)
        await ipc(p, 'save_settings', {
          settings: { font: 15, sidebar: true },
          terminal: JSON.stringify({
            externalEditor: { kind: 'vscode', path: '' },
            fileActivation: 'double',
            remoteFileAction: 'edit',
          }),
        })
        await p.reload()
        await click(p, '终端设置')
        await click(p, '文件管理')
        assert.equal(await p.getByLabel('本地编辑器', { exact: true }).inputValue(), 'vscode')
        assert.equal(await p.getByLabel('远程文件激活操作').inputValue(), 'external')
        assert.ok(await p.getByLabel('本地编辑器保存后自动回传').isChecked())
        await click(p, '保存设置')
        await login(p, env, 'password', true, false, true, 'External save fixture')
        await click(p, '远程文件')
        await p.getByRole('button', { name, exact: true }).dblclick()
        await eventually(
          async () => (await ipc(p, 'external_edit_list')).length === 1,
          'native external edit',
        )
        const [edit] = await ipc(p, 'external_edit_list')
        assert.equal(basename(edit.localPath), name)
        try {
          codePage = await eventually(
            async () => {
              for (const page of browser.contexts().flatMap((context) => context.pages())) {
                if (page.isClosed()) continue
                // A newly isolated VS Code profile may ask about opening an
                // untrusted standalone file. Keep Workspace Trust enabled.
                const restricted = page.getByRole('button', {
                  name: 'Open in Restricted Mode',
                  exact: true,
                })
                if (await restricted.isVisible()) {
                  await restricted.click()
                  continue
                }
                if (
                  (await page.title()).includes(name) ||
                  (await page.getByRole('tab', { name: new RegExp(name) }).count()) > 0 ||
                  (await page.locator('.tab').filter({ hasText: name }).count()) > 0
                )
                  return page
              }
            },
            'the remote file in the isolated VS Code window',
            20000,
          )
        } catch (error) {
          let index = 0
          for (const page of browser.contexts().flatMap((context) => context.pages())) {
            await page
              .screenshot({ path: `test-results/phase115-code-diagnostic-${++index}.png` })
              .catch(() => {})
          }
          throw error
        }
        await codePage.bringToFront()
        const line = codePage.locator('.monaco-editor:visible .view-line').first()
        try {
          for (const value of ['name: first\n', 'name: second\n']) {
            await line.click({ position: { x: 20, y: 7 } })
            await codePage.keyboard.press('Control+Home')
            await codePage.keyboard.press('Shift+End')
            await codePage.keyboard.type(value.trimEnd(), { delay: 20 })
            await eventually(async () => {
              return (await line.innerText()).replace(/\u00a0/g, ' ').includes(value.trimEnd())
            }, 'modified VS Code editor text')
            await codePage.keyboard.press('Control+s')
            await verifyContent(edit.localPath, value)
            await verifyContent(remote, value)
          }
        } catch (error) {
          await codePage
            .screenshot({ path: 'test-results/phase115-code-save-diagnostic.png' })
            .catch(() => {})
          throw error
        }
        await eventually(async () => {
          const rows = await ipc(p, 'external_edit_list')
          return rows.some(
            (row) => row.token === edit.token && row.status === 'synced' && !row.dirty,
          )
        }, 'remote verification completed')
        await codePage.keyboard.press('Control+w')
        await click(p, '外部编辑')
        const row = p.locator(`[data-edit-token="${edit.token}"]`)
        await row.locator('[data-edit-status=synced]').waitFor()
        await p.screenshot({ path: 'test-results/phase115-release-auto.png' })
        await row.getByRole('button', { name: '结束编辑', exact: true }).click()
        await row.waitFor({ state: 'detached' })
        assert.equal(existsSync(edit.localPath), false)
        assert.equal(readFileSync(remote, 'utf8'), 'name: second\n')
        await click(p, '关闭外部编辑')
        console.log(
          'T221 actual Windows Release opened isolated VS Code; two native Ctrl+S saves synchronized without client interaction',
        )
      },
      { args: ['--portable'], dataDirectory: data, graceful: true, startupTimeout: 20000 },
    )
  })
} finally {
  await browser?.close().catch(() => {})
  if (code.exitCode === null) code.kill()
}
