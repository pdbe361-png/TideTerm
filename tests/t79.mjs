import { desktop, output } from './desktop.mjs'
import { fixture } from './fixture.mjs'
import { seed, ipc, click } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function related(p) {
    await env.cmd('native')
    const rows = await seed(p, 4, env.port)
    rows[2].group = '其他'
    await ipc(p, 'save_profile', { profile: rows[2] })
    for (const row of rows.slice(1)) {
      const scope = JSON.stringify([row.id, row.host, row.port, row.user, ''])
      const apply = (op, extra = {}) => ipc(p, 'journal', { scope, request: { op, ...extra } })
      await apply('enable')
      await apply('hit', { command: 'zz-scope-' + row.name.slice(-1) })
      if (row === rows[3]) await apply('disable')
    }
    await p.reload()
    await p.locator('.profile').getByText('节点 1').dblclick()
    await p.getByText('信任并保存', { exact: true }).click()
    await p.locator('form input[type=password]').fill(env.password)
    await click(p, '登录')
    await p.locator('.native-status').waitFor()
    const term = p.locator('.xterm-screen:visible')
    await term.click()
    await p.keyboard.type('zz-scope-')
    await output(p, '# zz-scope-')
    const list = p.locator('.live-hints code')
    assert.equal(await list.count(), 0)
    const change = async (mode) => {
      await click(p, '终端设置')
      await click(p, '自动补全')
      await p.getByLabel('历史推荐范围').selectOption(mode)
      await click(p, '保存设置')
      await term.click({ position: { x: 8, y: 8 } })
    }
    await change('group')
    await list.first().waitFor()
    assert.deepEqual(await list.allTextContents(), ['zz-scope-2'])
    await change('all')
    await list.nth(1).waitFor()
    assert.deepEqual((await list.allTextContents()).sort(), ['zz-scope-2', 'zz-scope-3'])
    await change('target')
    await list.first().waitFor({ state: 'hidden' })
    assert.equal((await env.cmd('stats')).auth, 1)
    console.log('T79 current, same group, all SSH, disabled target excluded, no extra logins OK')
  }),
)
