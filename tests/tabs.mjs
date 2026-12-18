import { randomUUID } from 'node:crypto'
import { ipc } from './ops.mjs'
import { output, tasks } from './desktop.mjs'

// Open an isolated offline layout. Each repeated label deliberately shares a visible name.
export async function offlineTabs(p, count = 20, copies = 1) {
  await output(p, '中文回显')
  const profiles = []
  for (let i = 1; i <= count; i++) {
    const profile = {
      id: randomUUID(),
      name: '订单服务' + (((i - 1) % 5) + 1),
      group: '区域 ' + Math.ceil(i / 5),
      user: 'viewer',
      host: 'node-' + i + '.invalid',
      port: 2200 + i,
      auth: 'password',
      keyPath: '',
      favorite: false,
      remember: false,
      blocked: false,
      jumpId: '',
    }
    await ipc(p, 'save_profile', { profile })
    profiles.push(profile)
  }
  const id = randomUUID()
  const tabs = [
    'echo',
    ...Array(copies)
      .fill(profiles.map((r) => 'ssh:' + r.id))
      .flat(),
  ]
  await ipc(p, 'ops_put', {
    item: {
      id,
      name: '测试布局',
      rev: 0,
      detail: {
        kind: 'layout',
        tabs,
        active: 0,
        split: [],
        axis: 'vertical',
        ratio: 50,
      },
    },
  })
  await ipc(p, 'startup_workspace', { select: id })
  await p.reload()
  await p.waitForFunction((n) => document.querySelectorAll('.dormant').length === n, tabs.length)
  await tasks(p, 0)
  return profiles
}
export const activeNumber = (page) =>
  page.locator('.tab.active .tab-number').innerText().then(Number)
