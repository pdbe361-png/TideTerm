import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
} from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fixture } from './fixture.mjs'
import { desktop, output, tasks } from './desktop.mjs'
import { click, center, back, ipc } from './ops.mjs'

function integer(n) {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
function wire(v) {
  const b = Buffer.from(v)
  return Buffer.concat([integer(b.length), b])
}
function mpint(v) {
  const b = Buffer.from(v, 'base64url')
  return wire(b[0] & 128 ? Buffer.concat([Buffer.of(0), b]) : b)
}
function publicBlob(privateKey) {
  const key = createPublicKey(privateKey).export({ format: 'jwk' })
  return Buffer.concat([wire('ssh-rsa'), mpint(key.e), mpint(key.n)])
}
function field(message, offset) {
  const size = message.readUInt32BE(offset)
  return [message.subarray(offset + 4, offset + 4 + size), offset + 4 + size]
}

await fixture(async (env) => {
  const actual = createPrivateKey(readFileSync(env.key))
  const unrelated = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey
  const blobs = [publicBlob(unrelated), publicBlob(actual)]
  const pipe = '\\\\.\\pipe\\TideTerm-agent-test-' + randomUUID()
  const sockets = new Set()
  let binding = 0,
    queries = 0,
    signatures = 0,
    wrong = 0
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    let input = Buffer.alloc(0)
    const reply = (body) => socket.write(Buffer.concat([integer(body.length), body]))
    socket.on('data', (bytes) => {
      input = Buffer.concat([input, bytes])
      while (input.length >= 4 && input.length >= input.readUInt32BE(0) + 4) {
        const size = input.readUInt32BE(0)
        const msg = input.subarray(4, 4 + size)
        input = input.subarray(4 + size)
        if (msg[0] === 27) {
          binding++
          const [name] = field(msg, 1)
          assert.equal(name.toString(), 'session-bind@openssh.com')
          assert.equal(msg.at(-1), 0)
          reply(Buffer.of(6))
        } else if (msg[0] === 11) {
          queries++
          reply(
            Buffer.concat([
              Buffer.of(12),
              integer(blobs.length),
              ...blobs.flatMap((b, i) => [wire(b), wire('fixture-' + i)]),
            ]),
          )
        } else if (msg[0] === 13) {
          const [key, at] = field(msg, 1)
          const [data, end] = field(msg, at)
          if (!key.equals(blobs[1])) {
            wrong++
            reply(Buffer.of(5))
            continue
          }
          const flags = msg.readUInt32BE(end)
          const algo = flags & 4 ? 'rsa-sha2-512' : flags & 2 ? 'rsa-sha2-256' : 'ssh-rsa'
          const signature = sign(flags & 4 ? 'sha512' : flags & 2 ? 'sha256' : 'sha1', data, actual)
          signatures++
          reply(Buffer.concat([Buffer.of(14), wire(Buffer.concat([wire(algo), wire(signature)]))]))
        } else reply(Buffer.of(5))
      }
    })
  })
  await new Promise((resolve) => server.listen(pipe, resolve))
  process.env.TIDE_TEST_AGENT_PIPE = pipe
  try {
    await desktop(
      async function agentAndPins(p) {
        await click(p, '新建 SSH 连接')
        await p.getByPlaceholder('默认使用主机地址').fill('Agent 试验')
        await p.getByPlaceholder('IP 或域名').fill('127.0.0.1')
        await p.locator('input[type=number]').fill(String(env.port))
        await p.getByPlaceholder('登录用户').fill('test')
        await p.getByLabel('认证方式').selectOption('agent')
        await p.getByText('保存会话', { exact: true }).click()
        await click(p, '连接')
        await p.getByText('信任并保存', { exact: true }).waitFor()
        assert.equal(queries, 0)
        await click(p, '信任并保存')
        await p.getByLabel('密钥序号').fill('2')
        await click(p, '登录')
        await output(p, 'TEST key READY')
        assert.equal(binding, 1)
        assert.equal(queries, 1)
        assert.equal(signatures, 1)
        assert.equal(wrong, 0)
        assert.equal((await ipc(p, 'profiles'))[0].remember, false)
        await tasks(p, 2)
        await p.locator('.tab.active .tab-close').click()
        await click(p, '确认关闭标签')
        await tasks(p, 1)
        await env.cmd('rotate')
        await p.locator('.profile button').first().dblclick()
        await p
          .locator('.tools')
          .getByText(/主机指纹已变化/)
          .waitFor()
        assert.equal(signatures, 1)
        const [pin] = await ipc(p, 'host_pins')
        await assert.rejects(
          ipc(p, 'forget_host_pin', { expected: { ...pin, fingerprint: 'stale' } }),
        )
        await center(p, '主机指纹')
        await p.getByText(pin.fingerprint, { exact: true }).waitFor()
        await click(p, '清除信任')
        await click(p, '取消')
        assert.deepEqual(await ipc(p, 'host_pins'), [pin])
        await click(p, '清除信任')
        await click(p, '确认清除信任')
        await p.getByText(/已移除信任记录/).waitFor()
        assert.deepEqual(await ipc(p, 'host_pins'), [])
        await back(p)
        await click(p, '重新连接')
        await p.getByText('信任并保存', { exact: true }).waitFor()
        assert.equal(signatures, 1)
        await click(p, '信任并保存')
        await p.getByLabel('密钥序号').fill('2')
        await click(p, '登录')
        await output(p, 'TEST key READY')
        assert.equal(signatures, 2)
        assert.equal(wrong, 0)
        for (const socket of sockets) socket.destroy()
        await new Promise((resolve) => server.close(resolve))
        await click(p, '重新连接')
        await p
          .locator('.tools')
          .getByText(/无法使用 SSH Agent/)
          .waitFor({ timeout: 15000 })
        assert.equal(signatures, 2)
        assert.equal(await p.locator('form input[type=password]').count(), 0)
      },
      { graceful: true },
    )
  } finally {
    delete process.env.TIDE_TEST_AGENT_PIPE
    for (const socket of sockets) socket.destroy()
    if (server.listening) await new Promise((resolve) => server.close(resolve))
  }
})
console.log(
  'T166 test-only named pipe Agent, host-first verification, selected key signed, changed host blocked, pin removal and unavailable Agent OK',
)
