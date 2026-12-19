import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

const current = JSON.parse(readFileSync('package.json', 'utf8')).version
const pieces = current.split('.').map(Number)
const next = [pieces[0], pieces[1], pieces[2] + 1].join('.')
function compareVersions(a, b) {
  const left = a.split('.').map(Number),
    right = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] - right[i]
  return 0
}
const previous = readdirSync('artifacts', { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() &&
      /^\d+\.\d+\.\d+$/.test(entry.name) &&
      compareVersions(entry.name, current) < 0,
  )
  .map((entry) => entry.name)
  .sort((a, b) => compareVersions(b, a))[0]
assert.ok(previous, 'Online rollback tests require the preceding archived release')
const setupName = (version) => `TideTerm_${version}_x64-setup.exe`
const scratch = mkdtempSync(join(tmpdir(), 'TideTerm-online-fixture-'))
const key = join(scratch, 'test.key')
const keyPassword = randomBytes(24).toString('base64url')
const cli = resolve('node_modules/@tauri-apps/cli/tauri.js')
const tauri = (...args) =>
  execFileSync(process.execPath, [cli, 'signer', ...args], { windowsHide: true, stdio: 'pipe' })
tauri('generate', '--ci', '--password', keyPassword, '--write-keys', key)
const testPublicKey = readFileSync(key + '.pub', 'utf8').trim()
const sign = (path, version) => {
  tauri(
    'sign',
    '--private-key-path',
    key,
    '--password',
    keyPassword,
    '--app-version',
    version,
    path,
  )
  return readFileSync(path + '.sig', 'utf8').trim()
}

// This harmless synthetic NSIS package represents a version newer than the
// executable under test. Rollback uses the actual preceding release installer.
const newerSetup = join(scratch, setupName(next))
const nsi = join(scratch, 'update.nsi')
writeFileSync(
  nsi,
  [
    'Unicode true',
    'Name "TideTerm automated online update test"',
    `OutFile "${newerSetup}"`,
    'SilentInstall silent',
    'RequestExecutionLevel user',
    `VIProductVersion "${next}.0"`,
    'VIAddVersionKey "ProductName" "TideTerm"',
    `VIAddVersionKey "ProductVersion" "${next}"`,
    'VIAddVersionKey "FileDescription" "TideTerm automated test"',
    `VIAddVersionKey "FileVersion" "${next}"`,
    'VIAddVersionKey "LegalCopyright" "TideTerm test"',
    'Section',
    'DetailPrint "Harmless fixture"',
    'SectionEnd',
  ].join('\n'),
)
const compiler = join(process.env.LOCALAPPDATA, 'tauri/NSIS-3.13/makensis.exe')
execFileSync(compiler, ['/V2', nsi], { windowsHide: true, stdio: 'pipe' })
const newerSignature = sign(newerSetup, next)
const wrongVersionSignature = sign(newerSetup, previous)
const olderSetup = join(scratch, setupName(previous))
copyFileSync(resolve('artifacts', previous, setupName(previous)), olderSetup)
const olderSignature = sign(olderSetup, previous)
const newerBytes = readFileSync(newerSetup)
const olderBytes = readFileSync(olderSetup)
const repository = '/pdbe361-png/TideTerm/releases'
const api = '/repos' + repository
let base = ''
let mode = 'valid'
let downloads = 0
let interrupted = false
const packagePath = (v) => `${repository}/download/v${v}/${setupName(v)}`
function manifest(version, signature) {
  return {
    version,
    notes: 'Synthetic release description ' + version,
    pub_date: '2026-01-01T00:00:00Z',
    platforms: {
      'windows-x86_64': { url: base + packagePath(version), signature },
    },
  }
}
function release(version, options = {}) {
  return {
    tag_name: 'v' + version,
    draft: false,
    prerelease: false,
    published_at: '2026-01-01T00:00:00Z',
    body: 'Historical release ' + version,
    assets: ['latest.json', setupName(version), setupName(version) + '.sig'].map((name) => ({
      name,
      state: 'uploaded',
    })),
    ...options,
  }
}
const response = (res, body, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}
const server = createServer((req, res) => {
  const path = new URL(req.url, base).pathname
  if (path === repository + '/latest/download/latest.json') {
    if (mode === 'missing') return response(res, {}, 404)
    if (mode === 'old-latest') return response(res, manifest(previous, olderSignature))
    const version =
      mode === 'changed-manifest' ? [pieces[0], pieces[1], pieces[2] + 2].join('.') : next
    const result = manifest(
      version,
      mode === 'wrong-bound-version'
        ? wrongVersionSignature
        : mode === 'bad-signature'
          ? 'YmFkIHNpZ25hdHVyZQ=='
          : newerSignature,
    )
    if (mode === 'bad-source')
      result.platforms['windows-x86_64'].url = 'https://example.invalid/setup.exe'
    return response(res, result)
  }
  if (path === api) {
    return response(res, [
      release(next),
      release(current),
      release(previous),
      release('0.1.1', { draft: true }),
      release('0.1.2', { prerelease: true }),
      release('0.1.3', { assets: [] }),
    ])
  }
  if (path === api + '/tags/v' + previous) return response(res, release(previous))
  if (path === repository + '/download/v' + previous + '/latest.json') {
    return response(res, manifest(previous, olderSignature))
  }
  if (path === packagePath(next) || path === packagePath(previous)) {
    downloads++
    if (mode === 'bad-redirect') {
      res.writeHead(302, { Location: base.replace('127.0.0.1', 'localhost') + packagePath(next) })
      return res.end()
    }
    if (mode === 'oversized') {
      res.writeHead(200, { 'Content-Length': 300 * 1024 * 1024 })
      return res.end()
    }
    const bytes = Buffer.from(path === packagePath(next) ? newerBytes : olderBytes)
    if (mode === 'tampered') bytes[bytes.length - 10] ^= 1
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': bytes.length,
    })
    if (mode === 'network') {
      res.write(bytes.subarray(0, 128))
      return setTimeout(() => res.destroy(), 80)
    }
    if (mode === 'slow') {
      let offset = 0
      const timer = setInterval(() => {
        const end = Math.min(offset + 2048, bytes.length)
        res.write(bytes.subarray(offset, end))
        offset = end
        if (offset === bytes.length) {
          clearInterval(timer)
          res.end()
        }
      }, 80)
      res.on('close', () => {
        if (offset < bytes.length) interrupted = true
        clearInterval(timer)
      })
      return
    }
    return res.end(bytes)
  }
  response(res, {}, 404)
})

