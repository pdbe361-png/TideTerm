import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, seed } from './ops.mjs'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
await fixture((env) =>
  desktop(async function links(p) {
    writeFileSync(join(env.root, 'remote', '资料', 'log.txt'), 'sample')
    await seed(p, 2)
    await login(p, env, 'password', true)
    const screen = p.locator('.xterm-screen:visible')
    const hit = async (value, ctrl = true) => {
      const row = p.locator('.xterm-rows:visible>div').filter({ hasText: value }).first()
      await row.waitFor()
      const r = await row.boundingBox()
      await p.mouse.move(r.x + 54, r.y + r.height / 2)
      await p.waitForTimeout(180)
      if (ctrl) await p.keyboard.down('Control')
      await p.mouse.click(r.x + 54, r.y + r.height / 2)
      if (ctrl) await p.keyboard.up('Control')
    }
    const url = 'https://example.test/info'
    for (const value of [url, '127.0.0.1:22', '/资料', '/资料/log.txt']) {
      await screen.click()
      await p.keyboard.insertText('中 ' + value)
      await p.keyboard.press('Enter')
      await output(p, value)
    }
    await hit(url, false)
    assert.equal(await p.locator('dialog[open]').count(), 0)
    await hit(url)
    await p.locator('dialog[open] pre').filter({ hasText: url }).waitFor()
    await click(p, '取消')
    console.log('T63 CJK position, plain click inert, Ctrl+click opens confirmation, cancel OK')
    await hit('127.0.0.1:22')
    await p.waitForFunction(
      () => document.querySelector('.profile-filter input').value === '127.0.0.1',
    )
    assert.equal(await p.locator('.profile').count(), 2)
    assert.equal((await env.cmd('stats')).auth, 1)
    console.log('T65 host search, both saved profiles, no new connection OK')
    await hit('中 /资料')
    await p.waitForFunction(
      () => document.querySelector('[aria-label=远程目录]')?.value === '/资料',
    )
    await hit('log.txt')
    await p.getByText('下载文件', { exact: true }).waitFor()
    assert.equal(
      await p.locator('dialog[open] input[readonly]').last().inputValue(),
      '/资料/log.txt',
    )
    await click(p, '取消')
    console.log('T64 SFTP navigation and prefilled download without transfer OK')
  }),
)
