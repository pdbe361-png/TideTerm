import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { desktop, output, tasks } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import { pathTo } from './files.mjs'
import { interruptLine } from './remote-hints.mjs'

// Two background PTYs and two SFTP streams share their respective SSH transports.
await fixture((env) =>
  desktop(
    async function concurrent95(p) {
      const local = join(env.root, '并发测试')
      const remote = join(env.root, 'remote')
      mkdirSync(local)
      const upload = randomBytes(5 * 1024 * 1024)
      const download = randomBytes(5 * 1024 * 1024)
      writeFileSync(join(local, 'upload.bin'), upload)
      writeFileSync(join(remote, 'download.bin'), download)
      await login(p, env, 'password', true, false, true, '并发上传')
      await click(p, '传输中心')
      await p.getByLabel('单任务限速').fill('256')
      await click(p, '应用限速')
      await click(p, '关闭传输中心')

      const stream = async (uploading) => {
        await click(p, '远程文件')
        await p.getByRole('button', { name: '资料', exact: true }).waitFor()
        await click(p, '双栏文件管理')
        await pathTo(p, '本地', local)
        if (uploading) {
          await p
            .locator('.directory.local:visible')
            .getByRole('button', { name: '上传 upload.bin', exact: true })
            .click()
          await click(p, '开始上传')
        } else {
          await p
            .locator('.directory:not(.local):visible')
            .getByRole('button', { name: '下载 download.bin', exact: true })
            .click()
          await p.getByPlaceholder('填写完整路径或点击选择').fill(join(local, 'received.bin'))
          await click(p, '开始下载')
        }
        await p.locator('.files:visible .task[data-status=running]').waitFor()
        await click(p, '双栏文件管理')
        await p.evaluate(() => {
          const host = [...document.querySelectorAll('.terminal-host')].find((h) => h.clientHeight)
          const state = { seq: 0, errors: 0, done: false }
          window.streams ??= []
          window.streams.push(state)
          host.dataset.measure = 'sequence'
          let buffer = ''
          host.addEventListener('replay-chunk', (e) => {
            buffer += new TextDecoder().decode(e.detail)
            const lines = buffer.split('\r\n')
            buffer = lines.pop()
            for (const row of lines) {
              if (row === 'END_REPLAY') {
                state.done = true
                continue
              }
              if (row !== String(state.seq).padStart(8, '0') + ' ' + 'a'.repeat(69)) state.errors++
              state.seq++
            }
          })
        })
        await p.locator('.xterm-screen:visible').click()
        await p.keyboard.insertText('R2LOG')
        await p.waitForFunction(() => window.streams.at(-1).seq > 0)
      }
      await stream(true)
      await login(p, env, 'password', false, false, true, '并发下载')
      await stream(false)
      await env.cmd('native')
      await login(p, env, 'password', false, false, false, '交互会话')
      await p.locator('.native-status').waitFor()
      await click(p, '传输中心')
      await p.waitForFunction(
        () => document.querySelectorAll('article[data-state=running]').length === 2,
      )
      await p.screenshot({ path: 'test-results/095-concurrent.png' })
      await click(p, '关闭传输中心')
      await p.evaluate(() => {
        const host = [...document.querySelectorAll('.terminal-host')].find((h) => h.clientHeight)
        const rows = host.querySelector('.xterm-rows')
        window.times = []
        let start
        host.addEventListener(
          'keydown',
          (e) => {
            if (e.key === 's') start = performance.now()
          },
          true,
        )
        new MutationObserver(() => {
          if (start && rows.textContent.trimEnd().endsWith('# s')) {
            window.times.push(performance.now() - start)
            start = undefined
          }
        }).observe(rows, { subtree: true, childList: true, characterData: true })
      })
      const deadline = Date.now() + 45000
      while (!(await p.evaluate(() => window.streams.every((s) => s.done)))) {
        assert.ok(Date.now() < deadline, 'concurrent logs stalled')
        await p.locator('.xterm-screen:visible').click()
        await p.keyboard.press('s')
        await output(p, '# s')
        await interruptLine(p)
        await p.waitForTimeout(80)
      }
      const { streams, times } = await p.evaluate(() => ({
        streams: window.streams,
        times: window.times,
      }))
      for (const s of streams) assert.deepEqual(s, { seq: 40000, errors: 0, done: true })
      const p95 = times.sort((a, b) => a - b)[Math.ceil(0.95 * times.length) - 1]
      for (const name of ['并发上传', '并发下载']) {
        await p.locator('.tab').filter({ hasText: name }).locator('.tab-label').click()
        await output(p, 'END_REPLAY')
      }
      await click(p, '传输中心')
      await p.waitForFunction(
        () => document.querySelectorAll('article[data-state=done]').length === 2,
        null,
        { timeout: 45000 },
      )
      assert.ok(readFileSync(join(remote, 'upload.bin')).equals(upload))
      assert.ok(readFileSync(join(local, 'received.bin')).equals(download))
      await p.waitForFunction(
        async () => (await window.__TAURI_INTERNALS__.invoke('resources')).pending === 0,
      )
      const metrics = await ipc(p, 'resources')
      assert.equal(metrics.tasks, 4)
      assert.equal(metrics.registered, 4)
      assert.ok(
        times.length > 30 && p95 < 100 && metrics.peak <= 524288,
        JSON.stringify({ times, metrics }),
      )
      await click(p, '关闭传输中心')
      console.log(
        'T160 2 × 40000 ordered and parsed log lines, concurrent 5 MiB upload + 5 MiB download exact bytes, samples',
        times.length,
        'P95 ms',
        p95,
        'resources',
        JSON.stringify(metrics),
      )
    },
    { graceful: true },
  ),
)

