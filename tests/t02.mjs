import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

await fixture(async (env) =>
  desktop(async function ssh(page) {
    for (const mode of ['password', 'key', 'interactive']) {
      await login(page, env, mode, mode === 'password')
      await page.locator('.xterm-screen:visible').click()
      if (mode === 'password') {
        await page.keyboard.press('Control+d')
        await output(page, 'CTRL_D_OK')
        assert.equal((await env.cmd('stats')).ctrl, 1)
        console.log('T03 received exactly one 0x04')
      }
      await page.keyboard.type('test-123')
      await output(page, 'test-123')
      await page.locator('.tab.active .tiny').click()
      await page.getByRole('button', { name: '确认关闭标签' }).click()
      await tasks(page, 1)
      console.log('T02', mode, 'OK')
    }
    const before = await env.cmd('rotate')
    await login(page, env, 'password', false, true)
    assert.equal((await env.cmd('stats')).auth, before.auth)
    console.log('T02 rejected changed host key before authentication')
  }),
)
if (process.env.TIDE_PTY_TEST === '1') {
  const code = `import os,pty,termios,select
m,s=pty.openpty()
a=termios.tcgetattr(s)
a[3]|=termios.ICANON
a[6][termios.VEOF]=bytes([4])
termios.tcsetattr(s,termios.TCSANOW,a)
os.write(m,bytes([4]))
assert select.select([s],[],[],2)[0]
assert os.read(s,64)==bytes()
print('T03 canonical EOF OK')`
  const res = spawnSync('wsl.exe', ['--exec', '/usr/bin/python3', '-c', code], {
    windowsHide: true,
    timeout: 25000,
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, res.stderr || res.stdout)
  console.log(res.stdout)
}
