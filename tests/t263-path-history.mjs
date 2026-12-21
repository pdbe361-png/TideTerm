import assert from 'node:assert/strict'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc, eventually } from './ops.mjs'
import { interruptLine } from './remote-hints.mjs'

const script = '/opt/example_project_service/scripts/refresh.sh'
const name = 'Path history fixture'
const scope = (p) => JSON.stringify([p.id, p.host, p.port, p.user, p.jumpId || ''])
const read = (p, scope) => ipc(p, 'journal', { scope, request: { op: 'read' } })
async function suggestion(p) {
  await p.locator('.native-status').waitFor()
  await p.locator('.xterm-screen:visible').click()
  await p.keyboard.type(script.slice(0, -3))
  await p.locator('.live-hints [role=option]').filter({ hasText: script }).waitFor()
  await p.keyboard.press('Tab')
  await output(p, script)
  await interruptLine(p)
}

await fixture(async (env) => {
  let root, key
  await env.cmd('native')
  await desktop(
    async function pathHistory(p, dir) {
      root = dir
      await login(p, env, 'password', true, false, true, name)
      key = scope((await ipc(p, 'profiles')).find((row) => row.name === name))
      await p.locator('.native-status').waitFor()
      await click(p, '命令历史管理')
      await p.getByLabel('在此目标保存命令历史').check()
      await eventually(async () => (await read(p, key)).enabled, 'history enabled')
      await click(p, '关闭历史管理')
      await p.locator('.xterm-screen:visible').click()
      await p.keyboard.type(script)
      await p.keyboard.press('Enter')
      await output(p, 'sample output')
      await eventually(
        async () => (await read(p, key)).entries.some((row) => row.text === script),
        'absolute path recorded',
      )
      await suggestion(p)
      await p.keyboard.type('echo ' + 'x'.repeat(48))
      await p.keyboard.press('Enter')
      await p.waitForTimeout(400)
      assert.ok(!(await read(p, key)).entries.some((row) => row.text.includes('x'.repeat(48))))
      console.log(
        'T263 ordinary long executable path recorded on native prompt and offered without shell integration; opaque argument excluded',
      )
    },
    { graceful: true },
  )
  await desktop(
    async function pathHistoryReopen(p) {
      await output(p, '中文回显')
      await p.locator('.profile').filter({ hasText: name }).locator('button').first().dblclick()
      await p.locator('form input[type=password]').fill(env.password)
      await click(p, '登录')
      await output(p, 'TEST password READY')
      assert.ok((await read(p, key)).entries.some((row) => row.text === script))
      await suggestion(p)
      console.log(
        'T263 saved absolute executable path suggested after restart and reauthentication',
      )
    },
    { directory: root, graceful: true },
  )
})
