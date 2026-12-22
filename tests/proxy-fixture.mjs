import assert from 'node:assert/strict'
import { createServer, connect } from 'node:net'
import { once } from 'node:events'

// Test-only proxies. Every CONNECT is restricted to the supplied loopback SSH fixture.
function reader(socket) {
  let buffer = Buffer.alloc(0),
    wake,
    ended = false
  const data = (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    wake?.()
  }
  const end = () => {
    ended = true
    wake?.()
  }
  socket.on('data', data).on('end', end).on('close', end).on('error', end)
  const wait = async (ready) => {
    while (!ready()) {
      if (ended) throw Error('fixture socket ended')
      await new Promise((resolve) => {
        wake = resolve
      })
    }
    wake = undefined
  }
  return {
    async take(n) {
      await wait(() => buffer.length >= n)
      const out = buffer.subarray(0, n)
      buffer = buffer.subarray(n)
      return out
    },
    async header() {
      const delimiter = Buffer.from('\r\n\r\n')
      await wait(() => buffer.indexOf(delimiter) >= 0 || buffer.length > 16384)
      const end = buffer.indexOf(delimiter) + 4
      assert.ok(end > 3)
      const out = buffer.subarray(0, end).toString('ascii')
      buffer = buffer.subarray(end)
      return out
    },
    detach() {
      socket.pause()
      socket.off('data', data).off('end', end).off('close', end).off('error', end)
      return buffer
    },
  }
}

export async function proxyFixture(kind, target, hosts, use, authenticated = true) {
  const user = 'fixture-proxy'
  const password = 'fixture-proxy-only'
  const stats = { accepted: 0, authenticated: 0, connected: 0, destinations: [] }
  const sockets = new Set()
  let reject = false
  const track = (s) => {
    sockets.add(s)
    s.on('error', () => s.destroy())
    s.on('close', () => sockets.delete(s))
    return s
  }
  const server = createServer((socket) => {
    track(socket)
    stats.accepted++
    void (async () => {
      const input = reader(socket)
      let host, port
      if (kind === 'httpConnect') {
        const request = await input.header()
        const [method, authority, protocol] = request.split(/\s+/, 3)
        assert.equal(method, 'CONNECT')
        assert.equal(protocol, 'HTTP/1.1')
        const colon = authority.lastIndexOf(':')
        host = authority.slice(0, colon)
        port = Number(authority.slice(colon + 1))
        const expected =
          'Proxy-Authorization: Basic ' + Buffer.from(user + ':' + password).toString('base64')
        if (authenticated && !request.includes(expected + '\r\n')) {
          socket.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
          return
        }
        if (authenticated) stats.authenticated++
      } else {
        const greeting = await input.take(2)
        assert.equal(greeting[0], 5)
        const methods = await input.take(greeting[1])
        const method = authenticated ? 2 : 0
        if (!methods.includes(method)) {
          socket.end(Buffer.from([5, 255]))
          return
        }
        socket.write(Buffer.from([5, method]))
        if (method === 2) {
          const header = await input.take(2)
          assert.equal(header[0], 1)
          const username = (await input.take(header[1])).toString()
          const length = (await input.take(1))[0]
          const secret = (await input.take(length)).toString()
          if (username !== user || secret !== password) {
            socket.end(Buffer.from([1, 1]))
            return
          }
          stats.authenticated++
          socket.write(Buffer.from([1, 0]))
        }
        const header = await input.take(4)
        assert.deepEqual(Array.from(header.subarray(0, 3)), [5, 1, 0])
        if (header[3] === 3) host = (await input.take((await input.take(1))[0])).toString()
        else if (header[3] === 1) host = Array.from(await input.take(4)).join('.')
        else throw Error('unexpected proxy address type')
        port = (await input.take(2)).readUInt16BE()
      }
      stats.destinations.push(host + ':' + port)
      if (reject || !hosts.includes(host) || port !== target.port) {
        socket.end(
          kind === 'httpConnect'
            ? 'HTTP/1.1 403 Forbidden\r\n\r\n'
            : Buffer.from([5, 2, 0, 1, 0, 0, 0, 0, 0, 0]),
        )
        return
      }
      const upstream = track(connect(target.port, '127.0.0.1'))
      await once(upstream, 'connect')
      stats.connected++
      const remainder = input.detach()
      const success =
        kind === 'httpConnect'
          ? Buffer.from('HTTP/1.1 200 Connection established\r\n\r\n')
          : Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0])
      // Fragment the response to exercise protocol framing.
      socket.write(success.subarray(0, 1))
      await new Promise((resolve) => setTimeout(resolve, 15))
      socket.write(success.subarray(1))
      if (remainder.length) upstream.write(remainder)
      socket.pipe(upstream).pipe(socket)
      socket.once('close', () => upstream.destroy())
      upstream.once('close', () => socket.destroy())
    })().catch(() => socket.destroy())
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await use({
      port: server.address().port,
      user,
      password,
      stats,
      reject: (value = true) => {
        reject = value
      },
    })
  } finally {
    for (const s of sockets) s.destroy()
    await new Promise((resolve) => server.close(resolve))
  }
}
