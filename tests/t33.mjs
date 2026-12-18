import { desktop, output } from './desktop.mjs'
import { center, click, ipc, back } from './ops.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await desktop(async function assistant(p, root) {
  await output(p, '中文回显')
  const press = (n) => click(p, n)
  await center(p, 'AI 辅助')
  const enabled = p.getByLabel('仅本次启用'),
    txt = p.getByLabel('错误信息')
  assert.equal(await enabled.isChecked(), false)
  assert.equal(await txt.count(), 0)
  const network = []
  p.on('request', (req) => {
    if (/^https?:/.test(req.url()) && !req.url().includes('.localhost')) network.push(req.url())
  })
  await enabled.check()
  await press('读取终端选区')
  await p.getByText(/请先在当前终端选中/).waitFor()
  assert.equal(await txt.inputValue(), '')
  await txt.fill('fixture-remote no space left on device\n请求超时')
  await press('本地分析')
  await p.getByText('磁盘空间或配额', { exact: true }).waitFor()
  await p.getByText('连接超时', { exact: true }).waitFor()
  await txt.fill('unrelated line')
  await press('本地分析')
  await p.getByText(/无法判断/).waitFor()
  await enabled.uncheck()
  await enabled.check()
  assert.equal(await txt.inputValue(), '')
  await back(p)
  await center(p, 'AI 辅助')
  assert.equal(await enabled.isChecked(), false)
  assert.deepEqual(network, [])
  assert.deepEqual(await ipc(p, 'ops_list'), [])
  assert.equal(
    readFileSync(join(root, 'diagnostics.log'), 'utf8').includes('fixture-remote'),
    false,
  )
  console.log(
    'T33 opt-in, no automatic capture, bilingual nearest samples, abstain, reset, no HTTP or persisted input OK',
  )
})
