import assert from 'node:assert/strict'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, ipc } from './ops.mjs'

await fixture(async (env) => {
  await env.cmd('native')
  await desktop(async function commandColoring(p) {
    await login(p, env, 'password', true, false, false, 'Command syntax fixture')
    await p.locator('.native-status').waitFor()
    const pane = p.locator('.pane:visible')
    const terminal = pane.locator('.xterm-screen')
    const command = 'cd /root && echo "sample" --check $HOME | sha256sum -c'
    await terminal.click()
    const started = Date.now()
    await p.keyboard.insertText(command)
    await output(p, 'sha256sum -c')
    for (const tone of ['command', 'path', 'operator', 'quoted', 'option', 'variable'])
      await pane.locator(`[data-command-token=${tone}]`).first().waitFor({ state: 'attached' })
    assert.ok(Date.now() - started < 1200, 'command decorations were delayed')
    await p.waitForTimeout(100)
    const actual = await pane.locator('.xterm-rows').evaluate((rows) => {
      const row = [...rows.children].find((line) => line.textContent.includes('sha256sum -c'))
      return {
        text: row.textContent,
        colors: [
          ...new Set([...row.querySelectorAll('span')].map((span) => getComputedStyle(span).color)),
        ],
      }
    })
    assert.ok(actual.text.includes(command))
    assert.ok(actual.colors.includes('rgb(117, 187, 255)'))
    assert.ok(actual.colors.includes('rgb(238, 196, 132)'))
    await p.screenshot({ path: 'test-results/phase113-command-highlight.png' })
    await p.keyboard.press('Control+c')
    await p.locator('.native-status').waitFor()

    await p.keyboard.insertText('multiline-highlight')
    await p.keyboard.press('Enter')
    await output(p, 'ORDINARY_CONTINUATION_OUTPUT')
    await p.waitForFunction(() => {
      const row = [...document.querySelectorAll('.pane .xterm-rows > div')].find((line) =>
        line.textContent.includes('continued sample'),
      )
      return (
        row &&
        [...row.querySelectorAll('span')].some(
          (span) => getComputedStyle(span).color === 'rgb(238, 196, 132)',
        )
      )
    })
    await click(p, '终端设置')
    await click(p, '终端增强')
    await p.getByLabel('命令语法高亮').uncheck()
    await click(p, '保存设置')
    await pane.locator('[data-command-token]').first().waitFor({ state: 'detached' })
    assert.equal(JSON.parse(await ipc(p, 'terminal_preferences')).commandHighlight, false)
    await output(p, 'ORDINARY_CONTINUATION_OUTPUT')
    console.log(
      'T212 ordinary SSH live command highlighting, actual syntax colors, multiline continuation and independent setting OK',
    )
  })
})
