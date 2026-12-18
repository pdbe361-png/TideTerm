import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function scrollOutput(p, dir) {
    await login(p, env, 'password', true, false, true, 'scroll-one')
    const send = async (t) => {
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.insertText(t)
      await output(p, t)
    }
    await send('not-captured')
    await click(p, '磁盘回滚')
    const body = p.locator('.scroll-history:visible pre')
    await body.filter({ hasText: '暂无记录' }).waitFor()
    assert.equal(await body.innerText(), '暂无记录')
    assert.equal(await p.getByRole('button', { name: '开始记录', exact: true }).isDisabled(), true)
    await p.getByLabel('我了解输出可能含有敏感信息').check()
    await click(p, '开始记录')
    await click(p, '关闭回滚窗口')
    const marker = 'T115-sensitive-fixture'
    await send(marker)
    await click(p, '磁盘回滚')
    await click(p, '停止并保存')
    await body.filter({ hasText: marker }).waitFor()
    assert.ok(!(await body.innerText()).includes('not-captured'))
    assert.ok(!readFileSync(join(dir, 'tideterm.db')).includes(marker))
    await click(p, '关闭回滚窗口')
    await login(p, env, 'password', false, false, true, 'scroll-two')
    await click(p, '磁盘回滚')
    await body.filter({ hasText: '暂无记录' }).waitFor()
    await click(p, '关闭回滚窗口')
    await p.locator('.tab-label').nth(1).click()
    await click(p, '磁盘回滚')
    await body.filter({ hasText: marker }).waitFor()
    await click(p, '清除本会话记录')
    await click(p, '确认清除记录')
    await body.filter({ hasText: '暂无记录' }).waitFor()
    console.log('T115 opt-in, encrypted scrolling, independent saved profile and clear OK')
  }),
)
