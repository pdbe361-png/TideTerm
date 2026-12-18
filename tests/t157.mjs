import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'

const dock = (p, panel) => p.locator(`[data-docked-panel=${panel}]:visible`)
const position = (p, label, side) => p.getByLabel(label + '停靠位置').selectOption(side)
const saved = (p, panel, key, value) =>
  p.waitForFunction(
    async ([panel, key, value]) => {
      const state = await window.__TAURI_INTERNALS__.invoke('workspace_preferences')
      return (panel ? state[panel][key] : state[key]) === value
    },
    [panel, key, value],
  )
const resize = async (p, label, x, y) => {
  const box = await p.getByRole('separator', { name: label }).boundingBox()
  assert.ok(box)
  const [left, top] = [box.x + box.width / 2, box.y + box.height / 2]
  await p.mouse.move(left, top)
  await p.mouse.down()
  await p.mouse.move(left + x, top + y, { steps: 6 })
  await p.mouse.up()
}
function resizeWindow(app, width, height) {
  const result = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Add-Type 'using System; using System.Runtime.InteropServices;
public static class TestWin {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int command);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect rect);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
}'
$handle = (Get-Process -Id ${app.pid}).MainWindowHandle
if ([TestWin]::IsIconic($handle) -or [TestWin]::IsZoomed($handle)) { [void][TestWin]::ShowWindow($handle,9) }
$scale = [TestWin]::GetDpiForWindow($handle) / 96.0
$width = [int](${width}*$scale)
$height = [int](${height}*$scale)
if (-not [TestWin]::SetWindowPos($handle,[IntPtr]::Zero,0,0,$width,$height,0x16)) { throw 'Native window resize failed' }
Start-Sleep -Milliseconds 150
$rect = New-Object TestWin+Rect
if (-not [TestWin]::GetWindowRect($handle,[ref]$rect)) { throw 'Cannot read native window bounds' }
if ([Math]::Abs(($rect.Right-$rect.Left)-$width) -gt 24 -or [Math]::Abs(($rect.Bottom-$rect.Top)-$height) -gt 24) { throw 'Native window bounds did not change to the target size' }
'True'`,
    ],
    { windowsHide: true, encoding: 'utf8' },
  )
  assert.equal(result.trim(), 'True')
}
function moveToScreen(app, index) {
  const result = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Add-Type -AssemblyName System.Windows.Forms
Add-Type 'using System; using System.Runtime.InteropServices; public static class TestScreen { [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags); }'
$screens = @([Windows.Forms.Screen]::PrimaryScreen) + @([Windows.Forms.Screen]::AllScreens | Where-Object { -not $_.Primary } | Sort-Object DeviceName)
if ($screens.Count -le ${index}) { 'unavailable'; exit 0 }
$target = $screens[${index}]
$handle = (Get-Process -Id ${app.pid}).MainWindowHandle
$area = $target.WorkingArea
$width = [Math]::Min(1240,$area.Width-40)
$height = [Math]::Min(820,$area.Height-40)
if (-not [TestScreen]::SetWindowPos($handle,[IntPtr]::Zero,$area.Left+20,$area.Top+20,$width,$height,0x14)) { throw 'Native screen move failed' }
Start-Sleep -Milliseconds 150
$actual = [Windows.Forms.Screen]::FromHandle($handle)
if ($actual.DeviceName -ne $target.DeviceName) { throw 'Native window did not move to requested screen' }
[pscustomobject]@{screen=$actual.DeviceName;dpi=[TestScreen]::GetDpiForWindow($handle)} | ConvertTo-Json -Compress`,
    ],
    { windowsHide: true, encoding: 'utf8' },
  ).trim()
  return result === 'unavailable' ? undefined : JSON.parse(result)
}
let directory, expected
await fixture(async (env) => {
  await desktop(
    async function dockWorkspace(p, root, app) {
      directory = root
      await output(p, '中文回显')
      await resize(p, '调整侧栏尺寸', 40, 0)
      await saved(p, null, 'sidebarWidth', 275)
      await click(p, '命令历史管理')
      await p.getByRole('dialog', { name: '命令历史管理' }).waitFor()
      await position(p, '命令历史', 'left')
      await dock(p, 'history').waitFor()
      await resize(p, '调整命令历史尺寸', -32, 0)
      await saved(p, 'history', 'width', 373)
      await ipc(p, 'save_snippet', {
        item: { id: randomUUID(), name: '独立面板测试', body: 'printf dock-only' },
      })
      await click(p, '快捷命令面板')
      await p.getByText('独立面板测试', { exact: true }).waitFor()
      await position(p, '快捷命令', 'right')
      await dock(p, 'snippets').waitFor()
      assert.equal(await dock(p, 'history').getAttribute('data-dock-zone'), 'left')
      assert.equal(await dock(p, 'snippets').getAttribute('data-dock-zone'), 'right')
      await dock(p, 'snippets').getByText('独立面板测试', { exact: true }).click()
      assert.equal(await p.getByLabel('命令输入').inputValue(), 'printf dock-only')
      assert.doesNotMatch(await p.locator('.xterm-rows:visible').innerText(), /dock-only/)
      assert.ok(await dock(p, 'snippets').isVisible())
      await click(p, '关闭命令栏')
      await position(p, '快捷命令', 'bottom')
      await dock(p, 'snippets').waitFor()
      await p.getByRole('separator', { name: '调整快捷命令尺寸' }).press('ArrowUp')
      await saved(p, 'snippets', 'height', 261)

      await login(p, env, 'password', true, false, true, '停靠测试')
      await click(p, '远程文件')
      const files = dock(p, 'files')
      await files.getByRole('button', { name: '资料', exact: true }).waitFor()
      await files.getByRole('button', { name: '资料', exact: true }).click()
      await p.waitForFunction(
        () => document.querySelector('input[aria-label=远程目录]').value === '/资料',
      )
      await position(p, '文件面板', 'bottom')
      assert.equal(await files.getAttribute('data-dock-zone'), 'bottom')
      await files.getByRole('tab', { name: '快捷命令', exact: true }).click()
      await dock(p, 'snippets').waitFor()
      await dock(p, 'snippets').getByRole('tab', { name: '文件面板', exact: true }).click()
      assert.equal(await files.getByLabel('远程目录', { exact: true }).inputValue(), '/资料')
      await click(p, '双栏文件管理')
      await p.locator('.workspace-dock.full-file:visible .directory.local').waitFor()
      await click(p, '双栏文件管理')
      await files.getByLabel('远程目录', { exact: true }).waitFor()
      assert.equal(await files.getByLabel('远程目录', { exact: true }).inputValue(), '/资料')
      await position(p, '文件面板', 'right')
      await saved(p, 'files', 'side', 'right')
      await p.getByRole('separator', { name: '调整文件面板尺寸' }).press('Home')
      await saved(p, 'files', 'width', 220)
      await click(p, '垂直分屏')
      await p.locator('.pane:visible').nth(1).waitFor()
      const geometry = () =>
        p.evaluate(() => ({
          work: document.querySelector('.workspace').clientWidth,
          term: document.querySelector('.terminal-area').clientWidth,
          height: document.querySelector('.terminal-area').clientHeight,
          zones: [...document.querySelectorAll('.workspace-dock')]
            .filter((el) => el.offsetWidth && el.offsetHeight)
            .map((el) => el.dataset.dockZone),
        }))
      const wide = await geometry()
      assert.ok(wide.term >= 480 && wide.height >= 160)
      assert.deepEqual(wide.zones.sort(), ['bottom', 'left', 'right'])
      await p.screenshot({ path: 'test-results/094-docks.png' })
      // Resize only this isolated test process, through the actual native window.
      resizeWindow(app, 860, 590)
      await p.waitForFunction(() => document.querySelector('.workspace').clientWidth < 710)
      const narrow = await geometry()
      assert.ok(narrow.term >= 260 && narrow.height >= 130, JSON.stringify(narrow))
      assert.ok(narrow.zones.length < wide.zones.length)
      assert.equal((await ipc(p, 'workspace_preferences')).history.side, 'left')
      assert.equal((await ipc(p, 'workspace_preferences')).files.side, 'right')
      resizeWindow(app, 1240, 820)
      await p.waitForFunction(() => document.querySelector('.workspace').clientWidth >= 900)
      await p.waitForFunction(
        () =>
          [...document.querySelectorAll('.workspace-dock')].filter(
            (el) => el.offsetWidth && el.offsetHeight,
          ).length === 3,
      )
      await click(p, '关闭文件面板')
      await p.getByLabel('文件面板停靠位置').waitFor({ state: 'hidden' })
      expected = await ipc(p, 'workspace_preferences')
      assert.equal(expected.snippets.open, true)
      assert.equal(expected.history.open, true)
      console.log(
        'T157 drag sidebar/history, independent snippets and fill, bottom keyboard resize, files stack with preserved path, dual view, split and narrow-window restore OK',
      )
    },
    { graceful: true },
  )
})

