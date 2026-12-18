import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { desktop, output, tasks } from './desktop.mjs'
import { ipc } from './ops.mjs'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-workspace-upgrade-'))
const filename = join(directory, 'tideterm.db')
const db = new DatabaseSync(filename)
// Existing 0.9.3 tables and fields, before workspace_preferences was added.
db.exec(`CREATE TABLE profiles(id TEXT PRIMARY KEY,body TEXT NOT NULL,rev INTEGER NOT NULL DEFAULT 1);
CREATE TABLE settings(id INTEGER PRIMARY KEY CHECK(id=1),font INTEGER NOT NULL,sidebar INTEGER NOT NULL);
CREATE TABLE terminal_preferences(id INTEGER PRIMARY KEY CHECK(id=1),body TEXT NOT NULL);
INSERT INTO settings VALUES(1,19,1)`)
const old = {
  theme: 'forest',
  font: 'Consolas',
  height: 150,
  shape: 'block',
  blink: false,
  scroll: 20000,
  hintTab: 'shell',
  hintDelay: 80,
  suggestList: true,
  zoom: 100,
  keys: {
    picker: 'Alt+KeyO',
    search: 'KeyF',
    compose: 'KeyP',
    ops: 'KeyO',
    copy: 'Ctrl+Insert',
    paste: 'Shift+Insert',
    settings: 'KeyS',
    history: 'Alt+KeyR',
  },
}
db.prepare('INSERT INTO terminal_preferences VALUES(1,?)').run(JSON.stringify(old))
const groups = ['合成组一', '合成组二', '合成组三', '']
const raw = Array.from({ length: 85 }, (_, i) => {
  const item = {
    id: randomUUID(),
    name: '合成节点 ' + (i + 1),
    host: `synthetic-${i}.invalid`,
    port: 22,
    user: 'root',
    group: groups[i < 19 ? 0 : i < 25 ? 1 : i < 31 ? 2 : 3],
    auth: 'password',
    keyPath: '',
    remember: true,
    favorite: false,
    blocked: false,
    jumpId: '',
  }
  return JSON.stringify(item)
})
const insert = db.prepare('INSERT INTO profiles(id,body) VALUES(?,?)')
for (const body of raw) insert.run(JSON.parse(body).id, body)
db.close()
const press = (p, name) => p.getByRole('button', { name, exact: true }).press('Enter')
const verifyProfiles = async (p) => {
  await p.waitForFunction(() => document.querySelectorAll('.saved .profile').length === 85)
  assert.deepEqual(
    (await ipc(p, 'profiles'))
      .map(({ meta, ...item }) => item)
      .sort((a, b) => a.id.localeCompare(b.id)),
    raw.map((body) => JSON.parse(body)).sort((a, b) => a.id.localeCompare(b.id)),
  )
  assert.equal(await p.locator('.tab').count(), 1)
  await tasks(p, 1)
}
let layout
await desktop(
  async function upgradeWorkspace94(p) {
    await output(p, '中文回显')
    await verifyProfiles(p)
    assert.equal(await p.locator('.saved details').count(), 4)
    await p.waitForFunction(
      () => getComputedStyle(document.querySelector('.pane')).backgroundColor === 'rgb(14, 25, 24)',
    )
    const group = p.locator('[data-group="合成组一"]')
    await group.locator('summary').press('Enter')
    assert.equal(await group.getAttribute('open'), null)
    await group.locator('summary').press('Space')
    await group.locator('.profile button').first().waitFor()
    const anchor = group.locator('.profile button').first()
    await anchor.press('Shift+F10')
    const menu = p.getByRole('menu', { name: '会话右键菜单' })
    await menu.waitFor()
    await p.keyboard.press('End')
    await p.keyboard.press('Home')
    await p.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    assert.ok(await anchor.evaluate((el) => document.activeElement === el))
    await group.locator('summary').press('Enter')
    await p.getByRole('separator', { name: '调整侧栏尺寸' }).press('ArrowRight')
    await press(p, '终端设置')
    assert.equal(await p.getByLabel('终端字体').inputValue(), 'Consolas')
    assert.equal(await p.getByLabel('字号', { exact: true }).inputValue(), '19')
    assert.equal(await p.getByLabel('行高').inputValue(), '150')
    assert.equal(await p.getByLabel('背景不透明度').inputValue(), '100')
    assert.equal(await p.getByLabel('字符间距').inputValue(), '0')
    await p.getByLabel('背景不透明度').press('ArrowLeft')
    await p.getByLabel('字符间距').press('ArrowRight')
    await press(p, '保存设置')
    await p.locator('.preferences').waitFor({ state: 'hidden' })
    const pref = JSON.parse(await ipc(p, 'terminal_preferences'))
    for (const [key, value] of Object.entries(old)) assert.deepEqual(pref[key], value, key)
    assert.equal(pref.opacity, 95)
    assert.equal(pref.letterSpacing, 1)
    await p.keyboard.press('Alt+r')
    await p.getByLabel('命令历史停靠位置').focus()
    await p.keyboard.press('ArrowDown')
    // The browser commits its native select value on a keyboard selection.
    await p.keyboard.press('Enter')
    await p.locator('[data-docked-panel=history]:visible').waitFor()
    await p.getByRole('separator', { name: '调整命令历史尺寸' }).press('ArrowLeft')
    await p.waitForFunction(async () => {
      const state = await window.__TAURI_INTERNALS__.invoke('workspace_preferences')
      return (
        state.closedGroups.includes('合成组一') &&
        state.sidebarWidth === 251 &&
        state.history.side === 'left' &&
        state.history.width === 389
      )
    })
    layout = await ipc(p, 'workspace_preferences')
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.type('keyboard-regression')
    await output(p, 'keyboard-regression')
    console.log(
      'T158 0.9.3 preference shape, 85 profiles, four groups, keyboard menu focus, accessible settings and dock sizing, input OK',
    )
  },
  { directory, graceful: true },
)

