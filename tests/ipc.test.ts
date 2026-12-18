import { describe, it, vi, expect, afterEach } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useSessions } from '../src/sessions/store'
import { Connection, type Event } from '../src/ipc'

const ipc = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({
  invoke: ipc,
  Channel: class {
    constructor(public onmessage: (v: Event) => void) {}
  },
}))
const id = { tabId: 'a', connectionId: 'a-1' }
afterEach(() => {
  vi.useRealTimers()
  ipc.mockReset()
})
describe('T01 desktop transport', () => {
  it('serializes input and coalesces acknowledgement offsets', async () => {
    vi.useFakeTimers()
    ipc.mockResolvedValue(undefined)
    const conn = new Connection(id, { type: 'echo' }, vi.fn(), vi.fn())
    // Input before the backend marks the connection online must not be queued.
    conn.send(new Uint8Array([99]))
    ipc.mock.calls[0][1].events.onmessage({
      type: 'state',
      phase: 'online',
      reason: '',
      retry: false,
    })
    conn.send(new Uint8Array([4]))
    conn.send(new TextEncoder().encode('中文'))
    conn.ack(12)
    conn.ack(21)
    conn.ack(19)
    await vi.advanceTimersByTimeAsync(22)
    await conn.close()
    expect(
      ipc.mock.calls.filter(([cmd]) => cmd === 'write_input').map(([, args]) => args.data),
    ).toEqual([[4], [228, 184, 173, 230, 150, 135]])
    expect(ipc.mock.calls.filter(([cmd]) => cmd === 'ack')).toEqual([['ack', { id, end: 21 }]])
    expect(ipc.mock.calls.at(-1)).toEqual(['close_session', { id }])
  })
  it('ignores late output and resize after close, even while opening', async () => {
    const f = vi.fn()
    let unblock!: () => void
    ipc.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          unblock = resolve
        }),
    )
    const conn = new Connection(id, { type: 'echo' }, f, vi.fn())
    const events = ipc.mock.calls[0][1].events
    const closing = conn.close()
    events.onmessage({ type: 'output', data: [1], end: 1 })
    conn.send(new Uint8Array([4]))
    await conn.resize(12, 23)
    unblock()
    await closing
    await conn.close()
    expect(f).not.toHaveBeenCalled()
    expect(ipc.mock.calls.map(([cmd]) => cmd)).toEqual(['open_session', 'close_session'])
  })
  it('maintains distinct tab and connection identities', () => {
    setActivePinia(createPinia())
    const s = useSessions()
    s.open()
    const first = s.active!
    s.open()
    s.close(s.activeId)
    expect(s.active).toEqual(first)
    s.close(first.tabId)
    s.open()
    expect(s.activeId).not.toBe(first.tabId)
    expect(s.active!.connectionId).not.toBe(first.connectionId)
  })
})
