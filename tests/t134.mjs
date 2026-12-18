import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click, seed } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function keyTiming091(p) {
    await seed(p, 86, env.port)
    await output(p, '中文回显')
    const term = p.locator('.xterm-screen:visible')
    const hook = async () => {
      await term.click()
      await p.evaluate(() => {
        const h = [...document.querySelectorAll('.terminal-host')].find((el) => el.clientHeight)
        const dom = h.querySelector('.xterm-rows')
        let start = 0,
          value,
          finish,
          wantHints,
          timer
        function check() {
          if (
            !start ||
            value.painted == null ||
            value.parsed == null ||
            value.rx == null ||
            (wantHints && value.list == null)
          )
            return
          start = 0
          clearTimeout(timer)
          finish(value)
        }
        h.dataset.measure = 'sequence'
        h.addEventListener(
          'keydown',
          (ev) => {
            if (ev.key === 's' && finish) {
              start = performance.now()
              value = {}
            }
          },
          true,
        )
        h.addEventListener('replay-chunk', () => {
          if (start) value.rx ??= performance.now() - start
        })
        h.addEventListener('parsed', () => {
          if (start) {
            value.parsed ??= performance.now() - start
            check()
          }
        })
        const obs = new MutationObserver(() => {
          if (!start) return
          const t = performance.now() - start
          if (value.rx != null && dom.textContent.trimEnd().endsWith('s')) value.painted ??= t
          if (document.querySelector('.live-hints code')) value.list ??= t
          check()
        })
        obs.observe(h.parentElement, { characterData: true, childList: true, subtree: true })
        window.arm = (hints) => {
          wantHints = hints
          window.sample = new Promise((resolve) => {
            finish = resolve
            timer = setTimeout(() => {
              start = 0
              resolve({ error: value })
            }, 1500)
          })
        }
      })
    }
    async function run(name, count, expectHints, ssh = true) {
      const samples = []
      for (let i = 0; i < count + 2; i++) {
        await p.waitForTimeout(((i * 7) % 18) + 3)
        await p.evaluate((w) => window.arm(w), expectHints)
        await p.keyboard.press('s')
        const sample = await p.evaluate(() => window.sample)
        if (sample.error || sample.rx == null)
          throw Error('Measurement missing ' + JSON.stringify(sample))
        if (i >= 2) samples.push(sample)
        if (ssh) {
          await p.keyboard.press('Control+c')
          await p.waitForFunction(() =>
            [...document.querySelectorAll('.terminal-host')].some(
              (h) =>
                h.clientHeight &&
                h.querySelector('.xterm-rows')?.textContent.trimEnd().endsWith('#'),
            ),
          )
        } else {
          await p.keyboard.press('Backspace')
          await p.waitForTimeout(28)
        }
      }
      const result = { N: samples.length }
      for (const key of ['rx', 'parsed', 'painted', 'list']) {
        const xs = samples
          .map((r) => r[key])
          .filter(Number.isFinite)
          .sort((a, b) => a - b)
        if (xs.length)
          result[key] = [0.5, 0.95].map(
            (z) => Math.round(xs[Math.ceil(xs.length * z) - 1] * 10) / 10,
          )
      }
      assert.equal(samples.filter((s) => s.painted >= s.rx && s.parsed >= s.rx).length, count)
      if (expectHints) assert.equal(samples.filter((s) => s.list != null).length, count)
      if (name.includes('delay180')) {
        assert.ok(result.rx[0] >= 170)
        assert.ok(result.list[0] - result.rx[0] < 65, 'hint debounce should overlap SSH latency')
      }
      console.log('T134', name, JSON.stringify(result))
    }
    await hook()
    await run('local', 22, false, false)
    await env.cmd('native')
    await login(p, env, 'password', true)
    await p.locator('.native-status').waitFor()
    await hook()
    async function config(enabled, delay) {
      await click(p, '终端设置')
      await click(p, '自动补全')
      const toggle = p.getByLabel('启用终端自动补全')
      await toggle.check()
      await p.getByLabel('提示延迟').selectOption(String(delay))
      await p.getByLabel('历史推荐范围').selectOption('all')
      await p.getByLabel('显示候选列表').check()
      await toggle.setChecked(enabled)
      await click(p, '保存设置')
      await term.click()
      await p.waitForTimeout(250)
    }
    await config(true, 80)
    await run('loopback-list80', 40, true)
    await config(false, 0)
    await run('loopback-off', 24, false)
    await config(true, 0)
    await run('loopback-list0', 24, true)
    await config(true, 80)
    await env.cmd('lag')
    await run('server-delay180-list80', 8, true)
  }),
)
