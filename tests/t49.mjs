import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'
await desktop(async function finder(p) {
  await output(p, '中文回显')
  const press = (name) => click(p, name)
  await p.locator('.xterm-screen').click()
  await p.keyboard.insertText('中文 RIVER river riverbank port-21 port-22')
  await output(p, 'port-22')
  await p.keyboard.press('Control+Shift+f')
  const field = p.getByPlaceholder('查找终端内容')
  const status = p.getByLabel('查找结果')
  const result = async (text) => status.filter({ hasText: text }).waitFor()
  await field.fill('river')
  await field.press('Enter')
  await result('1 / 3')
  await press('区分大小写')
  await result('1 / 2')
  await press('整词匹配')
  await result('1 / 1')
  await field.fill('port-2[12]')
  await press('正则表达式')
  await result('1 / 2')
  await field.press('Enter')
  await result('2 / 2')
  await field.press('Shift+Enter')
  await result('1 / 2')
  await p.screenshot({ path: 'test-results/search-demo.png' })
  await field.fill('[')
  await field.press('Enter')
  await result('正则表达式无效')
  await field.fill('xmissing')
  await field.press('Enter')
  await result('无匹配')
  await p.evaluate(() => {
    window.originalWorker = window.Worker
    window.Worker = class {
      postMessage() {}
      terminate() {
        window.interrupted = true
      }
    }
  })
  await field.fill('timeout-check')
  await field.press('Enter')
  await result('超时')
  assert.equal(await p.evaluate(() => window.interrupted), true)
  await p.evaluate(() => (window.Worker = window.originalWorker))
  await field.fill('port-2[12]')
  await field.press('Enter')
  await result('1 / 2')
  await field.press('Escape')
  assert.equal(await field.count(), 0)
  await p.waitForFunction(() => document.activeElement.matches('.terminal-host textarea'))
  await p.keyboard.insertText('find-ok')
  await output(p, 'find-ok')
  await p.keyboard.press('Control+Shift+f')
  await field.fill('port')
  await field.press('Enter')
  await press('新建回显标签')
  assert.equal(await field.count(), 0)
  console.log(
    'T49 case, whole words, regex worker, count, next/previous, invalid and empty matches, Esc focus and switch cleanup OK',
  )
})
