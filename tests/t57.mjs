import { randomUUID } from 'node:crypto'
import { desktop, output } from './desktop.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
await desktop(async function template(p) {
  await output(p, '中文回显')
  await ipc(p, 'save_snippet', {
    item: { id: randomUUID(), name: '服务日志', body: 'echo ${服务} ${服务} ${时间}' },
  })
  await click(p, '命令栏')
  const choose = async () => {
    await p.getByText('服务日志', { exact: true }).click()
    await p.getByLabel('参数 时间').fill('10')
  }
  await click(p, '快捷命令')
  await choose()
  const arg = p.getByLabel('参数 服务')
  await arg.fill('abc; pwd')
  assert.equal(await p.getByText('仅填入').isEnabled(), false)
  await click(p, '取消')
  await choose()
  await arg.fill('nginx')
  const value = 'echo nginx nginx 10'
  assert.equal(await p.locator('.library pre').innerText(), value)
  await click(p, '仅填入')
  assert.equal(await p.getByLabel('命令输入').inputValue(), value)
  await click(p, '快捷命令')
  await choose()
  await arg.fill('nginx')
  await click(p, '核对并发送')
  await p.locator('.veil pre').waitFor()
  assert.doesNotMatch(await p.locator('.xterm-rows').innerText(), /nginx/)
  await click(p, '确认发送')
  await output(p, value)
  console.log('T57 named and repeated parameters, validation, cancel, fill, confirm OK')
})
