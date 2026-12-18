import { fixture, login } from './fixture.mjs'
import { desktop } from './desktop.mjs'
import { click } from './ops.mjs'
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
await fixture((a) =>
  fixture((b) =>
    desktop(async function cross92(p) {
      const src = join(a.root, 'remote'),
        dst = join(b.root, 'remote'),
        bytes = Buffer.alloc(2 * 1024 * 1024, 97)
      writeFileSync(join(src, 'big.dat'), bytes)
      mkdirSync(join(src, 'tree', 'child'), { recursive: true })
      mkdirSync(join(dst, 'tree'))
      for (const n of ['one', 'two']) {
        writeFileSync(join(src, 'tree', n), n)
        writeFileSync(join(dst, 'tree', n), 'keep')
      }
      writeFileSync(join(src, 'tree', 'child', 'leaf'), 'x')
      await login(p, a, 'password', true, false, true, '来源')
      await login(p, b, 'password', true, false, true, '目标')
      await p.locator('.tab-label').nth(1).click()
      const press = (n) => click(p, n)
      await press('远程文件')
      async function plan(file, dest) {
        await press('操作 ' + file)
        await press('跨服务器传输')
        await p.getByLabel('目标服务器').selectOption({ index: 1 })
        await p.getByLabel('操作目标').fill('/' + dest)
        await press('预览操作')
        await p.getByText('确认跨服务器传输', { exact: true }).waitFor()
      }
      const done = async (n) => {
        await p.waitForFunction(
          (n) =>
            document.querySelectorAll('.task[data-status=done]').length >= n ||
            document.querySelector('.task[data-status=failed]'),
          n,
        )
        assert.equal(
          await p.locator('.task[data-status=done]').count(),
          n,
          await p.locator('.task-list').innerText(),
        )
      }
      const start = () => press('确认跨服务器传输')
      const partial = () =>
        p.waitForFunction(() => document.querySelector('.files progress')?.value > 32000)
      await plan('big.dat', 'remote.bin')
      await b.cmd('lagFiles')
      await start()
      await partial()
      await press('暂停传输')
      await p.locator('.task[data-status=paused]').waitFor()
      assert.ok(!existsSync(join(dst, 'remote.bin')))
      await b.cmd('fastFiles')
      await b.cmd('offsetReset')
      await press('续传')
      await done(1)
      assert.ok((await b.cmd('offsets')).write[0] > 0)
      assert.ok(readFileSync(join(dst, 'remote.bin')).equals(bytes))
      await plan('big.dat', 'retry.bin')
      await b.cmd('slowFiles')
      await start()
      await partial()
      await press('取消传输')
      await p.locator('.task[data-status=cancelled]').waitFor()
      await b.cmd('fastFiles')
      await press('关闭传输提醒')
      const path = join(
        dst,
        readdirSync(dst).find((n) => n.startsWith('retry.bin.') && n.endsWith('.part')),
      )
      const bad = readFileSync(path)
      bad[0] ^= 255
      writeFileSync(path, bad)
      await press('续传')
      await p.locator('.task[data-status=failed]').filter({ hasText: '校验失败' }).waitFor()
      assert.ok(!existsSync(join(dst, 'retry.bin')))
      await press('关闭传输提醒')
      await press('重试')
      await done(2)
      assert.ok(readFileSync(join(dst, 'retry.bin')).equals(bytes))
      await plan('tree', 'tree')
      const conflicts = p.getByLabel('同名另存为')
      assert.equal(await conflicts.count(), 2)
      await conflicts.first().fill('renamed')
      await start()
      await done(6)
      assert.ok(['one', 'two'].includes(readFileSync(join(dst, 'tree', 'renamed'), 'utf8')))
      for (const n of ['one', 'two'])
        assert.equal(readFileSync(join(dst, 'tree', n), 'utf8'), 'keep')
      assert.equal(readFileSync(join(dst, 'tree', 'child', 'leaf'), 'utf8'), 'x')
      console.log(
        'T128 424ms delayed writes, resume >0, cancel, reject damaged prefix, retry, directory skip + rename OK',
      )
    }),
  ),
)
