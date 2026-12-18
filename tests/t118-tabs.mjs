import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, seed, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
await desktop(async function offlineCatalog(p) {
  const profiles = await seed(p, 1000)
  await p.waitForFunction(() => document.querySelectorAll('.profile').length === 1000, undefined, {
    timeout: 30000,
  })
  const loaded = await p.evaluate(() => Math.round(performance.now()))
  const filter = Date.now()
  await p.getByPlaceholder('搜索会话、地址或分组').fill('节点 1000')
  await p.waitForFunction(() => document.querySelectorAll('.profile').length === 1)
  console.log('T118 catalog reload ms', loaded, 'search ms', Date.now() - filter)
  assert.equal((await ipc(p, 'profiles')).length, profiles.length)
  await tasks(p, 1)
  console.log('T118 1000 saved profiles, offline load and filter OK')
})
await fixture((env) =>
  desktop(async function liveTabs(p) {
    await output(p, '中文回显')
    await click(p, '关闭 本地回显')
    await login(p, env, 'password', true, false, true)
    for (let i = 1; i < 50; i++) {
      await p.locator('.profile button').first().dblclick()
      await p.locator('form:visible input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
    }
    await tasks(p, 50)
    assert.equal((await env.cmd('stats')).active, 50)
    console.log('T118 online', await ipc(p, 'resources'))
    const start = Date.now()
    for (let block = 0; block < 50; block++) {
      await p.evaluate(async () => {
        const buttons = Array.from(document.querySelectorAll('.tab-label'))
        for (let n = 0; n < 100; n++) {
          const b = buttons[n % 50]
          b.click()
          await new Promise((r) => requestAnimationFrame(r))
          if (!b.closest('.tab.active')) throw Error('wrong selected tab')
        }
      })
      if (block % 10 === 9)
        console.log('T118 switches', (block + 1) * 100, 'elapsed', Date.now() - start)
    }
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.press('Control+d')
    await output(p, 'CTRL_D_OK')
    assert.equal((await env.cmd('stats')).ctrl, 1)
    for (let i = 0; i < 50; i++) {
      await p.locator('.tab.active .tiny').click()
      await click(p, '确认关闭标签')
    }
    await tasks(p, 0)
    await p.waitForTimeout(800)
    assert.equal((await env.cmd('stats')).active, 0)
    console.log('T118 released', await ipc(p, 'resources'))
    console.log('T118 50 online, 5000 switches, Ctrl+D and full teardown OK')
  }),
)
