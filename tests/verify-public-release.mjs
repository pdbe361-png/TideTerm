// Post-publication acceptance using actual Release programs and GitHub assets.
// Every program runs from a separate portable data folder; installation is
// confirmed only in the independent QA installer test.
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { desktop, output } from './desktop.mjs'
import { center, ipc } from './ops.mjs'
import { fixture, login } from './fixture.mjs'

const current = JSON.parse(readFileSync('package.json', 'utf8')).version
const previous = process.argv[2]
assert.match(previous ?? '', /^\d+\.\d+\.\d+$/, 'Supply the preceding signed release version')
const newProgram = resolve(
  process.env.TIDE_PUBLIC_PROGRAM || join('artifacts', current, 'TideTerm'),
)

async function isolated(program, test) {
  const dir = mkdtempSync(join(tmpdir(), 'TideTerm-public-qa-'))
  for (const name of ['TideTerm.exe', 'WebView2Loader.dll']) {
    if (existsSync(join(program, name))) copyFileSync(join(program, name), join(dir, name))
  }
  process.env.TIDE_EXE = join(dir, 'TideTerm.exe')
  await desktop(test, {
    args: ['--portable'],
    dataDirectory: join(dir, 'TideTerm-data'),
    graceful: true,
    startupTimeout: 15000,
  })
}
async function cancelInstallation(p) {
  await p.locator('.window-guard').getByRole('button', { name: '取消', exact: true }).click()
  assert.equal((await ipc(p, 'scope_info')).portable, true)
  await p.getByRole('button', { name: '关闭运维中心', exact: true }).click()
}
await isolated(resolve('artifacts', previous, 'TideTerm'), async function publicUpgrade(p) {
  await output(p, '中文回显')
  await center(p, '配置与版本')
  const panel = p.locator('.online-updates')
  await panel.getByRole('button', { name: '检查在线更新' }).click()
  await panel.getByText('发现可用更新 ' + current, { exact: true }).waitFor({ timeout: 35000 })
  assert.equal((await ipc(p, 'online_check')).available, true)
  await panel.getByRole('button', { name: '下载新版 ' + current, exact: true }).click()
  await panel.getByText('更新签名及版本验证通过 · ' + current).waitFor({ timeout: 120000 })
  await panel.getByRole('button', { name: '确认在线升级 ' + current, exact: true }).click()
  await cancelInstallation(p)
  console.log(
    'Public online upgrade',
    previous,
    '->',
    current,
    'download, signature and safe cancellation OK',
  )
})

await fixture(async (env) => {
  await env.cmd('native')
  await isolated(newProgram, async function publicRollbackAndMonitoring(p) {
    await output(p, '中文回显')
    await center(p, '配置与版本')
    const panel = p.locator('.online-updates')
    await panel.getByRole('button', { name: '检查在线更新' }).click()
    await panel.getByText('暂无更新 · ' + current, { exact: true }).waitFor({ timeout: 35000 })
    await panel.getByRole('button', { name: '查询历史版本' }).click()
    const versions = panel.getByLabel('可回退的在线版本')
    await versions.waitFor({ timeout: 35000 })
    assert.ok((await versions.locator('option').allTextContents()).includes(previous))
    await versions.selectOption(previous)
    await panel.getByRole('button', { name: '下载回退版本 ' + previous, exact: true }).click()
    await panel.getByText('更新签名及版本验证通过 · ' + previous).waitFor({ timeout: 120000 })
    await panel.getByRole('button', { name: '确认在线回退 ' + previous, exact: true }).click()
    await cancelInstallation(p)
    await login(p, env, 'password', true, false, false, 'Public monitoring fixture')
    await p.getByRole('button', { name: '打开综合监控' }).click()
    const dashboard = p.locator('.monitor-dashboard')
    await dashboard.getByLabel('选择监控 Public monitoring fixture').check()
    await dashboard.getByRole('button', { name: '开始监控', exact: true }).click()
    await dashboard
      .locator('.monitor-host-row')
      .getByText('已连接', { exact: true })
      .waitFor({ timeout: 18000 })
    await dashboard
      .locator('.monitor-host-detail')
      .getByText('Fixture Linux 1', { exact: true })
      .waitFor()
    await dashboard
      .locator('.monitor-host-detail')
      .getByText('worker-1', { exact: true })
      .waitFor({ timeout: 15000 })
    await dashboard.getByRole('button', { name: '停止综合监控', exact: true }).click()
    await dashboard.locator('.monitor-phase').getByText('已停止', { exact: true }).waitFor()
    assert.equal((await ipc(p, 'monitor_status')).run, null)
    await p.getByRole('button', { name: '关闭运维中心' }).click()
    console.log(
      'Public',
      current,
      'latest manifest, real',
      previous,
      'rollback download and production monitoring OK',
    )
  })
})
