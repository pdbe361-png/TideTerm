import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function hintSettings(p) {
    await env.cmd('native')
    await login(p, env, 'password', true)
    const term = p.locator('.xterm-screen:visible')
    const open = async () => {
      await click(p, '终端设置')
      await click(p, '自动补全')
    }
    const save = async () => {
      await click(p, '保存设置')
      await term.click({ position: { x: 5, y: 5 } })
    }
    await open()
    await p.getByLabel('最少字符').selectOption('2')
    await p.getByLabel('最多候选').selectOption('3')
    await p.getByLabel('提示延迟').selectOption('150')
    await p.getByLabel('右方向键').selectOption('word')
    await p.screenshot({ path: 'test-results/completion-settings.png' })
    await save()
    await p.keyboard.type('d')
    await output(p, '# d')
    await p.waitForTimeout(240)
    const list = p.locator('.live-hints button')
    assert.equal(await list.count(), 0)
    const start = Date.now()
    await p.keyboard.type('o')
    await list.nth(2).waitFor()
    assert.ok(Date.now() - start >= 125)
    assert.equal(await list.count(), 3)
    await p.keyboard.press('ArrowRight')
    await output(p, '# docker')
    await p.waitForFunction(() =>
      document.querySelector('.ghost-hint')?.textContent.startsWith('ps'),
    )
    await open()
    await p.getByLabel('内置命令和参数').uncheck()
    await save()
    await p.waitForTimeout(210)
    assert.equal(await list.count(), 0)
    await open()
    await p.getByLabel('启用终端自动补全').uncheck()
    await save()
    const saved = JSON.parse(await ipc(p, 'terminal_preferences'))
    assert.equal(saved.autoComplete, false)
    assert.equal(saved.hintRight, 'word')
    await p.reload()
    await output(p, '中文回显')
    await open()
    assert.equal(await p.getByLabel('启用终端自动补全').isChecked(), false)
    await click(p, '恢复默认')
    assert.equal(await p.getByLabel('最少字符').inputValue(), '1')
    assert.equal(await p.getByLabel('内置命令和参数').isChecked(), true)
    await click(p, '保存设置')
    console.log(
      'T82 character threshold, delay, limit, word, source switches, persisted settings, defaults OK',
    )
  }),
)
