import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { desktop, output } from './desktop.mjs'
import { click, ipc } from './ops.mjs'
import assert from 'node:assert/strict'

const directory = mkdtempSync(join(tmpdir(), 'TideTerm-snippets-upgrade-'))
const names = ['日志 A', '日志 B', '检查 C']
const legacy = new DatabaseSync(join(directory, 'tideterm.db'))
legacy.exec('CREATE TABLE snippets(id TEXT PRIMARY KEY,name TEXT NOT NULL,body TEXT NOT NULL)')
const oldId = randomUUID()
legacy.prepare('INSERT INTO snippets VALUES(?,?,?)').run(oldId, names[0], 'echo quick0')
legacy.close()
await desktop(
  async function commandFavorites(p) {
    await output(p, '中文回显')
    const [old] = await ipc(p, 'snippets')
    assert.deepEqual(old, {
      id: oldId,
      name: names[0],
      body: 'echo quick0',
      category: '',
      star: false,
      rank: null,
    })
    for (const [index, name] of names.entries()) {
      if (index === 0) continue
      await ipc(p, 'save_snippet', { item: { id: randomUUID(), name, body: 'echo quick' + index } })
    }
    await click(p, '命令栏')
    await click(p, '快捷命令')
    const rows = p.locator('.snippet-row')
    const row = (name) => rows.filter({ has: p.getByText(name, { exact: true }) })
    for (const name of names.slice(0, 2)) {
      await row(name).getByTitle('修改快捷命令').click()
      await p.getByLabel('快捷命令分类', { exact: true }).fill('日志')
      await p.getByLabel('收藏此命令').check()
      await click(p, '保存命令')
      await row(name)
        .getByLabel('取消收藏 ' + name)
        .waitFor()
    }
    await p.getByLabel('快捷命令分类筛选').selectOption('日志')
    await click(p, '仅收藏')
    assert.equal(await rows.count(), 2)
    const values = await rows.locator('b').allTextContents()
    const first = row(values[0]),
      second = row(values[1])
    await second.getByLabel('排序 ' + values[1]).dragTo(first, { targetPosition: { x: 60, y: 3 } })
    await p.waitForFunction(
      (name) => document.querySelector('.snippet-row b')?.textContent === name,
      values[1],
    )
    const stored = await ipc(p, 'snippets')
    assert.deepEqual(
      stored.filter((i) => i.star).map((i) => i.name),
      [values[1], values[0]],
    )
    await assert.rejects(ipc(p, 'reorder_snippets', { ids: [stored[0].id, stored[0].id] }))
    await p.screenshot({ path: 'test-results/093-favorites.png' })
    console.log('T147 favorite, category, reorder, invalid permutation OK')
  },
  { directory, graceful: true },
)
await desktop(
  async function restoreFavorites(p) {
    await output(p, '中文回显')
    const saved = await ipc(p, 'snippets')
    assert.equal(saved.filter((i) => i.star).length, 2)
    assert.ok(saved[0].rank < saved[1].rank)
    await click(p, '命令栏')
    await click(p, '快捷命令')
    const rows = p.locator('.snippet-row')
    await p.getByLabel('快捷命令分类筛选').selectOption('日志')
    assert.deepEqual(
      await rows.locator('b').allTextContents(),
      saved.filter((i) => i.star).map((i) => i.name),
    )
    // The grip supports keyboard reordering as well.
    await rows.nth(1).getByRole('button', { name: /排序/ }).press('ArrowUp')
    await p.waitForFunction(
      (name) => document.querySelector('.snippet-row b')?.textContent === name,
      saved[1].name,
    )
    await rows
      .first()
      .getByLabel('取消收藏 ' + saved[1].name)
      .click()
    await rows
      .filter({ has: p.getByText(saved[1].name, { exact: true }) })
      .getByLabel('收藏 ' + saved[1].name)
      .waitFor()
    const latest = await ipc(p, 'snippets')
    assert.equal(latest[0].id, saved[0].id)
    assert.equal(latest.find((i) => i.id === saved[1].id).star, false)
    await p.waitForFunction(
      (name) => document.querySelector('.snippet-row b')?.textContent === name,
      saved[0].name,
    )
    await rows
      .filter({ has: p.getByText(saved[0].name, { exact: true }) })
      .locator('.insert')
      .click()
    assert.equal(await p.getByLabel('命令输入').inputValue(), saved[0].body)
    assert.doesNotMatch(await p.locator('.xterm-rows').innerText(), /quick/)
    console.log('T147 persisted order, keyboard reorder, unstar and safe fill OK')
  },
  { directory, graceful: true },
)
