import { filesTest, pathTo } from './files.mjs'
import { output } from './desktop.mjs'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await filesTest(async ({ p, env, local, remote, start, press }) => {
  await env.cmd('native')
  mkdirSync(join(remote, "it's here"))
  writeFileSync(join(local, 'sample.txt'), 'test')
  await p.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (path) => {
          window.copied = path
        },
      },
    }),
  )
  await start()
  await press('sample.txt')
  await press('开始上传')
  await press('复制上传路径')
  assert.equal(await p.evaluate(() => window.copied), '/sample.txt')
  await press('资料')
  await press('打开上传目录')
  await p.getByTitle('资料', { exact: true }).waitFor()
  await press('双栏文件管理')
  await press('跟随终端目录')
  const term = p.locator('.xterm-screen:visible')
  await term.click()
  await p.keyboard.type('cwd-bad')
  await p.keyboard.press('Enter')
  await p.waitForTimeout(320)
  const remoteDir = p.getByLabel('远程目录', { exact: true })
  assert.equal(await remoteDir.inputValue(), '/')
  assert.equal(await p.locator('.directory [role=alert]').count(), 0)
  await p.keyboard.type('cwd-ok')
  await p.keyboard.press('Enter')
  await p.waitForFunction(() => document.querySelector('[aria-label=远程目录]').value === '/资料')
  await press('跟随终端目录')
  await pathTo(p, '远程', "/it's here")
  await press('终端切换到此目录')
  const cmd = "cd -- '/it'\\''s here'"
  assert.equal(await p.locator('.files dialog pre').textContent(), cmd)
  const count = (await env.cmd('stats')).typed
  await press('取消')
  assert.equal((await env.cmd('stats')).typed, count)
  await press('终端切换到此目录')
  await press('填入终端')
  await output(p, cmd)
  assert.equal((await env.cmd('stats')).typed, count + Buffer.byteLength(cmd))
  await p.keyboard.press('Control+c')
  await pathTo(p, '远程', '/')
  await p.getByTitle('sample.txt', { exact: true }).dragTo(term)
  await output(p, "'/sample.txt'")
  console.log(
    'T101 OSC 7 follows matching host, quoted cd preview, no Enter, drag, copy and reveal upload OK',
  )
})
