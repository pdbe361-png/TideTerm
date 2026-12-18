import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { click, center } from './ops.mjs'
import assert from 'node:assert/strict'
export async function resourceTest(docker) {
  const view = docker ? '容器管理' : '服务管理',
    name = docker ? 'orders' : 'orders.service'
  await fixture((env) =>
    desktop(async function resources(p) {
      await login(p, env, 'password', true)
      await center(p, view)
      const press = (n) => click(p, n)
      await press('刷新列表')
      await p.getByText(name, { exact: true }).waitFor()
      assert.equal(await p.locator('.op-item').count(), 1)
      await p.getByPlaceholder(/筛选名称、状态/).fill('absent')
      await p.getByText('没有匹配的对象。').waitFor()
      await p.getByPlaceholder(/筛选名称、状态/).fill('orders')
      await press('日志')
      await p.getByText(/fixture logs/).waitFor()
      await press('停止 ' + name)
      await press('取消')
      assert.deepEqual((await env.cmd('stats')).actions, [])
      for (const verb of ['停止', '启动', '重启']) {
        await press(verb + ' ' + name)
        assert.ok((await p.locator('.op-detail').innerText()).includes(':' + env.port))
        await press('确认' + verb)
        await p.getByText(new RegExp(verb + '请求成功')).waitFor()
      }
      assert.deepEqual((await env.cmd('stats')).actions, ['stop', 'start', 'restart'])
      console.log(
        docker ? 'T27 Docker' : 'T28 systemd',
        'list, filtering, invalid row, logs, cancel, stop/start/restart and refresh OK',
      )
    }),
  )
}
