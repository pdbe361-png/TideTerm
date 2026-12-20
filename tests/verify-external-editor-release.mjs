// Optional real Windows acceptance with the installed VS Code, or Windows Notepad
// by setting TIDE_QA_EDITOR=notepad.
// Open only a generated QA file in an independent portable Release profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version
const program = resolve(process.env.TIDE_PUBLIC_PROGRAM || join('artifacts', version, 'TideTerm'))
const kind = process.env.TIDE_QA_EDITOR === 'notepad' ? 'notepad' : 'vscode'
const processName = kind === 'vscode' ? 'Code' : 'Notepad'
const editorExe = resolve(
  kind === 'vscode'
    ? process.env.TIDE_QA_VSCODE ||
        join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe')
    : join(process.env.SystemRoot, 'System32', 'notepad.exe'),
)
assert.ok(
  existsSync(editorExe),
  'The selected local editor executable is needed for this acceptance',
)
const directory = mkdtempSync(join(tmpdir(), 'TideTerm-editor-release-'))
const data = join(directory, 'TideTerm-data')
const invalid = join(directory, 'Invalid editor.exe')
const name = 'tideterm-editor-' + randomUUID() + '.yaml'
writeFileSync(invalid, 'not a Windows executable')
for (const file of ['TideTerm.exe', 'WebView2Loader.dll']) {
  if (existsSync(join(program, file))) copyFileSync(join(program, file), join(directory, file))
}
process.env.TIDE_EXE = join(directory, 'TideTerm.exe')
// The desktop runner isolates LocalAppData. Preserve editor discovery through its actual binary directory.
process.env.PATH = dirname(editorExe) + ';' + process.env.PATH

function editorWindow(close = false) {
  const script = `
$found=@(Get-Process -Name $env:TIDE_QA_EDITOR_PROCESS -ErrorAction SilentlyContinue | Where-Object {$_.MainWindowTitle -and $_.MainWindowTitle.IndexOf($env:TIDE_QA_EDITOR_NAME,[StringComparison]::OrdinalIgnoreCase) -ge 0})
if($found.Count -gt 1){throw 'More than one window has the unique QA file title'}
if($found.Count -eq 1) {
    if($env:TIDE_QA_EDITOR_CLOSE -eq '1') { $found[0].CloseMainWindow() | Out-Null }
    Write-Output 1
} else { Write-Output 0 }
`
  return (
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: {
        ...process.env,
        TIDE_QA_EDITOR_NAME: name,
        TIDE_QA_EDITOR_PROCESS: processName,
        TIDE_QA_EDITOR_CLOSE: close ? '1' : '0',
      },
      windowsHide: true,
      timeout: 7000,
      encoding: 'utf8',
    }).trim() === '1'
  )
}

async function waitForEditor(visible) {
  for (let i = 0; i < 40; i++) {
    if (editorWindow() === visible) return
    await delay(500)
  }
  throw new Error(visible ? `${kind} did not open the QA file` : `${kind} QA window did not close`)
}

await fixture(async (env) => {
  const remote = join(env.root, 'remote', name)
  writeFileSync(remote, 'name: fixture\r\n')
  await desktop(
    async function realExternalEditor(p) {
      assert.equal((await ipc(p, 'scope_info')).version, version)
      assert.equal((await ipc(p, 'local_editors'))[kind], true)
      await ipc(p, 'save_settings', {
        settings: { font: 15, sidebar: true },
        terminal: JSON.stringify({
          externalEditor: { kind: 'custom', path: invalid },
          autoUploadExternalEdits: false,
        }),
      })
      await p.reload()
      await login(p, env, 'password', true, false, true, 'Release editor fixture')
      await click(p, '远程文件')
      await click(p, '编辑 ' + name)
      try {
        await click(p, '在本地编辑器中打开')
        await p.getByText('本地编辑器启动失败，请检查程序路径。').waitFor()
        const db = new DatabaseSync(join(data, 'tideterm.db'), { readOnly: true })
        try {
          assert.equal(db.prepare('SELECT count(*) AS n FROM edit_drafts').get().n, 0)
        } finally {
          db.close()
        }
        await p.getByLabel('本地编辑器', { exact: true }).selectOption(kind)
        await p.screenshot({ path: 'test-results/phase111-editor-release-' + kind + '.png' })
        await click(p, '在本地编辑器中打开')
        const copy = await p.locator('.text-editor .work-note code').innerText()
        assert.equal(basename(copy), name)
        assert.equal(readFileSync(copy, 'utf8'), 'name: fixture\r\n')
        await waitForEditor(true)
        assert.ok(editorWindow(true), 'Close only the uniquely named QA editor window')
        await waitForEditor(false)
        // A synthetic edit stands in for pressing Save in the actual external editor.
        writeFileSync(copy, 'name: edited\n')
        await click(p, '载入外部修改')
        await p.locator('.difference').waitFor()
        assert.equal(readFileSync(remote, 'utf8'), 'name: fixture\r\n')
        await click(p, '保存到服务器')
        await click(p, '确认保存')
        await p.getByText('已保存并校验', { exact: true }).waitFor()
        assert.equal(readFileSync(remote, 'utf8'), 'name: edited\n')
        assert.equal(existsSync(copy), false)
        await click(p, '关闭')
        console.log(
          'T200 actual Release native ' +
            kind +
            ' window, failed executable cleanup, explicit update and temporary copy cleanup OK',
        )
      } finally {
        editorWindow(true)
      }
    },
    { args: ['--portable'], dataDirectory: data, graceful: true, startupTimeout: 20000 },
  )
})
