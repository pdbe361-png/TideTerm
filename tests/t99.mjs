// Exercise three synthetic groups and an ungrouped collection in a legacy database.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { desktop, tasks, output } from './desktop.mjs'
import { ipc, click } from './ops.mjs'
const directory = mkdtempSync(join(tmpdir(), 'TideTerm-layout-'))
const filename = join(directory, 'tideterm.db')
const db = new DatabaseSync(filename)
db.exec(
  'CREATE TABLE profiles(id TEXT PRIMARY KEY,body TEXT NOT NULL,rev INTEGER NOT NULL DEFAULT 1)',
)
const insert = db.prepare('INSERT INTO profiles(id,body,rev) VALUES(?,?,?)')
const original = Array.from({ length: 85 }, (_, i) => {
  const row = {
    id: randomUUID(),
    name:
      ['订单服务', '消息网关', '日志分析', '指标采集'][i % 4] +
      ' ' +
      String(i + 1).padStart(2, '0'),
    group: i < 20 ? '华东' : i < 28 ? '华南' : i < 33 ? '华北' : '',
    user: 'root',
    port: 22,
    host: 'node-' + (i + 1) + '.example.invalid',
    auth: 'password',
    keyPath: '',
    remember: true,
    blocked: false,
    jumpId: '',
    favorite: i < 4,
  }
  insert.run(row.id, JSON.stringify(row), i + 1)
  return row
})
db.close()
await desktop(
  async function trialWorkspace(p) {
    await output(p, '中文回显')
    assert.deepEqual(await ipc(p, 'profiles'), original)
    assert.equal(await p.locator('.saved details').count(), 4)
    for (const [group, count] of Object.entries({ 华东: 20, 华南: 8, 华北: 5, '': 52 })) {
      assert.equal(await p.locator('[data-group="' + group + '"] .profile').count(), count)
    }
    const updates = original.slice(0, 6).map((row, index) => ({
      id: row.id,
      group: row.group,
      meta: {
        env: ['生产', '测试', '开发'][index % 3],
        owner: '示例团队',
        tags: ['应用', '中间件', '观测', '监控'][index % 4],
      },
    }))
    await ipc(p, 'batch_profiles', {
      expected: original.slice(0, 6),
      action: { kind: 'arrange', updates },
    })
    const layout = {
      id: randomUUID(),
      rev: 0,
      name: '巡检工作区',
      detail: {
        kind: 'layout',
        tabs: original.slice(0, 4).map((row) => 'ssh:' + row.id),
        active: 0,
        split: [0, 1, 2, 3],
        axis: 'vertical',
        ratio: 50,
        secondary: 50,
      },
    }
    await ipc(p, 'ops_put', { item: layout })
    await ipc(p, 'startup_workspace', { select: layout.id })
    await p.reload()
    await p.locator('.dormant:visible').nth(3).waitFor()
    await tasks(p, 0)
    assert.equal(await p.locator('.dormant .env-tag').count(), 4)
    await p.mouse.move(6, 6)
    await p.screenshot({ path: 'test-results/trial-grid.png' })
    await click(p, '会话管理')
    assert.equal(await p.locator('.library .line').count(), 85)
    await p.screenshot({ path: 'test-results/trial-library.png' })
    await p.getByLabel('管理分组').selectOption('')
    await p.getByLabel('选择所列会话').check()
    await p.getByLabel('批量修改值').fill('临时目录')
    await click(p, '预览修改')
    await p.getByText('核对 52 条会话').waitFor()
    await click(p, '返回')
    await click(p, '关闭会话管理')
    const after = await ipc(p, 'profiles')
    assert.deepEqual(
      after.map(({ meta, ...p }) => p),
      original,
    )
    assert.equal(after.filter((p) => p.meta).length, 6)
    await tasks(p, 0)
    console.log(
      'T99 85 synthetic profiles, 3 folders and 52 ungrouped, four dormant panes, cancel bulk move, identities and login options intact',
    )
  },
  { directory, graceful: true },
)
const check = new DatabaseSync(filename, { readOnly: true })
assert.deepEqual(
  check
    .prepare('SELECT rev FROM profiles ORDER BY rowid')
    .all()
    .map((r) => r.rev),
  original.map((_, i) => i + 1 + Number(i < 6)),
)
check.close()
