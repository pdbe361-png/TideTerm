import { desktop, output, tasks } from './desktop.mjs'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { injectPaste } from './paste.mjs'

await desktop(async function repeatedCancel(page, root, app) {
  await output(page, '中文回显')
  const toggle = page.getByLabel('切换渲染模式')
  const stats = async () => {
    await tasks(page, 1)
    const r = JSON.parse(
      execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-File', 'tests/resources.ps1', String(app.pid)],
        { windowsHide: true, encoding: 'utf8' },
      ),
    )
    console.log(JSON.stringify(r))
    return r
  }
  const cycle = async () => {
    await toggle.click()
    await page.waitForFunction(
      () =>
        document.querySelector('footer button').innerText === 'WebGL' ||
        !!document.querySelector('.toast'),
    )
    const mode = await toggle.innerText()
    if (mode === 'WebGL') await toggle.click()
    await output(page, '中文回显')
    return mode
  }
  console.log('warm-up', await cycle())
  const rounds = [await stats()]
  for (let i = 1; i <= 3; i++) {
    const mode = await cycle()
    for (let j = 0; j < (i === 1 ? 334 : 333); j++) {
      await injectPaste(page)
      await page.getByRole('button', { name: '取消', exact: true }).click()
    }
    assert.equal(await page.locator('.veil').count(), 0)
    assert.ok(!(await page.locator('.xterm-rows').innerText()).includes('pwd'))
    await page.locator('.xterm-screen').click()
    await page.keyboard.insertText('round-' + i)
    await output(page, 'round-' + i)
    console.log('T118 round', i, i === 1 ? 334 : 333, 'cancels, renderer', mode, 'to DOM. Idle 60s')
    await delay(60000)
    rounds.push(await stats())
  }
  for (const key of ['handles', 'gdi', 'user']) {
    const [, a, b, c] = rounds.map((r) => r[key])
    assert.ok(!(a < b && b < c), key + ' increased for three rounds')
  }
  console.log('T118 1000 cancelled previews OK')
})
