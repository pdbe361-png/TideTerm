import { desktop, tasks } from './desktop.mjs'
import { ipc, click } from './ops.mjs'
import { offlineTabs, activeNumber } from './tabs.mjs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'

await desktop(async function locate(p) {
  const profiles = await offlineTabs(p, 42, 2)
  const initial = await ipc(p, 'profiles')
  const projectId = randomUUID()
  await ipc(p, 'ops_put', {
    item: {
      id: projectId,
      name: '第一组',
      rev: 0,
      detail: { kind: 'project', members: [profiles[0].id] },
    },
  })
  await p.reload()
  await p.waitForFunction(() => document.querySelectorAll('.dormant').length === 85)
  await p.keyboard.press('Control+Shift+Tab')
  assert.equal(await activeNumber(p), 85)
  const project = p.getByLabel('项目筛选')
  const filter = p.getByPlaceholder('搜索会话、地址或分组')
  const selected = p.locator('.profile.located')
  const reveal = () => click(p, '定位已保存会话')
  await project.selectOption(projectId)
  await filter.fill('node-1.invalid')
  await click(p, '展开或收起侧栏')
  await reveal()
  await selected.waitFor()
  assert.equal(await project.inputValue(), '')
  assert.equal(await filter.inputValue(), '')
  assert.equal(await selected.getAttribute('id'), 'profile-' + profiles[41].id)
  assert.ok(
    await selected.evaluate((el) => {
      const r = el.getBoundingClientRect(),
        b = el.closest('.saved').getBoundingClientRect()
      return r.top >= b.top && r.bottom <= b.bottom
    }),
  )
  const summary = p.locator('summary').filter({ hasText: '区域 9' })
  await summary.click()
  assert.equal(await selected.isVisible(), false)
  await reveal()
  await selected.waitFor()
  const badge = selected.locator('.open-badge')
  assert.equal(await badge.innerText(), '2')
  const original = await badge.boundingBox()
  await badge.hover()
  assert.equal((await badge.boundingBox()).x, original.x)
  await badge.click()
  assert.equal(await activeNumber(p), 43)
  await badge.click()
  assert.equal(await activeNumber(p), 85)
  await filter.fill('2242')
  await reveal()
  assert.equal(await filter.inputValue(), '2242')
  assert.equal(await p.locator('.profile').count(), 1)
  await filter.fill('')
  await project.selectOption(projectId)
  await p.locator('.profile .open-badge').click()
  assert.equal(await activeNumber(p), 2)
  await reveal()
  assert.equal(await project.inputValue(), projectId)
  await tasks(p, 0)
  assert.equal(await p.locator('.tab').count(), 85)
  assert.deepEqual(await ipc(p, 'profiles'), initial)
  console.log(
    'T35: 85 tabs, collapsed group, hidden sidebar, conflicting and matching filters, duplicate tabs by ID with zero connections or profile changes OK',
  )
})
