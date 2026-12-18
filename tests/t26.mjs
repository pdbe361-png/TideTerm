import { desktop, output } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, center, back, ipc } from './ops.mjs'
import assert from 'node:assert/strict'
await fixture((env) =>
  desktop(async function scripts(p) {
    const press = (n) => click(p, n)
    await login(p, env, 'password', true)
    await center(p, '部署脚本')
    await press('新建脚本')
    await p.getByLabel('脚本名称').fill('验收')
    const fill = async (text) => {
      await p.getByLabel('脚本正文').fill(text)
      await press('保存脚本')
      await press('预览执行')
      assert.match(await p.locator('.op-detail h3').innerText(), new RegExp(':' + env.port))
    }
    await fill('printf ok')
    await press('取消')
    assert.equal((await env.cmd('stats')).deployments, 0)
    await press('预览执行')
    await press('确认执行脚本')
    await p.getByText('deployed OK').waitFor()
    assert.equal((await env.cmd('stats')).deployments, 1)
    await press('编辑脚本 验收')
    await fill('exit 7')
    await press('确认执行脚本')
    await p.getByText(/执行失败 · 退出码 7/).waitFor()
    await p.getByText('fixture failed').waitFor()
    await press('编辑脚本 验收')
    await fill('sleep 8')
    await press('确认执行脚本')
    await press('关闭执行通道')
    await p.getByText(/已关闭执行通道/).waitFor()
    await press('删除脚本 验收')
    await press('确认删除')
    await p.getByText(/还没有部署脚本/).waitFor()
    assert.deepEqual(await ipc(p, 'ops_list'), [])
    await back(p)
    await p.locator('.xterm-screen:visible').click()
    await p.keyboard.insertText('shell-alive')
    await output(p, 'shell-alive')
    console.log(
      'T26 script CRUD, isolated stdin, preview/cancel, success, stderr/exit 7, cancellation and shell OK',
    )
  }),
)
