import assert from 'node:assert/strict'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, center, back } from './ops.mjs'

await fixture(async (env) => {
  await env.cmd('native')
  await desktop(async function structuredOutput(p) {
    await login(p, env, 'password', true, false, false, 'JSON fixture')
    const visible = p.locator('.pane:visible')
    const terminal = visible.locator('.xterm-screen')
    const gutter = visible.locator('.terminal-gutter')
    const toolbar = p.locator('.tools')
    const viewer = visible.locator('.output-view')
    await terminal.click()
    await p.keyboard.insertText('jsonlog')
    await p.keyboard.press('Enter')
    await output(p, 'ERROR ordinary fixture')
    for (const tone of ['key', 'string', 'info', 'warn', 'number', 'literal'])
      await visible.locator(`[data-json-token=${tone}]`).first().waitFor({ state: 'attached' })
    await gutter.locator('[data-continuation=true]').first().waitFor()
    const geometry = await visible.evaluate((el) => {
      const screen = el.querySelector('.xterm-screen').getBoundingClientRect()
      const rows = [...el.querySelectorAll('.terminal-gutter-row')]
      const index = rows.findIndex((row) => row.dataset.continuation === 'true')
      const wrapped = rows[index],
        original = rows[index - 1]
      const gutterRect = el.querySelector('.terminal-gutter').getBoundingClientRect()
      return {
        sameNumber: wrapped?.dataset.outputLine === original?.dataset.outputLine,
        sameTime:
          wrapped?.querySelector('.gutter-time')?.textContent ===
          original?.querySelector('.gutter-time')?.textContent,
        time: original?.querySelector('.gutter-time')?.textContent,
        firstY: rows[0].getBoundingClientRect().top,
        screenY: screen.top,
        lastY: rows.at(-1).getBoundingClientRect().bottom,
        screenBottom: screen.bottom,
        gutterWidth: gutterRect.width,
        contentGap: screen.left - gutterRect.right,
      }
    })
    assert.ok(geometry.sameNumber && geometry.sameTime)
    assert.match(geometry.time, /^\[\d\d:\d\d:\d\d\]$/)
    assert.ok(Math.abs(geometry.firstY - geometry.screenY) < 3, JSON.stringify(geometry))
    assert.ok(Math.abs(geometry.lastY - geometry.screenBottom) < 3, JSON.stringify(geometry))
    assert.ok(
      geometry.gutterWidth <= 103 && geometry.contentGap >= 0 && geometry.contentGap < 8,
      JSON.stringify(geometry),
    )
    await toolbar.getByRole('button', { name: '日志高亮', exact: true }).click()
    await visible.locator('[data-match=error]').first().waitFor({ state: 'attached' })
    assert.equal(await visible.locator('[data-match=error]').count(), 1)
    await toolbar.getByRole('button', { name: '日志高亮', exact: true }).click()
    await p.waitForTimeout(200)
    await p.waitForFunction(() => {
      const row = [...document.querySelectorAll('.pane .xterm-rows > div')].find((line) =>
        line.textContent.includes('Generating types'),
      )
      if (!row) return false
      const colors = new Set(
        [...row.querySelectorAll('span')].map((span) => getComputedStyle(span).color),
      )
      return colors.has('rgb(117, 187, 255)') && colors.has('rgb(103, 226, 186)')
    })
    await visible.locator('[data-json-token=key]').first().waitFor({ state: 'attached' })
    await p.screenshot({ path: 'test-results/phase112-json-terminal.png' })
    const identity = () =>
      visible.evaluate((el) => {
        const rows = [...el.querySelectorAll('.xterm-rows > div')]
        const index = rows.findIndex((row) => row.textContent.includes('BUILD_READY'))
        const label = el.querySelectorAll('.terminal-gutter-row')[index]
        return {
          number: label?.dataset.outputLine,
          time: label?.querySelector('.gutter-time')?.textContent,
        }
      })
    const beforeResize = await identity()
    assert.ok(beforeResize.number)
    await toolbar.getByRole('button', { name: '放大字号' }).click()
    await p.waitForTimeout(250)
    assert.deepEqual(await identity(), beforeResize)
    await toolbar.getByRole('button', { name: '缩小字号' }).click()
    await p.waitForTimeout(250)
    assert.deepEqual(await identity(), beforeResize)
    console.log(
      'T204 valid and prefixed JSON colors, explicit severity, ordinary keyword highlighting and raw terminal text OK',
    )
    console.log(
      'T205 timestamps and logical line numbers align with xterm; wide wrapped rows retain their original line identity',
    )

    await gutter.getByRole('button', { name: '折叠命令输出' }).first().click()
    await viewer.waitFor()
    await viewer.getByText(/行已折叠/).waitFor()
    assert.equal(await viewer.getByText('Generating types (no error)', { exact: true }).count(), 0)
    await viewer.getByRole('button', { name: '展开此段输出' }).click()
    await viewer.getByText('Generating types (no error)', { exact: true }).waitFor()
    assert.equal(await viewer.getByText('INFO', { exact: true }).count(), 1)
    await viewer.getByText('WARN', { exact: true }).waitFor()
    assert.ok((await viewer.innerText()).includes('900719925474099312345'))
    await p.screenshot({ path: 'test-results/phase112-compact-logs.png' })
    await viewer.getByRole('button', { name: 'JSON 缩进', exact: true }).click()
    const formatted = await viewer.locator('.output-text').allTextContents()
    assert.ok(
      formatted.some(
        (text) =>
          text.includes('\n  "level": "info",') && text.includes('Generating types (no error)'),
      ),
    )
    await viewer.getByRole('button', { name: '全部折叠' }).click()
    await viewer.getByText(/行已折叠/).waitFor()
    await p.screenshot({ path: 'test-results/phase112-folded-output.png' })
    await viewer.getByRole('button', { name: '全部展开' }).click()
    await viewer.getByRole('button', { name: '原始文本' }).click()
    assert.ok(
      (await viewer.locator('.output-text').allTextContents()).some((text) =>
        text.includes('{"level":"info","message":"Generating types (no error)"'),
      ),
    )
    await viewer.getByRole('button', { name: '返回终端' }).click()
    await viewer.waitFor({ state: 'hidden' })
    await output(p, 'ERROR ordinary fixture')

    await terminal.click()
    await p.keyboard.insertText('jsonlive')
    await p.keyboard.press('Enter')
    await output(p, 'LIVE FIRST')
    await toolbar.getByRole('button', { name: '终端输出视图', exact: true }).click()
    await viewer.getByText('LIVE FIRST', { exact: true }).waitFor()
    await viewer.getByText('LIVE SECOND', { exact: true }).waitFor({ timeout: 10000 })
    await viewer.getByRole('button', { name: '暂停跟随' }).click()
    await viewer.getByRole('button', { name: '跟随最新' }).click()
    await toolbar.getByRole('button', { name: '遮罩终端内容' }).click()
    await viewer.waitFor({ state: 'hidden' })
    await toolbar.getByRole('button', { name: '显示终端内容' }).click()
    await output(p, 'LIVE SECOND')
    await terminal.click()
    await p.keyboard.insertText('json-alt')
    await p.keyboard.press('Enter')
    await output(p, 'FULLSCREEN JSON FIXTURE')
    await gutter.waitFor({ state: 'hidden' })
    await output(p, 'LIVE SECOND')
    await gutter.waitFor()
    console.log(
      'T206 per-command folding, expansion, compact/pretty/raw views, live following and masked-output protection OK',
    )

    await center(p, '日志分析')
    await click(p, '读取终端')
    await click(p, '错误日志')
    assert.equal(
      await p.locator('.log-row').filter({ hasText: 'Generating types (no error)' }).count(),
      0,
    )
    await p.locator('.log-row').filter({ hasText: 'LIVE SECOND' }).waitFor()
    await back(p)
    await click(p, '终端设置')
    await click(p, '终端增强')
    await p.getByLabel('显示输出时间').uncheck()
    await p.getByLabel('自动高亮 JSON 输出').uncheck()
    await click(p, '保存设置')
    await p.locator('.preferences').waitFor({ state: 'hidden' })
    await gutter.locator('.gutter-number').first().waitFor()
    assert.equal(await gutter.locator('.gutter-time').count(), 0)
    assert.equal(await visible.locator('[data-json-token]').count(), 0)
    await click(p, '终端设置')
    await click(p, '终端增强')
    await p.getByLabel('显示逻辑行号').uncheck()
    await click(p, '保存设置')
    await gutter.waitFor({ state: 'hidden' })
    console.log(
      'T205 independent time and number settings, JSON highlighting preference and structured log analysis OK',
    )
  })
})