await new Promise((done) => server.listen(0, '127.0.0.1', done))
base = 'http://127.0.0.1:' + server.address().port
function dataDirectory() {
  const directory = mkdtempSync(join(tmpdir(), 'TideTerm-online-data-'))
  writeFileSync(join(directory, 'release-fixture.json'), JSON.stringify({ tag_name: 'v' + next }))
  writeFileSync(
    join(directory, 'online-source.json'),
    JSON.stringify({
      baseUrl: base,
      publicKey: testPublicKey,
    }),
  )
  return directory
}
const panel = (p) => p.locator('.online-updates')
const button = (p, name) => panel(p).getByRole('button', { name, exact: true })
const marker = (root) => join(root, 'maintenance-result.json')
async function finish(p, root, app, stopping, action, version, english = false) {
  stopping()
  await p
    .locator('.window-guard')
    .getByRole('button', {
      name: english ? 'Back up and exit' : '备份并退出',
    })
    .click()
    .catch((error) => {
      if (!error.message.includes('Target page, context or browser has been closed')) throw error
    })
  for (let i = 0; i < 100 && app.exitCode === null; i++) await delay(100)
  assert.equal(app.exitCode, 0)
  const result = JSON.parse(readFileSync(marker(root), 'utf8'))
  assert.equal(result.action, action)
  assert.equal(result.version, version)
  assert.equal(result.name, setupName(version))
  assert.ok(result.snapshot && existsSync(join(root, 'snapshots', result.snapshot + '.bin')))
}

