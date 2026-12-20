import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-editor197-'))
// The debug app resolves the actual executable paths but deliberately skips launching a GUI.
for (const [folder, name] of [
  ['Microsoft VS Code', 'Code.exe'],
  ['Notepad++', 'notepad++.exe'],
]) {
  const path = join(directory, 'Programs', folder)
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, name), 'editor fixture')
}
const custom = join(directory, 'Custom editor.exe')
writeFileSync(custom, 'editor fixture')
const choose = (p) => p.getByLabel('本地编辑器', { exact: true })
const copy = (p) => p.locator('.text-editor .work-note code')
const settings = async (p) => {
  await click(p, '终端设置')
  await click(p, '文件管理')
}
const preferences = async (p) => JSON.parse(await ipc(p, 'terminal_preferences'))

function selectNativeProgram(app, path) {
  const script = `
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class Picker197 {
    public delegate bool Enumerator(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Enumerator callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Enumerator callback, IntPtr data);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr hwnd, int id);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int length);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wParam, string text, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
    static string Class(IntPtr hwnd) { var name = new StringBuilder(256); GetClassName(hwnd, name, name.Capacity); return name.ToString(); }
    public static bool Choose(uint pid, string path) {
        bool selected = false;
        EnumWindows((dialog, data) => {
            uint owner; GetWindowThreadProcessId(dialog,out owner);
            if (owner != pid || !IsWindowVisible(dialog) || Class(dialog) != "#32770") return true;
            IntPtr open = GetDlgItem(dialog,1), input = IntPtr.Zero;
            if (open == IntPtr.Zero) return true;
            EnumChildWindows(dialog,(child, unused) => {
                if(Class(child) != "Edit") return true;
                for(IntPtr parent=child;parent!=IntPtr.Zero && parent!=dialog;parent=GetParent(parent)) {
                    if(GetDlgCtrlID(parent)==1148 || Class(parent)=="ComboBoxEx32") {input=child;return false;}
                }
                return true;
            },IntPtr.Zero);
            if(input==IntPtr.Zero) return true;
            IntPtr result;
            if(SendMessageTimeout(input,0x000C,IntPtr.Zero,path,2,1000,out result)==IntPtr.Zero) return true;
            selected=PostMessage(open,0x00F5,IntPtr.Zero,IntPtr.Zero);
            return !selected;
        },IntPtr.Zero);
        return selected;
    }
}
'@
for($i=0;$i -lt 100;$i++) {
  if([Picker197]::Choose([uint32]$env:TIDE_QA_PICKER_PID,$env:TIDE_QA_PICKER_PATH)){exit 0}
  Start-Sleep -Milliseconds 100
}
throw 'File-name control unavailable in the isolated picker'
`
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    env: { ...process.env, TIDE_QA_PICKER_PID: String(app.pid), TIDE_QA_PICKER_PATH: path },
    timeout: 18000,
    stdio: 'inherit',
  })
}