// Exercise the original schema and save/query shape in isolation. An older version
// can continue using its known fields; if it writes an old preference body the new
// appearance keys fall back to defaults next time. Workspace layout is independent.
const rollback = new DatabaseSync(filename)
const after = JSON.parse(
  rollback.prepare('SELECT body FROM terminal_preferences WHERE id=1').get().body,
)
for (const [key, value] of Object.entries(old)) assert.deepEqual(after[key], value, key)
assert.deepEqual(
  rollback
    .prepare('SELECT body FROM profiles ORDER BY rowid')
    .all()
    .map((row) => row.body),
  raw,
)
assert.deepEqual(
  JSON.parse(rollback.prepare('SELECT body FROM workspace_preferences WHERE id=1').get().body),
  layout,
)
rollback.prepare('UPDATE settings SET font=?,sidebar=? WHERE id=1').run(20, 1)
rollback
  .prepare('UPDATE terminal_preferences SET body=? WHERE id=1')
  .run(JSON.stringify({ ...old, theme: 'dusk' }))
rollback.close()
await desktop(
  async function reupgradeWorkspace94(p) {
    await output(p, '中文回显')
    await verifyProfiles(p)
    await p.locator('[data-docked-panel=history]:visible').waitFor()
    assert.deepEqual(await ipc(p, 'workspace_preferences'), layout)
    assert.equal(await p.locator('[data-group="合成组一"]').getAttribute('open'), null)
    await p.waitForFunction(
      () => getComputedStyle(document.querySelector('.pane')).backgroundColor === 'rgb(27, 25, 41)',
    )
    await press(p, '终端设置')
    assert.equal(await p.getByLabel('字号', { exact: true }).inputValue(), '20')
    assert.equal(await p.getByLabel('背景不透明度').inputValue(), '100')
    await press(p, '取消')
    console.log(
      'T158 original SQLite read/write fields and re-upgrade preserve all 85 profiles, groups, keys, independent workspace; new appearance defaults after old-shape save OK',
    )
  },
  { directory, graceful: true },
)
const final = new DatabaseSync(filename, { readOnly: true })
assert.deepEqual(
  final
    .prepare('SELECT body FROM profiles ORDER BY rowid')
    .all()
    .map((row) => row.body),
  raw,
)
final.close()
