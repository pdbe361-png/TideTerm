import { desktop, output } from './desktop.mjs'
import { seed, click, ipc, center, back } from './ops.mjs'
import { fixture } from './fixture.mjs'
import { injectPaste } from './paste.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function statistics(p) {
    const [first, second] = await seed(p, 2, env.port)
    first.meta = { env: '测试' }
    second.user = 'alternative'
    for (const profile of [first, second]) await ipc(p, 'save_profile', { profile })
    await p.reload()
    await click(p, '会话管理')
    await p.locator('.line').first().getByText('检测端口').click()
    await p.getByText('TCP 端口可达').waitFor()
    assert.equal((await env.cmd('stats')).auth, 0)
    await click(p, '关闭会话管理')
    await p
      .locator('#profile-' + first.id + ' button')
      .first()
      .dblclick()
    await p.getByText('信任并保存', { exact: true }).click()
    await p.locator('form input[type=password]').fill(env.password)
    await click(p, '登录')
    await output(p, 'TEST password READY')
    await click(p, '会话管理')
    await p.getByLabel('最近使用').check()
    await p.getByText(/成功 1 次/).waitFor()
    assert.equal(await p.locator('.library .line').count(), 1)
    await p.getByLabel('选择所列会话').check()
    await p.getByLabel('批量修改项目').selectOption('env')
    await p.getByLabel('批量环境').selectOption('生产')
    await click(p, '预览修改')
    await click(p, '确认修改')
    await p.getByText('已更新 1 条会话').waitFor()
    await p.locator('.tab.active .env-tag').filter({ hasText: '生产' }).waitFor()
    assert.equal((await env.cmd('stats')).auth, 1)
    await click(p, '关闭会话管理')
    console.log('T91 single TCP check with zero auth, last use and count OK')
    await injectPaste(p, 'echo safe')
    await p.getByText('确认生产环境粘贴').waitFor()
    assert.equal(await p.locator('.veil .env-tag:visible').innerText(), '生产')
    await click(p, '取消')
    assert.doesNotMatch(await p.locator('.xterm-rows:visible').innerText(), /echo safe/)
    await click(p, '命令栏')
    await p.getByLabel('命令输入').fill('echo preview')
    await p.getByLabel('命令输入').press('Enter')
    await p.locator('.veil .endpoint').filter({ hasText: '生产' }).first().waitFor()
    await click(p, '取消')
    await click(p, '关闭命令栏')
    await center(p, '批量操作')
    await p.getByLabel('选择 节点 1').check()
    await click(p, '预览操作')
    await p.getByText(/包含生产环境/).waitFor()
    await click(p, '取消')
    await back(p)
    await p.getByLabel('切换登录账号').selectOption(second.id)
    await p.locator('form input[type=password]').waitFor()
    assert.equal(await p.locator('.tab').count(), 3)
    assert.equal((await env.cmd('stats')).auth, 1)
    console.log(
      'T92 production paste, composer and batch guards OK, alternate account keeps original tab',
    )
  }),
)
