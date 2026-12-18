// Prototype measurement of a length-prefixed binary pipe between two local
// processes. The production SSH backend and Tauri IPC are unchanged.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { mkdirSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

function frames(stream, receive) {
  let tail = Buffer.alloc(0)
  stream.on('data', (chunk) => {
    tail = tail.length ? Buffer.concat([tail, chunk]) : chunk
    while (tail.length >= 4) {
      const len = tail.readUInt32LE(0)
      if (tail.length < len + 4) break
      receive(tail.subarray(0, len + 4))
      tail = tail.subarray(len + 4)
    }
  })
}
if (process.argv[2] === '--worker') {
  frames(process.stdin, (frame) => {
    if (!process.stdout.write(frame)) {
      process.stdin.pause()
      process.stdout.once('drain', () => process.stdin.resume())
    }
  })
} else {
  const start = performance.now()
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--worker'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  let next
  frames(child.stdout, (data) => {
    assert.ok(next, 'unsolicited response')
    next(data)
    next = undefined
  })
  const exited = once(child, 'exit')
  async function exchange(payload) {
    const frame = Buffer.alloc(payload.length + 4)
    frame.writeUInt32LE(payload.length)
    payload.copy(frame, 4)
    const response = new Promise((resolve) => {
      next = resolve
    })
    child.stdin.write(frame)
    const returned = await response
    assert.ok(returned.equals(frame))
  }
  const measure = async (bytes, count) => {
    const data = Buffer.alloc(bytes)
    for (let i = 0; i < data.length; i++) data[i] = i % 256
    const times = []
    const begin = performance.now()
    for (let i = 0; i < count; i++) {
      const sent = performance.now()
      await exchange(data)
      times.push(performance.now() - sent)
    }
    const elapsed = performance.now() - begin
    times.sort((a, b) => a - b)
    return {
      bytes,
      samples: count,
      medianMs: times[Math.floor(count / 2)],
      p95Ms: times[Math.ceil(count * 0.95) - 1],
      payloadMiBPerSecond: (bytes * count) / 1048576 / (elapsed / 1000),
      jsonByteArrayBytes: Buffer.byteLength(JSON.stringify(Array.from(data))),
      framedBytes: bytes + 4,
    }
  }
  const watchdog = setTimeout(() => child.kill(), 30000)
  try {
    await exchange(Buffer.of(1))
    const startupMs = performance.now() - start
    const result = {
      transport: 'Node local binary length-prefixed request/echo pipe',
      startupMs,
      keys: await measure(1, 500),
      chunks: await measure(32768, 1500),
    }
    child.stdin.end()
    const [code] = await exited
    assert.equal(code, 0)
    mkdirSync('test-results', { recursive: true })
    writeFileSync('test-results/t164-ipc.json', JSON.stringify(result, null, 2))
    console.log('T164 prototype IPC measurement', JSON.stringify(result))
  } finally {
    clearTimeout(watchdog)
    if (child.exitCode === null) child.kill()
  }
}
