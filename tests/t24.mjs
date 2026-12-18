import { desktop, output } from './desktop.mjs'
import { seed, center, click, back, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
let directory
await desktop(
  async function project(p, root) {
    directory = root
    await seed(p)
    await center(p)
    await click(p, '新建项目')
    await p.getByLabel('项目名称').fill('订单平台')
    await p.getByLabel('选择 节点 2').check()
    await click(p, '保存项目')
    await click(p, '查看会话')
    assert.equal(await p.locator('.profile').count(), 1)
    assert.match(await p.locator('.profile').innerText(), /节点 2/)
    await p.getByLabel('项目筛选').selectOption('')
    assert.equal(await p.locator('.profile').count(), 3)
  },
  { graceful: true },
)
await desktop(
  async function projectEdit(p) {
    await output(p, '中文回显')
    await center(p)
    await click(p, '编辑项目 订单平台')
    await p.getByLabel('选择 节点 1').check()
    await click(p, '保存项目')
    await p.getByText(/2 台 ·/).waitFor()
    await click(p, '删除项目 订单平台')
    await click(p, '确认删除')
    await p.getByText('按项目管理服务器').waitFor()
    await back(p)
    const rows = await ipc(p, 'profiles')
    assert.equal(rows.length, 3)
    assert.ok(rows.every((r) => r.group === '测试分组'))
    console.log('T24 project CRUD, filters, restart and unchanged profiles OK')
  },
  { directory },
)
