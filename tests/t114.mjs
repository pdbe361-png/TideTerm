import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
process.env.TIDE_TEST_STALL = '1'
await fixture((a) =>
  fixture((b) =>
    desktop(async function isolatedFiles(p) {
      for (const host of [a, b]) {
        writeFileSync(join(host.root, 'remote', 'test.bin'), 'one-' + host.port)
        await login(p, host, 'password', true)
        await click(p, '远程文件')
        await p.locator('.files:visible').getByTitle('test.bin', { exact: true }).waitFor()
      }
      const active = p.locator('.files:visible')
      async function send(host) {
        await active.getByRole('button', { name: '下载 test.bin', exact: true }).click()
        await p.getByPlaceholder('填写完整路径或点击选择').fill(join(host.root, 'target.bin'))
        await click(p, '开始下载')
      }
      await a.cmd('stallFiles')
      await p.locator('.tab-label').nth(1).click()
      await send(a)
      await p.locator('.tab-label').nth(2).click()
      await send(b)
      await active.locator('.task[data-status=done]').waitFor()
      assert.equal(readFileSync(join(b.root, 'target.bin'), 'utf8'), 'one-' + b.port)
      await p.locator('.tab-label').nth(1).click()
      await active
        .locator('.task[data-status=failed]')
        .filter({ hasText: '长时间无进展' })
        .waitFor()
      assert.ok(!existsSync(join(a.root, 'target.bin')))
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.insertText('shell-alive')
      await output(p, 'shell-alive')
      await a.cmd('fastFiles')
      await click(p, '关闭传输提醒')
      await click(p, '重试')
      await active.locator('.task[data-status=done]').waitFor()
      assert.equal(readFileSync(join(a.root, 'target.bin'), 'utf8'), 'one-' + a.port)
      console.log('T114 stalled SFTP isolated, other transfer, same shell and retry OK')
    }),
  ),
)
