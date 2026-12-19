import { fixture, login } from './fixture.mjs'
import { desktop } from './desktop.mjs'
import { click } from './ops.mjs'
import { mkdirSync, writeFileSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await fixture((a) =>
  fixture((b) =>
    desktop(async function center92(p, root) {
      const src = join(a.root, 'remote', 'pack'),
        dst = join(b.root, 'remote', 'pack')
      const bytes = Buffer.alloc(4 * 1024 * 1024, 93)
      writeFileSync(join(a.root, 'remote', 'cross.bin'), bytes)
      mkdirSync(src)
      mkdirSync(dst)
      for (const n of ['a.txt', 'b.txt']) writeFileSync(join(src, n), 'source-' + n)
      writeFileSync(join(b.root, 'remote', 'other.txt'), 'other')
      const press = (n) => click(p, n)
      await login(p, a, 'password', true, false, true, 'server-A')
      await login(p, b, 'password', true, false, true, 'server-B')
      await press('远程文件')
      await p
        .locator('.directory:not(.local)')
        .getByRole('button', { name: '下载 other.txt', exact: true })
        .click()
      await p.getByPlaceholder('填写完整路径或点击选择').fill(join(root, 'other.txt'))
      await press('开始下载')
      await p.locator('.task[data-status=done]').waitFor()
      await p.locator('.tab-label').nth(1).click()
      await press('远程文件')
      await press('操作 pack')
      await press('跨服务器传输')
      await p.getByLabel('目标服务器').selectOption({ index: 1 })
      await press('预览操作')
      await p.getByText('确认跨服务器传输', { exact: true }).waitFor()
      for (const n of ['a.txt', 'b.txt']) writeFileSync(join(dst, n), 'existing')
      await press('确认跨服务器传输')
      await p.locator('.task[data-status=failed]').nth(1).waitFor()
      await press('传输中心')
      const center = p.locator('dialog.center')
      await center.getByText('2 批 · 跨机 1 批', { exact: true }).waitFor()
      assert.equal(await center.locator('section').count(), 2)
      await p.getByLabel('筛选传输').selectOption('failed')
      assert.equal(await center.locator('article').count(), 2)
      assert.match(await center.innerText(), /同名文件/)
      for (const n of ['a.txt', 'b.txt']) {
        assert.equal(readFileSync(join(dst, n), 'utf8'), 'existing')
        renameSync(join(dst, n), join(dst, n + '.old'))
      }
      const summary = await center.locator('.overview b').boundingBox()
      assert.ok(summary.height < 36 && summary.width > 75)
      await p.screenshot({ path: 'test-results/center92-demo.png' })
      await press('重试本批失败项')
      await p.getByLabel('筛选传输').selectOption('relay')
      await center.locator('article[data-state=done]').nth(2).waitFor()
      assert.equal(await center.locator('section').count(), 1)
      for (const n of ['a.txt', 'b.txt'])
        assert.equal(readFileSync(join(dst, n), 'utf8'), 'source-' + n)
      await p.getByLabel('筛选传输').selectOption('all')
      await center
        .locator('section')
        .filter({ hasText: 'server-A' })
        .getByText('清理已结束')
        .click()
      await center.getByText('1 批 · 跨机 0 批', { exact: true }).waitFor()
      assert.equal(await center.locator('article').count(), 1)
      assert.equal(readFileSync(join(root, 'other.txt'), 'utf8'), 'other')
      await press('关闭传输中心')
      await press('操作 cross.bin')
      await press('跨服务器传输')
      await p.getByLabel('目标服务器').selectOption({ index: 1 })
      await press('预览操作')
      await b.cmd('slowFiles')
      await press('确认跨服务器传输')
      await p.waitForFunction(
        () =>
          document.querySelector('.files:not([style*="display: none"]) progress')?.value > 1048576,
      )
      await b.cmd('drop')
      await p.locator('.task[data-status=failed]').waitFor({ timeout: 30000 })
      await press('关闭传输提醒')
      await p.locator('.tab-label').nth(2).click()
      await p.locator('form input[type=password]').fill(b.password)
      await press('登录')
      await b.cmd('fastFiles')
      await b.cmd('offsetReset')
      await p.locator('.tab-label').nth(1).click()
      await press('传输中心')
      await center.locator('article[data-state=failed]').getByText('继续', { exact: true }).click()
      await center
        .locator('article[data-state=done]')
        .filter({ hasText: 'cross.bin' })
        .waitFor({ timeout: 30000 })
      assert.ok((await b.cmd('offsets')).write[0] > 0)
      assert.ok(readFileSync(join(b.root, 'remote', 'cross.bin')).equals(bytes))
      console.log(
        'T133 disconnected destination, same saved target reconnected, nonzero verified resume OK',
      )
      console.log(
        'T133 two sessions, relay batch, failure filter + reasons, retry all failed, no overwrite, cleanup scoped to session OK',
      )
    }),
  ),
)