await fixture(async (env) => {
  const remote = join(env.root, 'remote')
  const file = join(remote, 'config test.yaml')
  const other = join(remote, 'service.conf')
  writeFileSync(file, 'port: 22\r\n')
  writeFileSync(other, 'service=active\n')

  await desktop(
    async function editorChoices(p, root, app) {
      const detected = await ipc(p, 'local_editors')
      assert.equal(detected.vscode, true)
      assert.equal(detected.notepadPlusPlus, true)
      await login(p, env, 'password', true, false, true, '外部编辑器测试')
      await settings(p)
      await p.getByLabel('本地编辑器保存后自动回传').uncheck()
      await click(p, '保存设置')
      await click(p, '远程文件')
      await click(p, '编辑 config test.yaml')
      await choose(p).selectOption('vscode')
      await p.screenshot({ path: 'test-results/phase111-editor.png' })
      await click(p, '在本地编辑器中打开')
      await p.getByRole('button', { name: '载入外部修改', exact: true }).waitFor()
      const staged = await copy(p).innerText()
      assert.equal(basename(staged), 'config test.yaml')
      assert.equal(readFileSync(staged, 'utf8'), 'port: 22\r\n')
      await p.waitForFunction(
        async () =>
          JSON.parse(await window.__TAURI_INTERNALS__.invoke('terminal_preferences')).externalEditor
            ?.kind === 'vscode',
      )
      assert.equal((await preferences(p)).externalEditor.kind, 'vscode')
      assert.equal(await p.getByLabel('远程文本').isEditable(), false)
      // Changing only the line endings must still produce a saveable change.
      writeFileSync(staged, 'port: 22\n')
      await click(p, '载入外部修改')
      await p.getByText('仅行尾格式变化', { exact: true }).waitFor()
      await p.getByRole('button', { name: '保存到服务器', exact: true }).waitFor()
      assert.equal(readFileSync(file, 'utf8'), 'port: 22\r\n')
      await click(p, '保存到服务器')
      await click(p, '确认保存')
      await p.getByText('已保存并校验', { exact: true }).waitFor()
      assert.equal(readFileSync(file, 'utf8'), 'port: 22\n')
      assert.equal(existsSync(staged), false)
      await click(p, '关闭')

      await p.getByRole('button', { name: 'service.conf', exact: true }).click({ button: 'right' })
      await p.getByRole('menuitem', { name: '使用本地编辑器打开', exact: true }).click()
      const direct = await copy(p).innerText()
      assert.equal(basename(direct), 'service.conf')
      writeFileSync(direct, 'service=changed\n')
      await click(p, '关闭')
      await p.getByText('关闭会清理本地临时副本，未回传的改动将丢失。').waitFor()
      await click(p, '取消')
      assert.equal(existsSync(direct), true)
      await click(p, '关闭')
      await click(p, '放弃修改')
      await p.waitForFunction(() => !document.querySelector('.text-editor'))
      for (let i = 0; i < 30 && existsSync(direct); i++)
        await new Promise((resolve) => setTimeout(resolve, 100))
      assert.equal(existsSync(direct), false)
      assert.equal(readFileSync(other, 'utf8'), 'service=active\n')

      await settings(p)
      await choose(p).selectOption('notepadPlusPlus')
      await p.getByLabel('文件激活方式').selectOption('double')
      await p.getByLabel('远程文件激活操作').selectOption('external')
      await click(p, '保存设置')
      await p.locator('.preferences').waitFor({ state: 'hidden' })
      await p.getByRole('button', { name: 'service.conf', exact: true }).dblclick()
      await copy(p).waitFor()
      assert.equal((await preferences(p)).externalEditor.kind, 'notepadPlusPlus')
      await click(p, '关闭')
      await click(p, '放弃修改')
      await p.waitForFunction(() => !document.querySelector('.text-editor'))

      await settings(p)
      await choose(p).selectOption('custom')
      await click(p, '选择程序…')
      selectNativeProgram(app, custom)
      await p.waitForFunction(
        (value) => document.querySelector('[aria-label="本地编辑器程序路径"]')?.value === value,
        custom,
      )
      assert.equal(await p.getByLabel('本地编辑器程序路径').inputValue(), custom)
      await click(p, '保存设置')
      await p.locator('.preferences').waitFor({ state: 'hidden' })
      await p.getByRole('button', { name: 'service.conf', exact: true }).dblclick()
      await copy(p).waitFor()
      assert.deepEqual((await preferences(p)).externalEditor, { kind: 'custom', path: custom })
      await click(p, '关闭')
      await click(p, '放弃修改')
      await p.waitForFunction(() => !document.querySelector('.text-editor'))
    },
    { directory, graceful: true },
  )

  await desktop(
    async function restoredEditorChoice(p) {
      await output(p, '中文回显')
      await settings(p)
      assert.equal(await choose(p).inputValue(), 'custom')
      assert.equal(await p.getByLabel('本地编辑器程序路径').inputValue(), custom)
      assert.equal(await p.getByLabel('远程文件激活操作').inputValue(), 'external')
      await click(p, '取消')
      const model = await preferences(p)
      model.externalEditor.path = join(directory, 'missing.exe')
      await ipc(p, 'save_settings', {
        settings: { font: 15, sidebar: true },
        terminal: JSON.stringify(model),
      })
      await p.reload()
      await output(p, '中文回显')
      await p
        .locator('.profile')
        .filter({ hasText: '外部编辑器测试' })
        .locator('button')
        .first()
        .dblclick()
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      await click(p, '远程文件')
      await click(p, '编辑 service.conf')
      await click(p, '在本地编辑器中打开')
      await p.getByText('未找到所选编辑器，请选择已安装的程序。').waitFor()
      assert.equal(await copy(p).count(), 0)
      await choose(p).selectOption('notepad')
      await click(p, '在本地编辑器中打开')
      await copy(p).waitFor()
      await click(p, '关闭')
      await click(p, '放弃修改')
      console.log(
        'T197/T198 editor discovery, app picker UI, custom path validation, persistence, named copies, exact line endings, direct open and explicit discard OK',
      )
    },
    { directory, graceful: true },
  )
})
