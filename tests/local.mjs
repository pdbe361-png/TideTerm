import { desktop, tasks, output } from './desktop.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
const configs = {
  powershell: [
    'T21',
    'PowerShell',
    'PS ',
    "Write-Output ('PS_' + 'OK' + [Console]::WindowWidth)",
    (cols) => 'PS_OK' + cols,
  ],
  cmd: ['T22', 'CMD', '>', 'echo CMD_%OS%', () => 'CMD_Windows_NT'],
  wsl: [
    'T23',
    'WSL',
    'bash-',
    "printf 'WSL_%s ' OK; stty size",
    (cols, rows) => 'WSL_OK ' + rows + ' ' + cols,
  ],
}
const shell = process.argv[2]
const [test, name, prompt, command, expected] = configs[shell]
const existing = (pid) => {
  const ids = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-CimInstance Win32_Process -Filter "ParentProcessId=' +
        pid +
        " AND Name='" +
        shell +
        '.exe\'" -Property ProcessId).ProcessId',
    ],
    { windowsHide: true, encoding: 'utf8' },
  ).trim()
  return ids ? ids.split(/\s+/).map(Number) : []
}
await desktop(
  async function localTerminal(page, root, app) {
    page.setDefaultTimeout(16000)
    const open = async () => {
      await page.getByLabel('本地终端', { exact: true }).selectOption(shell)
      await page.locator('.tools').getByText('已连接', { exact: true }).waitFor()
      await output(page, prompt)
      await tasks(page, 2)
      assert.equal(existing(app.pid).length, 1)
    }
    const type = async (text) => {
      await page.locator('.xterm-screen:visible').click()
      await page.keyboard.insertText(text)
      await page.keyboard.press('Enter')
    }
    const close = async () => {
      await page.locator('.tab.active .tiny').click()
      await page.getByRole('button', { name: '确认关闭标签' }).click()
      await tasks(page, 1)
      await delay(250)
      assert.deepEqual(existing(app.pid), [])
    }
    await open()
    const before = await page.locator('footer').innerText()
    await page.getByLabel('展开或收起侧栏').click()
    await page.waitForFunction((s) => document.querySelector('footer').innerText !== s, before)
    await delay(250)
    const [, cols, rows] = (await page.locator('footer').innerText()).match(/(\d+) × (\d+)/)
    await type(command)
    await output(page, expected(cols, rows))
    await page.screenshot({ path: 'test-results/' + shell + '.png' })
    await type('exit')
    await page.locator('.tools').getByText('已断开', { exact: true }).waitFor()
    await close()
    await open()
    await close()
    console.log(
      test,
      name,
      'ConPTY input + output, resize, exit, direct tab close, process cleanup OK',
    )
  },
  { graceful: true },
)
