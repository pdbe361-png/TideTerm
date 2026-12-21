import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { eventually } from './ops.mjs'

await fixture(async (env) => {
  await env.cmd('native')
  await desktop(async function filteredLogs(p, root) {
    await login(p, env, 'password', true, false, false, 'Log filters')
    const pane = p.locator('.pane:visible')
    await pane.locator('.xterm-screen').click()
    await p.keyboard.insertText('jsonlog')
    await p.keyboard.press('Enter')
    await output(p, 'ERROR ordinary fixture')
    await p.locator('.tools').getByRole('button', { name: '终端输出视图', exact: true }).click()
    const viewer = pane.locator('.output-view')
    const keyword = viewer.getByLabel('筛选日志内容')
    const level = viewer.getByLabel('筛选日志级别')
    await viewer.getByText('WARN', { exact: true }).waitFor()
    await level.selectOption('warn')
    await keyword.fill('中文测试')
    await viewer.getByText('WARN', { exact: true }).waitFor()
    const row = viewer.locator('.output-row:not([data-context])').filter({ hasText: '中文测试' })
    assert.equal(await viewer.locator('.output-row:not([data-context])').count(), 1)
    assert.equal(await viewer.getByText('INFO', { exact: true }).count(), 0)
    const number = await row.getAttribute('data-line')
    assert.ok(number)
    await viewer.getByRole('button', { name: '全部折叠' }).click()
    await viewer.getByLabel('日志行号').fill(number)
    await viewer.getByLabel('日志行号').press('Enter')
    await viewer.locator('.located-output').filter({ hasText: '中文测试' }).waitFor()
    await viewer.getByRole('button', { name: '跟随最新' }).waitFor()
    await viewer.getByRole('button', { name: '保存原文' }).click()
    const raw = join(root, 'fixture-terminal-raw.txt')
    await eventually(async () => existsSync(raw), 'filtered raw export')
    const original = readFileSync(raw, 'utf8')
    assert.match(original, /^\{"level":"warn","message":"中文测试 /)
    assert.ok(original.includes('900719925474099312345'))
    assert.ok(!original.includes('\n') && !original.includes('jsonlog'))
    await viewer.getByRole('button', { name: 'JSON 缩进' }).click()
    await viewer.getByRole('button', { name: '保存当前格式' }).click()
    const formatted = join(root, 'fixture-terminal-formatted.txt')
    await eventually(async () => existsSync(formatted), 'formatted export')
    assert.equal(
      readFileSync(formatted, 'utf8')
        .replace(/\n\s*(?=")/g, '')
        .includes('900719925474099312345'),
      true,
    )
    assert.match(readFileSync(formatted, 'utf8'), /\n  "level": "warn"/)
    await viewer.getByRole('button', { name: '保存原文' }).click()
    await p.getByText('文件已存在，请选择不同的文件名', { exact: true }).waitFor()
    assert.equal(readFileSync(raw, 'utf8'), original)
    await viewer.getByRole('button', { name: '清除筛选' }).click()
    await level.selectOption('error')
    await keyword.fill('error')
    await viewer.getByText('ERROR ordinary fixture', { exact: true }).waitFor()
    assert.equal(await viewer.getByText(/Generating types/).count(), 0)
    assert.equal(await viewer.locator('.output-row:not([data-context])').count(), 1)
    await keyword.fill('absent-literal')
    await viewer.getByText('没有符合筛选条件的日志。', { exact: true }).waitFor()
    assert.ok(await viewer.getByRole('button', { name: '保存原文' }).isDisabled())
    await viewer.getByRole('button', { name: '返回终端' }).click()
    await output(p, 'ERROR ordinary fixture')
    console.log(
      'T251 level and literal filters, folded-line jump, exact UTF-8 exports and no-overwrite OK',
    )
  })
})