await desktop(
  async function restoredDocks(p, root, app) {
    await output(p, '中文回显')
    await dock(p, 'history').waitFor()
    await dock(p, 'snippets').waitFor()
    assert.deepEqual(await ipc(p, 'workspace_preferences'), expected)
    assert.equal(
      await p.locator('.sidebar').evaluate((el) => el.clientWidth),
      expected.sidebarWidth - 1,
    )
    await dock(p, 'snippets').getByText('独立面板测试', { exact: true }).waitFor()
    const secondary = moveToScreen(app, 1)
    if (secondary) {
      const verifyScreen = async (target) => {
        assert.ok(target?.dpi)
        await p.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        )
        await p.waitForFunction(() => document.querySelector('.terminal-area').clientWidth >= 300)
        assert.equal(await dock(p, 'history').getAttribute('data-dock-zone'), 'left')
        assert.equal(await dock(p, 'snippets').getAttribute('data-dock-zone'), 'bottom')
        assert.deepEqual(await ipc(p, 'workspace_preferences'), expected)
      }
      await verifyScreen(secondary)
      const primary = moveToScreen(app, 0)
      assert.notEqual(primary?.screen, secondary.screen)
      await verifyScreen(primary)
      console.log(
        'T157 native screen move through',
        secondary.screen,
        'DPI',
        secondary.dpi,
        'and primary preserves layout',
      )
    } else console.log('T157 second display unavailable, native multi-screen move deferred')
    await position(p, '命令历史', 'dialog')
    await p.getByRole('dialog', { name: '命令历史管理' }).waitFor()
    await click(p, '关闭历史管理')
    await click(p, '终端设置')
    await click(p, '工作区布局')
    await click(p, '立即恢复默认布局')
    await saved(p, null, 'sidebarWidth', 235)
    const state = await ipc(p, 'workspace_preferences')
    assert.equal(state.history.side, 'dialog')
    assert.equal(state.snippets.open, false)
    assert.equal(state.snippets.height, 245)
    assert.equal(state.files.width, 330)
    await click(p, '取消')
    assert.equal((await ipc(p, 'profiles')).length, 1)
    assert.equal(await p.locator('.tab').count(), 1)
    console.log(
      'T157 restart preserves positions/sizes/open state, restores dock to dialog, independent reset and saved SSH without auto-connect OK',
    )
  },
  { directory, graceful: true },
)
