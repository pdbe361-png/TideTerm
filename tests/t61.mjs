import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function blocks(p) {
    await login(p, env, 'password', true)
    await p.evaluate(() => {
      window.copies = []
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (s) => window.copies.push(s) },
      })
    })
    await click(p, '终端设置')
    await click(p, '终端增强')
    await p.getByLabel('命令完成时在应用内提醒').check()
    await click(p, '保存设置')
    await click(p, 'Shell 集成')
    await click(p, '仅在本次 Bash 启用')
    const status = p.locator('.shell-status')
    await status.waitFor()
    const run = async (text) => {
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.type(text)
      await p.keyboard.press('Enter')
    }
    await run('slow')
    await status.filter({ hasText: '运行中' }).waitFor()
    await status.filter({ hasText: '退出码 0' }).waitFor()
    assert.match(await status.innerText(), /\d{3,} ms/)
    await p
      .getByText(/127.0.0.1 · 退出码 0/)
      .last()
      .waitFor()
    await run('fail')
    await status.filter({ hasText: '退出码 7' }).waitFor()
    await run('unknown')
    await status.filter({ hasText: '结果未知' }).waitFor()
    console.log('T61 running, duration, nonzero, missing status and toast OK')
    await click(p, '查看命令块')
    const block = p.locator('.command-blocks details').nth(1)
    await block.locator('summary').click()
    assert.equal(await block.locator('pre').innerText(), 'sample output')
    for (const name of ['复制命令', '复制输出', '复制整块']) await click(p, name)
    assert.deepEqual(await p.evaluate(() => window.copies), [
      'fail',
      'sample output',
      'fail\nsample output',
    ])
    await p.screenshot({ path: 'test-results/command-blocks.png' })
    await block.locator('summary').click()
    assert.equal(await block.locator('pre').isVisible(), false)
    await click(p, '关闭命令块')
    await output(p, 'sample output')
    console.log('T62 fold, copy command/output/whole block, original output retained OK')
    await run('long')
    await status.filter({ hasText: '退出码 0' }).waitFor()
    await click(p, '查看命令块')
    const top = p.locator('.command-blocks details').first()
    await top.locator('summary').click()
    await top.getByText(/仅显示末尾/).waitFor()
    await click(p, '保存输出')
    await click(p, '确认保存输出')
    await p.getByText(/已保存，可在命令历史/).waitFor()
    await click(p, '关闭命令块')
    await click(p, '命令历史管理')
    await click(p, '输出归档')
    await click(p, 'long')
    assert.ok((await p.locator('.journal pre').innerText()).includes('sample output'))
    await click(p, '返回列表')
    await click(p, '清空归档')
    await click(p, '确认清空')
    await p.getByText('暂无输出归档').waitFor()
    console.log('T69 bounded output, explicit archival, readback, purge OK')
  }),
)
