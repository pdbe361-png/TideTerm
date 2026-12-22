import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { desktop } from './desktop.mjs'
import { fixture, login } from './fixture.mjs'
import { bindings } from './deploy.mjs'
import { ipc, eventually, click } from './ops.mjs'

const utf16 = (text, be = false) => {
  const raw = Buffer.from(text, 'utf16le')
  return Buffer.concat([
    be ? Buffer.from([0xfe, 0xff]) : Buffer.from([0xff, 0xfe]),
    be ? raw.swap16() : raw,
  ])
}
await fixture(async (env) => {
  const file = join(env.root, 'remote', 'unicode-fixture.txt')
  const big = join(env.root, 'remote', 'unicode-large.txt')
  const external = join(env.root, 'remote', 'unicode-external.txt')
  const original = 'first 中文😀\r\nsecond\r\nthird\r\n'
  writeFileSync(file, utf16(original))
  const largeText = 'a'.repeat(32766) + '😀\r\n' + 'b'.repeat(530000) + '\r\nneedle-fixture\r\n'
  writeFileSync(big, utf16(largeText, true))
  writeFileSync(external, utf16('old external 中文\r\n', true))
  await desktop(
    async function editor150(p, root) {
      await login(p, env, 'password', true, false, true, 'Editor fixture')
      const [{ id }] = await bindings(p)
      const path = '/unicode-fixture.txt'
      const read = () => ipc(p, 'remote_text', { id, path, stamp: null, text: null, backup: false })
      const save = (before, text, backup = false) =>
        ipc(p, 'remote_text', { id, path, stamp: before.stamp, text, backup })
      const before = await read()
      assert.equal(before.text, original)
      assert.equal(before.encoding, 'utf16Le')
      const local = 'first 中文😀\r\nlocal second\r\nthird\r\n'
      const saved = await save(before, local, true)
      assert.deepEqual(readFileSync(file), utf16(local))
      assert.deepEqual(readFileSync(file + '.bak'), utf16(original))
      assert.equal(saved.historySaved, true)
      const history = await ipc(p, 'editor_history', { id, path, offset: null })
      assert.equal(history.length, 1)
      assert.equal(
        (await ipc(p, 'editor_history_read', { id, path, offset: null, version: history[0].id }))
          .text,
        original,
      )
      const editedRemote = 'first changed 中文\r\nlocal second\r\nthird\r\n'
      const editedLocal = 'first 中文😀\r\nlocal second\r\nlocal third\r\n'
      writeFileSync(file, utf16(editedRemote))
      await assert.rejects(save(saved, editedLocal), /changed/)
      const merged = await ipc(p, 'editor_merge_preview', {
        id,
        path,
        baseStamp: saved.stamp,
        base: saved.text,
        local: editedLocal,
      })
      assert.equal(merged.conflicts, false)
      assert.equal(merged.merged, 'first changed 中文\r\nlocal second\r\nlocal third\r\n')
      const mergedSaved = await save(merged.remote, merged.merged)
      writeFileSync(file, utf16('conflicting remote\r\nlocal second\r\nlocal third\r\n'))
      const conflict = await ipc(p, 'editor_merge_preview', {
        id,
        path,
        baseStamp: mergedSaved.stamp,
        base: mergedSaved.text,
        local: 'conflicting local\r\nlocal second\r\nlocal third\r\n',
      })
      assert.equal(conflict.conflicts, true)
      assert.match(conflict.merged, /<<<<<<< LOCAL/)
      const range = (offset = 0, stamp = null, text = null, find = null) =>
        ipc(p, 'remote_block', {
          id,
          path: '/unicode-large.txt',
          options: { offset, stamp, text, find, enable: false, backup: false },
        })
      await assert.rejects(
        ipc(p, 'remote_text', {
          id,
          path: '/unicode-large.txt',
          stamp: null,
          text: null,
          backup: false,
        }),
        /large/,
      )
      const first = await range()
      assert.equal(first.encoding, 'utf16Be')
      assert.ok(!first.text.endsWith('\ud83d'))
      const second = await range(first.next)
      assert.ok(second.text.startsWith('😀'))
      const found = await range(0, null, null, 'needle-fixture')
      assert.ok(found.text.startsWith('needle-fixture'))
      const changed = await range(
        found.offset,
        found.stamp,
        found.text.replace('needle-fixture', 'changed-needle'),
      )
      assert.ok(changed.historySaved)
      assert.deepEqual(
        readFileSync(big),
        utf16(largeText.replace('needle-fixture', 'changed-needle'), true),
      )
      const blockHistory = await ipc(p, 'editor_history', {
        id,
        path: '/unicode-large.txt',
        offset: found.offset,
      })
      assert.equal(blockHistory.length, 1)
      const editing = await ipc(p, 'external_edit_open', {
        id,
        path: '/unicode-external.txt',
        editor: { kind: 'notepad', path: '' },
        restore: null,
      })
      assert.deepEqual(readFileSync(editing.localPath), utf16('old external 中文\r\n', true))
      writeFileSync(editing.localPath, 'new external UTF8 中文\r\n', 'utf8')
      await eventually(
        () => readFileSync(external).equals(utf16('new external UTF8 中文\r\n', true)),
        'external preserves remote encoding',
        15000,
      )
      await eventually(
        async () =>
          (await ipc(p, 'external_edit_list')).find(
            (e) => e.token === editing.token && e.status === 'synced',
          ),
        'external synced',
      )
      const encrypted = new DatabaseSync(join(root, 'tideterm.db'), { readOnly: true })
      assert.ok(encrypted.prepare('SELECT count(*) n FROM editor_versions').get().n >= 4)
      assert.ok(
        !encrypted
          .prepare('SELECT body FROM editor_versions')
          .all()
          .some((r) => Buffer.from(r.body).includes(Buffer.from('new external'))),
      )
      encrypted.close()
      await click(p, '远程文件')
      const remote = p.locator('.directory:not(.local):visible')
      await remote.getByRole('button', { name: '编辑 unicode-fixture.txt', exact: true }).click()
      await p.getByLabel('远程文本').waitFor()
      await p
        .locator('.text-editor')
        .getByText(/UTF-16 LE/)
        .waitFor()
      await click(p, '版本历史')
      await p.getByRole('button', { name: '查看版本' }).first().click()
      await click(p, '载入历史版本草稿')
      await p.getByText(/已载入历史版本草稿/).waitFor()
      await click(p, '保存到服务器')
      await click(p, '确认保存')
      await p.getByText(/已保存并校验/).waitFor()
      console.log(
        'T276b UTF-16 LE/BE, original BOM and CRLF, byte range/surrogate boundaries, backup, merge/CAS, encrypted history, external editor encoding passed',
      )
    },
    { startupTimeout: 15000 },
  )
})
