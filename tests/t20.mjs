import { createServer, connect } from 'node:net'
import { once } from 'node:events'
import { fixture, login } from './fixture.mjs'
import { desktop, tasks, output } from './desktop.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const host = '127.0.0.1'
const echo = createServer((socket) => {
  socket.on('error', () => {})
  socket.pipe(socket)
})
echo.listen(0, host)
await once(echo, 'listening')
const dest = echo.address().port
async function released(port) {
  for (let attempt = 0; attempt < 30; attempt++) {
    const client = connect(port, host)
    const refused = await once(client, 'connect').then(
      () => false,
      (e) => e.code === 'ECONNREFUSED',
    )
    client.destroy()
    if (refused) return
    await delay(100)
  }
  assert.fail('port still listening')
}
try {
  await fixture(async (env) =>
    desktop(async function tunnel(page) {
      await login(page, env, 'password', true)
      await env.cmd('allow ' + dest)
      const start = async (check = false) => {
        await page.getByLabel('SSH 隧道').click()
        await page.getByLabel('目标端口').fill(String(dest))
        const submit = page.getByText('启动隧道', { exact: true })
        if (check) {
          await page.getByLabel('本地端口').fill(String(dest))
          await submit.click()
          await page.getByText(/本地端口不可用/).waitFor()
          await page.getByLabel('本地端口').fill('0')
        }
        await submit.click()
        const address = await page.getByTestId('listener').innerText()
        assert.match(address, /^127\.0\.0\.1:\d+$/)
        await page.getByLabel('关闭隧道窗口').click()
        return Number(address.split(':')[1])
      }
      const port = await start(true)
      const client = connect(port, host)
      await once(client, 'connect')
      const bytes = Buffer.from([0, 1, 128, 13, 10, 255])
      const received = once(client, 'data', { signal: AbortSignal.timeout(5000) })
      client.write(bytes)
      assert.deepEqual((await received)[0], bytes)
      assert.equal((await env.cmd('stats')).forwarded, 1)
      const closed = new Promise((resolve) => client.once('close', resolve))
      client.on('error', () => {})
      await page.getByLabel('SSH 隧道').click()
      await page.getByText('停止隧道', { exact: true }).click()
      await page.getByText('启动隧道', { exact: true }).waitFor()
      await Promise.race([
        closed,
        delay(2500, null, { ref: false }).then(() => {
          throw Error('client leaked')
        }),
      ])
      await released(port)
      await page.getByLabel('关闭隧道窗口').click()
      await page.locator('.xterm-screen:visible').click()
      await page.keyboard.insertText('stillOK')
      await output(page, 'stillOK')
      const next = await start()
      await page.locator('.tab.active .tiny').click()
      await page
        .locator('.close-guard')
        .getByText(new RegExp('端口 ' + next))
        .waitFor()
      await page.getByRole('button', { name: '确认关闭标签' }).click()
      await tasks(page, 1)
      await released(next)
      console.log(
        'T20 occupied port, loopback bind, binary echo, forwarding shutdown, independent shell, tab close OK',
      )
    }),
  )
} finally {
  echo.close()
}
