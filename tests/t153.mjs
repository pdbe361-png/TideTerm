import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { desktop, tasks, output } from './desktop.mjs'
import { click, ipc } from './ops.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-tree94-'))
const db = new DatabaseSync(join(directory, 'tideterm.db'))
db.exec(
  'CREATE TABLE profiles(id TEXT PRIMARY KEY,body TEXT NOT NULL,rev INTEGER NOT NULL DEFAULT 1)',
)
const insert = db.prepare('INSERT INTO profiles(id,body) VALUES(?,?)')
const rows = Array.from({ length: 85 }, (_, i) => {
  const row = {
    id: randomUUID(),
    name: '工作区节点 ' + String(i + 1).padStart(2, '0'),
    group:
      i < 10 ? '云/北京/web' : i < 19 ? '云/北京/db' : i < 25 ? '云/上海' : i < 31 ? '实验室' : '',
    host: 'workspace-' + i + '.invalid',
    user: 'root',
    port: 22,
    keyPath: '',
    auth: 'password',
    favorite: false,
    remember: true,
    blocked: false,
    jumpId: '',
  }
  insert.run(row.id, JSON.stringify(row))
  return row
})
db.close()
const group = (p, name) => p.locator('[data-group="' + name + '"]')
const profile = (p, i) => p.locator('#profile-' + rows[i].id)
const query = (p) => p.getByPlaceholder('搜索会话、地址或分组')
const saved = (p) => ipc(p, 'workspace_preferences')
await desktop(
  async function sessionTree94(p) {
    await output(p, '中文回显')
    assert.equal(await p.locator('.saved .profile').count(), 85)
    const root = group(p, '云'),
      empty = group(p, '')
    await root.locator(':scope > summary').click()
    assert.equal(await root.getAttribute('open'), null)
    await p.waitForFunction(async () =>
      (await window.__TAURI_INTERNALS__.invoke('workspace_preferences')).closedGroups.includes(
        '云',
      ),
    )
    await query(p).fill(rows[0].name)
    await profile(p, 0).waitFor()
    assert.ok((await root.getAttribute('open')) !== null)
    assert.equal(await p.locator('.saved .profile').count(), 1)
    await query(p).fill('')
    assert.equal(await root.getAttribute('open'), null)
    await empty.locator(':scope > summary').click()
    assert.equal(await empty.getAttribute('open'), null)
    await empty.locator(':scope > summary').click()
    await profile(p, 34).locator('button').first().click({ button: 'right' })
    const menu = p.getByRole('menu', { name: '会话右键菜单' })
    await menu.waitFor()
    await menu.getByRole('menuitem', { name: '置顶会话', exact: true }).click()
    const pinned = p.locator('[data-quick-section=pinned] [data-quick-profile]')
    await pinned.waitFor()
    assert.equal(await pinned.getAttribute('data-quick-profile'), rows[34].id)
    assert.equal(await p.locator('.saved .profile').count(), 85)
    // Keyboard menu has the same safe actions.
    await profile(p, 34).locator('button').first().press('Shift+F10')
    await menu.waitFor()
    await p.keyboard.press('ArrowDown')
    await p.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    await pinned.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: '复制为新会话' }).click()
    assert.match(await p.getByLabel('会话名称').inputValue(), /副本$/)
    await click(p, '取消')
    await ipc(p, 'connection_stats', { id: rows[31].id, failure: '' })
    await ipc(p, 'connection_stats', { id: rows[0].id, failure: '' })
    await ipc(p, 'connection_stats', { id: rows[1].id, failure: 'timeout' })
    await p.reload()
    await output(p, '中文回显')
    await pinned.waitFor()
    const recent = p.locator('[data-quick-section=recent] [data-quick-profile]')
    await recent.nth(1).waitFor()
    assert.deepEqual(
      new Set(await recent.evaluateAll((nodes) => nodes.map((el) => el.dataset.quickProfile))),
      new Set([rows[31].id, rows[0].id]),
    )
    assert.equal(await root.getAttribute('open'), null)
    await pinned.click({ button: 'right' })
    await menu.getByRole('menuitem', { name: '在会话树中定位' }).click()
    await profile(p, 34).waitFor()
    await p.locator('[data-quick-section=recent] summary').click()
    await p.waitForFunction(async () =>
      (await window.__TAURI_INTERNALS__.invoke('workspace_preferences')).closedQuick.includes(
        'recent',
      ),
    )
    const stored = await saved(p)
    assert.deepEqual(stored.closedGroups, ['云'])
    assert.deepEqual(stored.closedQuick, ['recent'])
    await tasks(p, 1)
    await p.screenshot({ path: 'test-results/094-tree.png' })
    console.log(
      'T153 85 profiles, nested collapse, temporary search expansion, offline pin/menu, recent logins, keyboard and quick section persistence OK',
    )
  },
  { directory, graceful: true },
)
await desktop(
  async function treeRestart94(p) {
    await output(p, '中文回显')
    await p.waitForFunction(() => document.querySelectorAll('.saved .profile').length === 85)
    assert.equal(await group(p, '云').getAttribute('open'), null)
    await p.locator('[data-quick-section=recent]').waitFor()
    assert.equal(await p.locator('[data-quick-section=recent]').getAttribute('open'), null)
    const pinned = p.locator('[data-quick-section=pinned] [data-quick-profile]')
    await pinned.click({ button: 'right' })
    await p.getByRole('menuitem', { name: '取消置顶' }).click()
    await pinned.waitFor({ state: 'detached' })
    const after = await ipc(p, 'profiles')
    assert.deepEqual(
      after.map(({ meta, ...row }) => row),
      rows,
    )
    assert.equal(after.filter((row) => row.meta?.pin).length, 0)
    await tasks(p, 1)
    console.log('T153 actual restart preserved groups and identities, unpin and no remote login OK')
  },
  { directory, graceful: true },
)
