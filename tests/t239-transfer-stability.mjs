import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, eventually, ipc } from './ops.mjs'
import { pathTo } from './files.mjs'
import { configureTransfers, uploadBatch } from './transfer-settings.mjs'
import { interruptLine } from './remote-hints.mjs'

await fixture((env) =>
  desktop(async function mixedWindowLoad(p) {
    const names = ['Parallel A', 'Parallel B']
    const remote = join(env.root, 'remote')
    const folders = names.map((_, i) => join(env.root, `local-${i}`))
    const jobs = folders.map((folder, index) => {
      mkdirSync(folder)
      return Array.from({ length: 4 }, (_, i) => {
        const name = `mixed-${index}-${i}.bin`
        writeFileSync(join(folder, name), Buffer.alloc(3 * 1024 * 1024, index * 8 + i + 1))
        return name
      })
    })
    for (let i = 0; i < names.length; i++)
      await login(p, env, 'password', i === 0, false, true, names[i])
    await configureTransfers(p, { perSession: 3, window: 4, taskRate: 256 })
    const select = (name) =>
      p.locator('.tab').filter({ hasText: name }).locator('.tab-label').click()
    for (let i = 0; i < names.length; i++) {
      await select(names[i])
      await click(p, '远程文件')
      if (!(await p.locator('.directory.local:visible').count())) await click(p, '双栏文件管理')
      await pathTo(p, '本地', folders[i])
      await uploadBatch(p, jobs[i])
      await eventually(
        async () => (await ipc(p, 'transfer_load')).active >= (i ? 4 : 3),
        'window active lanes',
      )
      await click(p, '双栏文件管理')
      await p.evaluate(() => {
        const host = [...document.querySelectorAll('.terminal-host')].find(
          (element) => element.clientHeight,
        )
        const state = { count: 0, errors: 0, done: false }
        window.testStreams ??= []
        window.testStreams.push(state)
        host.dataset.measure = 'sequence'
        let tail = ''
        host.addEventListener('replay-chunk', (event) => {
          tail += new TextDecoder().decode(event.detail)
          const lines = tail.split('\r\n')
          tail = lines.pop()
          for (const line of lines) {
            if (line === 'END_REPLAY') state.done = true
            else {
              if (line !== String(state.count).padStart(8, '0') + ' ' + 'a'.repeat(69))
                state.errors++
              state.count++
            }
          }
        })
      })
      await p.locator('.terminal-host:visible .xterm-screen').click()
      await p.keyboard.insertText('R2LOG')
      await p.waitForFunction(() => window.testStreams.at(-1).count > 0)
    }
    await env.cmd('native')
    await login(p, env, 'password', false, false, false, 'Interactive SSH')
    await p.locator('.native-status').waitFor()
    assert.equal(
      await p.locator('.files .task-list').count(),
      0,
      'inactive transfer lists unmounted',
    )
    assert.ok(
      (await ipc(p, 'transfer_load')).active > 0,
      'hidden lists keep native transfers active',
    )
    const before = await ipc(p, 'resources')
    await click(p, '稳定性诊断')
    await p
      .locator('[data-transfer="active"]')
      .getByText(/4 \/ 4/)
      .waitFor()
    await p.locator('[data-transfer="waiting"]').waitFor()
    await p
      .locator('[data-transfer="rate"] b')
      .filter({ hasText: /(?:KiB|MiB)\/s · 0 B\/s/ })
      .waitFor()
    for (const name of names) {
      const cell = p.locator('.health tbody tr').filter({ hasText: name }).locator('td').last()
      assert.match(await cell.innerText(), /\d+ \/ \d+ \/ 3/)
    }
    await click(p, '关闭诊断')
    await p.locator('.xterm-screen:visible').click()
    const began = Date.now()
    await p.keyboard.type('chmod -')
    await p.locator('.live-hints [role=option]').filter({ hasText: 'chmod -R' }).waitFor()
    const hintMs = Date.now() - began
    await p.keyboard.press('Tab')
    await output(p, 'chmod -R')
    await interruptLine(p)
    assert.ok((await ipc(p, 'transfer_load')).active > 0, 'completion while transfers are active')
    await p.locator('.tab-label').first().click()
    await p.evaluate(() => {
      const host = [...document.querySelectorAll('.terminal-host')].find(
        (element) => element.clientHeight,
      )
      const rows = host.querySelector('.xterm-rows')
      window.inputSamples = []
      let began
      host.addEventListener(
        'keydown',
        (event) => {
          if (event.key === 'x') began = performance.now()
        },
        true,
      )
      const observer = new MutationObserver(() => {
        if (began !== undefined && rows.textContent.trimEnd().endsWith('x')) {
          window.inputSamples.push(performance.now() - began)
          began = undefined
        }
      })
      observer.observe(rows, { subtree: true, childList: true, characterData: true })
    })
    await p.locator('.terminal-host:visible .xterm-screen').click()
    for (let i = 0; i < 30; i++) {
      await p.keyboard.press('x')
      await p.waitForFunction((n) => window.inputSamples.length >= n, i + 1)
    }
    const times = await p.evaluate(() => window.inputSamples.slice().sort((a, b) => a - b))
    const p95 = times[Math.ceil(times.length * 0.95) - 1]
    assert.ok(p95 < 250, `local echo p95 ${p95}ms`)
    await eventually(
      async () => await p.evaluate(() => window.testStreams.every((stream) => stream.done)),
      'two complete terminal log streams',
      45000,
    )
    const streams = await p.evaluate(() => window.testStreams)
    assert.deepEqual(streams, [
      { count: 40000, errors: 0, done: true },
      { count: 40000, errors: 0, done: true },
    ])
    await click(p, '传输中心')
    await eventually(
      async () => (await p.locator('article[data-state=done]').count()) === 8,
      'eight transfers completed',
      90000,
    )
    await click(p, '关闭传输中心')
    await eventually(
      async () =>
        (await ipc(p, 'transfer_load')).active === 0 &&
        (await ipc(p, 'transfer_load')).waiting === 0,
      'all native slots returned',
      90000,
    )
    for (let i = 0; i < folders.length; i++)
      for (const name of jobs[i])
        assert.ok(readFileSync(join(folders[i], name)).equals(readFileSync(join(remote, name))))
    const final = await eventually(
      async () => {
        const state = await ipc(p, 'transfer_load')
        return state.idleChannels === 0 ? state : undefined
      },
      'idle SFTP pool drained',
      10000,
    )
    assert.equal(final.peak, 4)
    assert.ok(final.uploaded >= 8 * 3 * 1024 * 1024)
    const after = await ipc(p, 'resources')
    assert.equal(after.tasks, before.tasks)
    assert.equal(after.registered, before.registered)
    const password = 'fixture-health-lock-239'
    await ipc(p, 'security_configure', { enabled: true, password, idleMinutes: 15 })
    await click(p, '稳定性诊断')
    await p.locator('[data-transfer="peak"]').getByText('4 / 0', { exact: true }).waitFor()
    await ipc(p, 'security_lock')
    const lock = p.getByRole('dialog', { name: 'TideTerm 已锁定' })
    await lock.waitFor()
    await p.locator('.health').waitFor({ state: 'detached' })
    await lock.getByLabel('主密码').fill(password)
    await lock.getByRole('button', { name: '解锁', exact: true }).click()
    await lock.waitFor({ state: 'detached' })
    console.log(
      `T239–T241 two transfer sessions and an interactive SSH session, four slots, 24 MiB uploaded, 80000 exact log lines, live suggestions in ${hintMs}ms and local input p95 ${p95.toFixed(1)}ms; queues/pool drained, per-session throughput visible, registered unchanged, diagnostic dismissed on lock`,
    )
  }),
)
