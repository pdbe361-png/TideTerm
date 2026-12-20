import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { output } from './desktop.mjs'
export const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
export const ipc = (page, cmd, args = {}) =>
  page.evaluate(([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args), [cmd, args])
export async function eventually(check, label, timeout = 15000) {
  const deadline = Date.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await delay(100)
  } while (Date.now() < deadline)
  throw new Error(`Timed out waiting for ${label}`)
}
export async function center(page, view = '项目管理') {
  await click(page, '运维中心')
  await page.locator('.ops-center').waitFor()
  if (view !== '项目管理') await click(page, view)
}
export const back = (p) => click(p, '关闭运维中心')
export async function seed(page, count = 3, port = 2222) {
  await output(page, '中文回显')
  const rows = Array.from({ length: count }, (_, i) => ({
    id: randomUUID(),
    name: '节点 ' + (i + 1),
    group: '测试分组',
    user: 'tester',
    host: '127.0.0.1',
    port,
    auth: 'password',
    keyPath: '',
    remember: false,
    favorite: false,
    blocked: false,
    jumpId: '',
  }))
  for (const profile of rows) await ipc(page, 'save_profile', { profile })
  await page.reload()
  await page.locator('.profile').first().waitFor()
  return rows
}