try {
  await fixture(async (env) => {
    await env.cmd('native')
    await desktop(
      async function onlineUpgrade(p, root, app, stopping) {
        await login(p, env, 'password', true, false, true, 'Online fixture SSH')
        await p
          .locator('.brand')
          .getByRole('button', { name: '可用新版本 ' + next, exact: true })
          .click()
        await panel(p).getByRole('heading', { name: '在线更新与回退' }).waitFor()
        await button(p, '下载新版 ' + next).waitFor()
        assert.equal(downloads, 0, 'opening an update notice should only check the release')
        console.log('T214 update badge loads the signed-release download action directly')
        const check = button(p, '检查在线更新')
        mode = 'missing'
        await check.click()
        await panel(p).getByText('尚无可用的在线更新清单。').waitFor()
        mode = 'old-latest'
        await check.click()
        await panel(p)
          .getByText('暂无更新 · ' + previous)
          .waitFor()
        assert.equal(await button(p, '下载新版 ' + previous).count(), 0)
        mode = 'bad-source'
        await check.click()
        await panel(p)
          .getByRole('alert')
          .getByText('更新地址与官方发布源不一致，已停止。')
          .waitFor()
        mode = 'valid'
        await check.click()
        await panel(p)
          .getByText('Synthetic release description ' + next)
          .waitFor()
        const download = button(p, '下载新版 ' + next)
        mode = 'changed-manifest'
        const before = downloads
        await download.click()
        await panel(p)
          .getByRole('alert')
          .getByText('安装状态或发布版本已变化，请重新检查版本。')
          .waitFor()
        assert.equal(downloads, before)
        mode = 'slow'
        await download.click()
        await panel(p)
          .getByText('正在下载安装包 · ' + next)
          .waitFor()
        await panel(p).getByRole('progressbar').waitFor()
        await button(p, '取消下载').click()
        await panel(p).getByText('下载已取消。').waitFor()
        for (let i = 0; i < 20 && !interrupted; i++) await delay(100)
        assert.ok(interrupted)
        assert.ok(!existsSync(marker(root)))
        for (const [bad, message] of [
          ['network', '无法连接更新服务或下载中断，请重试。'],
          ['bad-redirect', '无法连接更新服务或下载中断，请重试。'],
          ['oversized', '下载内容超过允许的大小，已停止。'],
          ['tampered', '更新签名或签名版本验证失败，已停止。'],
          ['bad-signature', '更新签名或签名版本验证失败，已停止。'],
          ['wrong-bound-version', '更新签名或签名版本验证失败，已停止。'],
        ]) {
          mode = bad
          await download.click()
          await panel(p).getByRole('alert').getByText(message).waitFor()
          assert.equal(await panel(p).locator('.online-preview').count(), 0)
          assert.ok(!existsSync(marker(root)))
        }
        mode = 'valid'
        await download.click()
        await panel(p)
          .getByText('更新签名及版本验证通过 · ' + next)
          .waitFor()
        await button(p, '确认在线升级 ' + next).click()
        await p.locator('.window-guard').getByRole('button', { name: '取消' }).click()
        await tasks(p, 2)
        assert.ok(!existsSync(marker(root)))
        await button(p, '确认在线升级 ' + next).click()
        await finish(p, root, app, stopping, 'upgrade', next)
        assert.equal((await env.cmd('stats')).auth, 1)
        console.log(
          'T187/T188 online check, progress, cancellation, retry, invalid source, truncated/oversized download, tampering, signed-version mismatch, SSH guard and snapshot OK',
        )
      },
      { directory: dataDirectory() },
    )
  })

  await desktop(
    async function onlineRollback(p, root, app, stopping) {
      mode = 'valid'
      await output(p, '中文回显')
      await click(p, '终端设置')
      await p.getByLabel('界面语言').selectOption('en-US')
      await click(p, '保存设置')
      await click(p, 'Operations center')
      await click(p, 'Configuration & versions')
      await button(p, 'Find previous releases').click()
      const versions = panel(p).getByLabel('Available online rollback versions')
      await versions.waitFor()
      assert.deepEqual(await versions.locator('option').allTextContents(), [previous])
      await versions.selectOption(previous)
      await button(p, 'Download previous version ' + previous).click()
      await panel(p)
        .getByText('Update signature and version verified · ' + previous)
        .waitFor()
      await button(p, 'Confirm online rollback ' + previous).click()
      await finish(p, root, app, stopping, 'rollback', previous, true)
      console.log(
        'T189 signed historical release selection, actual previous package, English UI, protected rollback and snapshot OK',
      )
    },
    { directory: dataDirectory() },
  )
} finally {
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
}
