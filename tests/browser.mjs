// Component test with a deliberately fragmented transport. No desktop APIs or remote hosts.
import { chromium } from 'playwright-core'
import { preview } from 'vite'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { t01 } from './desktop.mjs'
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 740 } })
  page.setDefaultTimeout(5500)
  page.on('pageerror', (e) => console.error(e.message))
  await page.addInitScript(() => {
    let next = 0
    const callbacks = new Map(),
      sessions = new Map(),
      applicationListeners = new Set()
    const encoder = new TextEncoder()
    window.__TAURI_INTERNALS__ = {
      transformCallback(cb) {
        callbacks.set(++next, cb)
        return next
      },
      unregisterCallback(id) {
        callbacks.delete(id)
      },
      async invoke(cmd, a) {
        if (cmd === 'active_tasks') return sessions.size
        if (cmd === 'plugin:event|listen') {
          applicationListeners.add(a.handler)
          return a.handler
        }
        const c = a?.id?.connectionId
        if (cmd === 'open_session') {
          const channel = a.events
          let n = 0,
            end = 0
          const send = (message) => callbacks.get(channel.id)?.({ index: n++, message })
          const put = (data) =>
            send({ type: 'output', end: (end += data.length), data: Array.from(data) })
          sessions.set(c, {
            put,
            close: () => callbacks.get(channel.id)?.({ index: n, end: true }),
          })
          send({ type: 'state', phase: 'online', reason: '', retry: false })
          const bytes = encoder.encode('中文回显  \x1b[32m●\x1b[0m  UTF-8\r\n')
          put(bytes.slice(0, 1))
          put(bytes.slice(1))
        } else if (cmd === 'close_session') {
          sessions.get(c)?.close()
          sessions.delete(c)
        } else if (cmd === 'write_input') {
          sessions.get(c)?.put(a.data[0] === 4 ? [94, 68] : a.data)
        }
      },
    }
    window.testListenerCount = () =>
      [...callbacks.keys()].filter((id) => !applicationListeners.has(id)).length
  })
  await page.goto(server.resolvedUrls.local[0])
  await t01(page)
  assert.equal(
    await page.locator('.brand-version').textContent(),
    JSON.parse(readFileSync('package.json', 'utf8')).version,
  )
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
      return type.startsWith('webgl') ? null : original.call(this, type, ...rest)
    }
  })
  await page.getByLabel('切换渲染模式').click()
  await page.getByText(/图形加速不可用/).waitFor()
  assert.equal(await page.getByLabel('切换渲染模式').innerText(), 'DOM')
  await page.locator('.xterm-screen').click()
  await page.keyboard.type('after-fallback')
  await page.waitForFunction(() =>
    document.querySelector('.xterm-rows').textContent.includes('after-fallback'),
  )
  console.log('T09 WebGL unavailable, DOM fallback and input OK')
  await page.getByLabel('关闭 本地回显', { exact: true }).click()
  assert.equal(await page.evaluate(() => window.testListenerCount()), 0)
  console.log('T01 listeners returned to 0')
  assert.equal(await page.getByText(/导入 WindTerm/).count(), 0)
  console.log('T170 standalone session UI OK')
} finally {
  await browser.close()
  await server.close()
}
