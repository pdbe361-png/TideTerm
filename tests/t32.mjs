import { desktop, output } from './desktop.mjs'
import { click, center, ipc } from './ops.mjs'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
await desktop(async function plugins(p) {
  await output(p, '中文回显')
  await p.locator('.xterm-screen').click()
  await p.keyboard.insertText('queue_saturated')
  await output(p, 'queue_saturated')
  const press = (n) => click(p, n)
  await center(p, '插件管理')
  const input = p.getByLabel('选择插件文件')
  const path = resolve('examples/log-rules.json')
  const invalid = { ...JSON.parse(readFileSync(path, 'utf8')), script: 'unsupported' }
  await input.setInputFiles({
    name: 'no.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(invalid)),
  })
  await p.getByText(/插件格式无效/).waitFor()
  assert.deepEqual(await ipc(p, 'ops_list'), [])
  await input.setInputFiles(path)
  await p.getByText('核对规则 · 订单平台').waitFor()
  await press('安装插件')
  await p.getByText(/3 条规则 · 已停用/).waitFor()
  async function verify(n) {
    await press('日志分析')
    await press('读取终端')
    await press('警告日志')
    assert.equal(await p.locator('.log-row').count(), n)
    await press('插件管理')
  }
  await verify(0)
  await press('启用')
  await p.getByText(/3 条规则 · 已启用/).waitFor()
  await verify(1)
  await press('停用')
  await p.getByText(/3 条规则 · 已停用/).waitFor()
  await verify(0)
  await press('卸载 订单平台')
  await press('确认卸载')
  await p.getByText(/尚未安装插件/).waitFor()
  console.log(
    'T32 unknown field rejected, manifest preview, default off, log impact on/off and uninstall OK',
  )
})
