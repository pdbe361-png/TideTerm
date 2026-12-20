import { fixture, login } from './fixture.mjs'
import { desktop, output } from './desktop.mjs'
import { click } from './ops.mjs'
import { writeFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
await fixture(async (env) => {
  const root = join(env.root, 'remote'),
    large = join(root, 'wide.log'),
    draft = join(root, 'edit.txt')
  const body = 'x'.repeat(65534) + '跨页中文\r\n' + 'tail\r\n'.repeat(170000)
  const big = join(root, '17M.txt')
  writeFileSync(large, body)
  writeFileSync(draft, 'one\r\ntwo')
  writeFileSync(big, 'abc\r\n'.repeat(3400000))
  let directory, path
  await desktop(async function range92(p, dir) {
    directory = dir
    const press = (n) => click(p, n)
    await login(p, env, 'password', true, false, true, 'editor131')
    await press('终端设置')
    await press('文件管理')
    await p.getByLabel('本地编辑器保存后自动回传').uncheck()
    await press('保存设置')
    await press('远程文件')
    await press('编辑 17M.txt')
    await press('分块打开')
    await press('启用范围编辑')
    await p.getByText(/字节 0.*按块编辑/).waitFor({ timeout: 60000 })
    await p.locator('textarea[aria-label="远程文本"]:not([readonly])').waitFor({ timeout: 60000 })
    assert.ok(await p.getByLabel('远程文本').isEditable())
    await press('关闭')
    await press('编辑 wide.log')
    await press('分块打开')
    await press('查找替换')
    await p.getByLabel('查找文字').fill('跨页中文')
    await press('跨块查找')
    const el = p.getByLabel('远程文本')
    await p.getByText(/字节 65534 /).waitFor()
    assert.ok((await el.inputValue()).startsWith('跨页中文'))
    await p.getByLabel('定位字节').fill('65535')
    await press('跳转')
    await p.locator('textarea[aria-label="远程文本"]:not([readonly])').waitFor()
    await p.getByLabel('保存前备份 .bak').check()
    await el.evaluate((v) => {
      v.focus()
      v.setSelectionRange(2, 4)
    })
    await p.keyboard.insertText('文本')
    await press('保存到服务器')
    await press('确认保存')
    await p.getByText(/已保存并校验/).waitFor()
    assert.equal(readFileSync(large, 'utf8'), body.replace('中文', '文本'))
    assert.equal(readFileSync(large + '.bak', 'utf8'), body)
    await p.getByLabel('保存前备份 .bak').uncheck()
    await el.fill('local')
    const concurrent = 'Y' + body.slice(1).replace('中文', '文本')
    writeFileSync(large, concurrent)
    await press('保存到服务器')
    await press('确认保存')
    await p.getByText(/远程文件已变化/).waitFor()
    assert.equal(readFileSync(large, 'utf8'), concurrent)
    await press('关闭')
    await press('放弃修改')
    await press('编辑 edit.txt')
    await press('在本地编辑器中打开')
    path = await p.locator('.work-note code').innerText()
    writeFileSync(path, 'private draft131\r\ntwo')
  })
  assert.ok(existsSync(path))
  await desktop(
    async function restored92(p) {
      assert.ok(!existsSync(path))
      const db = new DatabaseSync(join(directory, 'tideterm.db'), { readOnly: true })
      const blob = db.prepare('select body from edit_drafts').get()
      assert.ok(!Buffer.from(blob.body).includes(Buffer.from('private draft131')))
      db.close()
      const press = (n) => click(p, n)
      await p
        .locator('.profile')
        .filter({ hasText: 'editor131' })
        .locator('button')
        .first()
        .dblclick()
      await p.locator('form input[type=password]').fill(env.password)
      await press('登录')
      await output(p, 'TEST password READY')
      await press('远程文件')
      await press('编辑 edit.txt')
      await press('恢复外部草稿')
      await p.locator('.difference').waitFor()
      assert.equal(readFileSync(draft, 'utf8'), 'one\r\ntwo')
      await env.cmd('noAtomic')
      await press('保存到服务器')
      await press('确认保存')
      await p.getByText(/不支持原子替换/).waitFor()
      assert.equal(readFileSync(draft, 'utf8'), 'one\r\ntwo')
      console.log(
        'T131 17 MB range unlock, UTF-8 align, CRLF, backup, concurrent change, crash draft recovery + plaintext cleanup, atomic write refusal OK',
      )
    },
    { directory, graceful: true },
  )
})
