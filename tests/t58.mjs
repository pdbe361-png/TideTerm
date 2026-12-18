import { desktop, output } from './desktop.mjs'
import { click, seed, center, back, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
let directory
const scopeFor = (p) => JSON.stringify([p.id, p.host, p.port, p.user, p.jumpId])
const read = (p, scope, op = 'read', extra = {}) =>
  ipc(p, 'journal', { scope, request: { op, ...extra } })
await desktop(
  async function historyScopes(p, root) {
    directory = root
    const profiles = await seed(p)
    await center(p)
    await click(p, '新建项目')
    await p.getByLabel('项目名称').fill('验收项目')
    await p.getByLabel('选择 节点 2').check()
    await click(p, '保存项目')
    await p.getByText(/1 台 ·/).waitFor()
    await back(p)
    for (const row of profiles) {
      const key = scopeFor(row)
      await read(p, key, 'enable')
      await read(p, key, 'hit', { command: 'echo ' + row.name })
      await read(p, key, 'archive', { command: 'echo ' + row.name, body: 'log for ' + row.name })
    }
    await click(p, '命令历史管理')
    await p.getByLabel('历史分组').selectOption('测试分组')
    await p.locator('.journal code').first().waitFor()
    assert.equal(
      await p.locator('[aria-label=历史服务器] option:not([value=__matched_history__])').count(),
      3,
    )
    await p.getByLabel('历史项目').selectOption({ label: '验收项目' })
    await p.locator('.journal code').filter({ hasText: 'echo 节点 2' }).waitFor()
    assert.equal(await p.locator('[aria-label=历史服务器] option').count(), 1)
    assert.equal(await p.getByText('填入', { exact: true }).isEnabled(), false)
    await click(p, '清空当前目标历史')
    await click(p, '确认清空')
    await p.locator('.journal .row').waitFor({ state: 'detached' })
    const data = await Promise.all(profiles.map((row) => read(p, scopeFor(row))))
    assert.deepEqual(
      data.map((i) => [i.entries.length, i.archives.length]),
      [
        [1, 1],
        [0, 1],
        [1, 1],
      ],
    )
    console.log(
      'T58 same endpoint with different profiles, project + group, cross-target fill disabled, scoped clear OK',
    )
  },
  { graceful: true },
)
await desktop(
  async function offlineArchive(p) {
    await output(p, '中文回显')
    await click(p, '命令历史管理')
    await p.getByLabel('历史项目').selectOption({ label: '验收项目' })
    await click(p, '输出归档')
    await click(p, 'echo 节点 2')
    assert.equal(await p.locator('.journal pre').innerText(), 'log for 节点 2')
    await click(p, '返回列表')
    await click(p, '移除归档')
    await p.getByText('暂无输出归档').waitFor()
    await click(p, '清理全部目标')
    await click(p, '确认清空')
    await p.getByText('清理全部目标').waitFor()
    for (const row of await ipc(p, 'profiles')) {
      const data = await read(p, scopeFor(row))
      assert.equal(data.entries.length + data.archives.length, 0)
    }
    console.log('T69 T72 archived output reopened offline, single delete and global cleanup OK')
  },
  { directory },
)
