import { fixture, login } from './fixture.mjs'
import { desktop } from './desktop.mjs'
import { click } from './ops.mjs'
import { writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await fixture((a) =>
  fixture((b) =>
    desktop(async function relay(p, root) {
      const bytes = Buffer.alloc(270000, 90)
      const source = join(a.root, 'remote', 'bin.dat'),
        target = join(b.root, 'remote', 'new.dat')
      writeFileSync(source, bytes)
      await login(p, a, 'password', true, false, true, '来源')
      await login(p, b, 'password', true, false, true, '目标')
      await p.locator('.tab-label').nth(1).click()
      const press = (n) => click(p, n)
      await press('远程文件')
      async function prepare() {
        await press('操作 bin.dat')
        await press('跨服务器传输')
        await p.getByLabel('目标服务器').selectOption({ index: 1 })
        await p.getByLabel('操作目标').fill('/new.dat')
        await press('预览操作')
        await p.getByText('目标 · 目标', { exact: false }).waitFor()
      }
      await prepare()
      await press('返回')
      await press('取消')
      assert.ok(!existsSync(target))
      await prepare()
      await press('确认跨服务器传输')
      await p.locator('.task[data-status=done]').waitFor()
      assert.ok(readFileSync(target).equals(bytes))
      assert.ok(!existsSync(join(root, 'new.dat')))
      await prepare()
      writeFileSync(target, 'keep')
      await press('确认跨服务器传输')
      await p.locator('.task[data-status=failed]').first().waitFor()
      assert.equal(readFileSync(target, 'utf8'), 'keep')
      assert.ok(readdirSync(join(b.root, 'remote')).every((v) => !v.endsWith('.part')))
      await prepare()
      writeFileSync(source, 'modified')
      await press('确认跨服务器传输')
      await p
        .locator('.task[data-status=failed]')
        .nth(1)
        .getByText(/源文件已变化/)
        .waitFor()
      console.log(
        'T107 two SSH transports, cancel preview, stream file, no overwrite, stale source blocked OK',
      )
    }),
  ),
)
