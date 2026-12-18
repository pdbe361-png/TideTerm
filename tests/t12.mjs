import { desktop, output, tasks } from './desktop.mjs'
import assert from 'node:assert/strict'
await desktop(async function broadcast(p) {
  await output(p, '中文回显')
  await p.getByLabel('垂直分屏').click()
  await tasks(p, 2)
  await p.getByLabel('命令栏', { exact: true }).click()
  const input = p.getByLabel('命令输入')
  const buttons = (name) => p.getByRole('button', { name, exact: true })
  const count = (t) =>
    p
      .locator('.pane .xterm-rows')
      .evaluateAll((els, t) => els.map((e) => e.textContent.split(t).length - 1), t)
  await input.fill('solo')
  await buttons('发送').click()
  await output(p, 'solo')
  assert.deepEqual(await count('solo'), [0, 1])
  await buttons('同步输入').click()
  await p.locator('.cmd-targets input:enabled').check()
  await input.fill('both')
  await buttons('预览同步').click()
  await p.getByText('确认发送到 2 个终端').waitFor()
  assert.equal(await p.evaluate(() => document.activeElement?.textContent?.trim()), '取消')
  await p.keyboard.press('Escape')
  await p.getByText('确认发送到 2 个终端').waitFor({ state: 'hidden' })
  await buttons('预览同步').click()
  await buttons('取消').click()
  assert.deepEqual(await count('both'), [0, 0])
  await buttons('预览同步').click()
  await buttons('确认发送').click()
  await p.waitForFunction(() =>
    Array.from(document.querySelectorAll('.pane .xterm-rows')).every((r) =>
      r.textContent.includes('both'),
    ),
  )
  assert.deepEqual(await count('both'), [1, 1])
  await buttons('发送').waitFor()
  console.log('T12 scoped input, cancel, single delivery, reset OK')
})
