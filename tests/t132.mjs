import { filesTest } from './files.mjs'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await filesTest(async ({ p, env, start, remote, press }) => {
  const file = (name, body) => writeFileSync(join(remote, name), body)
  file(
    'big.log',
    'abc\n' +
      'x'.repeat(65492) +
      '2026-12-17 22:04:01  WARN  timeout  | ' +
      '中间Needle\n' +
      'x'.repeat(2 * 1024 * 1024),
  )
  file('utf16.txt', Buffer.from('\ufeff' + 'x'.repeat(32766) + '🍃你好\r\n下一行', 'utf16le'))
  file('many.txt', 'batch answer\n'.repeat(555))
  file('bad.log', 'bad\0file')
  file('other.md', '中间Needle')
  await start()
  await press('内容搜索')
  const search = async (q, pattern, enc = 'auto') => {
    await p.getByLabel('查找文件内容').fill(q)
    await p.getByLabel('文件过滤').fill(pattern)
    await p.getByLabel('搜索编码').selectOption(enc)
    await press('搜索内容')
  }
  await env.cmd('slowFiles')
  await search('Needle', 'big.log')
  await press('取消搜索')
  await p.getByText(/搜索已取消/).waitFor()
  await env.cmd('fastFiles')
  await search('answer', 'many.*')
  await p.getByText(/匹配 500 行.*截断/).waitFor()
  assert.equal(await p.locator('.hits button').count(), 500)
  await search('🍃你好', 'utf??.txt', 'le')
  await p.getByText('/utf16.txt · 第 1 行').click()
  await p.getByText(/字节 65534 · UTF-16 只读/).waitFor()
  assert.ok((await p.locator('pre.hits').innerText()).startsWith('🍃你好'))
  await press('返回结果')
  await search('中间needle', '*.log')
  await p.getByText(/匹配 1 行.*跳过 1/).waitFor()
  await p.locator('dialog details summary').click()
  await p.getByText(/bad.log · 二进制/).waitFor()
  await p.screenshot({ path: 'test-results/search92-demo.png' })
  await p.getByText('/big.log · 第 2 行').click()
  await p.getByText(/定位到第 2 行 · 字节 65534/).waitFor()
  const el = p.getByLabel('远程文本')
  assert.ok((await el.inputValue()).startsWith('中间Needle'))
  assert.equal(
    await el.evaluate((v) => v.value.slice(v.selectionStart, v.selectionEnd)),
    '中间Needle',
  )
  console.log(
    'T132 cancelled slow search, batched results 500 lines, UTF-16 split surrogate, long UTF-8 split match, filters, skipped binary and offset highlight OK',
  )
})
