import { click } from './ops.mjs'
export async function enableRemote(page, ...names) {
  await click(page, '远程补全')
  const dialog = page.getByRole('dialog', { name: '远程补全设置' })
  for (const name of names) await dialog.getByRole('checkbox', { name, exact: true }).check()
  await click(page, '仅本次连接启用')
  await dialog.waitFor({ state: 'detached' })
  await page.waitForFunction(() =>
    document.activeElement?.classList.contains('xterm-helper-textarea'),
  )
}
export async function interruptLine(p) {
  await p.keyboard.press('Control+c')
  await p.waitForFunction(() => {
    const rows = Array.from(document.querySelectorAll('.terminal-host'))
      .find((e) => e.clientHeight)
      ?.querySelector('.xterm-rows')
    return rows?.textContent.trimEnd().endsWith('#') && !!document.querySelector('.native-status')
  })
}
export const choice = (p, name) => p.locator('.live-hints code').filter({ hasText: name }).first()
