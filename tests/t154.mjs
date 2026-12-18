import { fixture, login } from './fixture.mjs'
import { desktop, output, tasks } from './desktop.mjs'
import { click } from './ops.mjs'
import assert from 'node:assert/strict'

process.env.TIDE_TEST_PROBE = '1'
await fixture((env) =>
  desktop(async function safeTabPreview(p) {
    await env.cmd('native')
    await login(p, env, 'password', true, false, true, '验收会话')
    await p.locator('.native-status').waitFor()
    await p.keyboard.type('private-preview-marker')
    await output(p, 'private-preview-marker')
    await p.keyboard.press('Control+c')
    await click(p, '检测连接')
    const ssh = p.locator('.tab').filter({ has: p.getByText('验收会话', { exact: true }) })
    await ssh.locator('.tab-latency').filter({ hasText: /ms/ }).waitFor()
    const label = ssh.locator('.tab-label')
    await label.hover()
    const tip = p.getByRole('tooltip')
    await tip.waitFor()
    assert.match(await tip.innerText(), /SSH 心跳/)
    assert.match(await tip.innerText(), /验收会话/)
    assert.doesNotMatch(
      await tip.innerText(),
      /private-preview-marker|127\.0\.0\.1|tester@|Password/,
    )
    await p.screenshot({ path: 'test-results/094-tab-preview.png' })
    await p.mouse.move(4, 4)
    await tip.waitFor({ state: 'hidden' })
    await label.focus()
    await tip.waitFor()
    await p.keyboard.press('Escape')
    await tip.waitFor({ state: 'hidden' })
    await click(p, '终端设置')
    await click(p, '标签与工具栏')
    await p.getByLabel('关闭非当前标签时也要求确认').check()
    await click(p, '保存设置')
    for (let i = 0; i < 8; i++) await click(p, '新建回显标签')
    await tasks(p, 10)
    const active = p.locator('.tab.active')
    const rect = await active.evaluate((el) => {
      const box = el.getBoundingClientRect(),
        strip = el.closest('.strip').getBoundingClientRect()
      const label = el.querySelector('.tab-label').getBoundingClientRect(),
        close = el.querySelector('.tab-close').getBoundingClientRect()
      return {
        inside: box.left >= strip.left - 2 && box.right <= strip.right + 2,
        separate: label.right <= close.left + 1,
      }
    })
    assert.ok(rect.inside && rect.separate)
    const inactive = p.locator('.tab').first()
    await inactive.locator('.tab-close').click()
    const guard = p.locator('.close-guard')
    await guard.waitFor()
    await p.keyboard.press('Escape')
    await guard.waitFor({ state: 'hidden' })
    await tasks(p, 10)
    await inactive.locator('.tab-close').click()
    await click(p, '确认关闭标签')
    await tasks(p, 9)
    await label.click()
    await click(p, '保护当前标签')
    assert.ok(await ssh.locator('.tab-close').isDisabled())
    await click(p, '解除标签保护')
    await env.cmd('drop')
    await p.waitForFunction(() => !document.querySelector('.tab.active .dot.online'))
    assert.equal(await ssh.locator('.tab-latency').count(), 0)
    console.log(
      'T154 safe hover/focus preview, measured heartbeat, 10-tab scrolling, separate close target, inactive confirmation and offline latency clearing OK',
    )
  }),
)