// Directly withhold renderer acknowledgements from a disposable stream to
// exercise real SSH backpressure without pausing the WebView or the test host.
process.env.TIDE_TEST_PROBE = '1'
await fixture((env) =>
  desktop(
    async function withheldAck95(p) {
      await login(p, env, 'password', true, false, true, '积压测试')
      const [profile] = await ipc(p, 'profiles')
      await p.locator('.tab.active .tab-close').click()
      await click(p, '确认关闭标签')
      await tasks(p, 1)
      const id = { tabId: randomUUID(), connectionId: randomUUID() }
      await p.evaluate(
        async ({ id, profile, password }) => {
          const core = window.__TAURI_INTERNALS__
          const state = (window.held = { phase: '', end: 0, tail: '', errors: 0, release: false })
          const pending = new Map()
          const decoder = new TextDecoder()
          let next = 0
          const accept = (message) => {
            if (message.type === 'state') state.phase = message.phase
            if (message.type === 'prompt')
              void core.invoke('reply', { id, request: message.request, answers: [password] })
            if (message.type !== 'output') return
            if (state.end + message.data.length !== message.end) state.errors++
            state.end = message.end
            state.tail = (state.tail + decoder.decode(new Uint8Array(message.data))).slice(-180)
            if (state.release) void core.invoke('ack', { id, end: state.end })
          }
          const cb = core.transformCallback((raw) => {
            if ('end' in raw) {
              core.unregisterCallback(cb)
              return
            }
            pending.set(raw.index, raw.message)
            while (pending.has(next)) {
              accept(pending.get(next))
              pending.delete(next++)
            }
          })
          await core.invoke('open_session', {
            id,
            target: { type: 'ssh', profile },
            events: '__CHANNEL__:' + cb,
          })
        },
        { id, profile, password: env.password },
      )
      await p.waitForFunction(() => window.held.phase === 'online')
      await ipc(p, 'write_input', { id, data: [...Buffer.from('BURST')] })
      await p.waitForFunction(
        async () => (await window.__TAURI_INTERNALS__.invoke('resources')).pending > 455000,
      )
      const before = await env.cmd('stats')
      await p.waitForTimeout(2400)
      assert.equal(await p.evaluate(() => window.held.phase), 'online')
      const held = await ipc(p, 'resources')
      assert.ok(held.pending > 455000 && held.pending <= 524288)
      assert.equal(held.tasks, 2)
      await p.evaluate(async (id) => {
        window.held.release = true
        await window.__TAURI_INTERNALS__.invoke('ack', { id, end: window.held.end })
      }, id)
      await p.waitForFunction(() => window.held.tail.includes('END_BURST'))
      assert.equal(await p.evaluate(() => window.held.errors), 0)
      await p.waitForFunction(
        async () => (await window.__TAURI_INTERNALS__.invoke('resources')).pending === 0,
      )
      await p.waitForTimeout(700)
      const after = await env.cmd('stats')
      assert.ok(after.probes > before.probes, JSON.stringify({ before, after }))
      assert.equal(await p.evaluate(() => window.held.phase), 'online')
      await ipc(p, 'close_session', { id })
      await tasks(p, 1)
      console.log(
        'T160 stalled ACK held',
        held.pending,
        'bytes for 2.4s, resumed ordered output and heartbeat without reconnect',
      )
    },
    { graceful: true },
  ),
)
