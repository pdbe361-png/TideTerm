import { filesTest } from './files.mjs'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  openSync,
  closeSync,
  writeSync,
  ftruncateSync,
  statfsSync,
  statSync,
} from 'node:fs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
const hash = async (path) => {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path, { highWaterMark: 1048576 })) digest.update(chunk)
  return digest.digest('hex')
}
await filesTest(async ({ p, start, press, remote, local }) => {
  const { bavail, bsize } = statfsSync(local)
  const size = 10_000_000_000
  assert.ok(bavail * bsize > size * 3, 'Test requires 30 GB free in a disposable temp directory')
  const source = join(local, 'payload.bin'),
    target = join(remote, 'payload.bin')
  const fd = openSync(source, 'wx')
  try {
    ftruncateSync(fd, size)
    for (let n = 0; n < size - 16; n += 8388608)
      writeSync(fd, Buffer.from(String(n)), 0, String(n).length, n)
    writeSync(fd, Buffer.from('end!'), 0, 4, size - 4)
  } finally {
    closeSync(fd)
  }
  await start()
  await p
    .locator('.directory.local:visible')
    .getByRole('button', { name: '上传 payload.bin', exact: true })
    .click()
  const time = Date.now()
  await press('开始上传')
  const log = setInterval(
    () =>
      p
        .locator('.files progress')
        .evaluate((el) => el.value)
        .then((n) => console.log('large', n, '/', size))
        .catch(() => {}),
    45000,
  )
  try {
    await p
      .locator('.task:is([data-status=done],[data-status=failed])')
      .waitFor({ timeout: 3600000 })
    assert.equal(await p.locator('.task').getAttribute('data-status'), 'done')
  } finally {
    clearInterval(log)
  }
  assert.equal(statSync(target).size, size)
  const [a, b] = await Promise.all([hash(source), hash(target)])
  assert.equal(a, b)
  console.log('T118 10GB upload OK', size, a, Date.now() - time, 'ms')
})
