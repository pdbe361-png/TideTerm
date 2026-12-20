import { afterEach, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  invoke: vi.fn(),
  receiver: undefined as ((e: any) => void) | undefined,
}))
vi.mock('@tauri-apps/api/core', () => ({
  invoke: mock.invoke,
  Channel: class {
    constructor(receive: (e: any) => void) {
      mock.receiver = receive
    }
    onmessage = () => {}
  },
}))
import { Connection } from '../src/ipc'
import {
  historyPolicies,
  journal,
  journalCacheStats,
  journals,
  retainJournals,
} from '../src/terminal/journal'
import {
  observeTerminalHost,
  terminalViewportStats,
  watchTerminalVisibility,
} from '../src/stability/terminalViewport'

afterEach(() => {
  vi.unstubAllGlobals()
  mock.invoke.mockReset()
})

it('T159 one host observer and document listener serve visible terminals and release on hide', () => {
  let created = 0,
    disconnected = 0
  const seen = new Set<HTMLElement>()
  let deliver: (entries: { target: HTMLElement }[]) => void = () => {}
  class Observer {
    constructor(callback: typeof deliver) {
      created++
      deliver = callback
    }
    observe(node: HTMLElement) {
      seen.add(node)
    }
    unobserve(node: HTMLElement) {
      seen.delete(node)
    }
    disconnect() {
      disconnected++
    }
  }
  vi.stubGlobal('ResizeObserver', Observer)
  const doc = new EventTarget()
  vi.stubGlobal('document', doc)
  const queries: EventTarget[] = []
  vi.stubGlobal('window', {
    devicePixelRatio: 1,
    matchMedia: () => {
      const query = new EventTarget()
      queries.push(query)
      return query
    },
  })
  const first = {} as HTMLElement,
    second = {} as HTMLElement
  const a = vi.fn(),
    b = vi.fn()
  const unobserveA = observeTerminalHost(first, a),
    unobserveB = observeTerminalHost(second, b)
  const unwatchA = watchTerminalVisibility(a),
    unwatchB = watchTerminalVisibility(b)
  expect(created).toBe(1)
  expect(terminalViewportStats()).toEqual({ mounted: 2, observed: 2 })
  deliver([{ target: first }, { target: second }])
  unobserveB()
  deliver([{ target: second }, { target: first }])
  expect(a).toHaveBeenCalledTimes(2)
  expect(b).toHaveBeenCalledTimes(1)
  expect(queries).toHaveLength(1)
  queries[0].dispatchEvent(new Event('change'))
  expect(queries).toHaveLength(2)
  expect(a).toHaveBeenCalledTimes(3)
  expect(b).toHaveBeenCalledTimes(1)
  doc.dispatchEvent(new Event('visibilitychange'))
  expect(b).toHaveBeenCalledTimes(2)
  unobserveA()
  unwatchA()
  unwatchB()
  queries[1].dispatchEvent(new Event('change'))
  expect(queries).toHaveLength(2)
  doc.dispatchEvent(new Event('visibilitychange'))
  expect(disconnected).toBe(1)
  expect(seen.size).toBe(0)
  expect(terminalViewportStats()).toEqual({ mounted: 0, observed: 0 })
  expect(a).toHaveBeenCalledTimes(4)
})

it('T159 closing a connection awaits the same cleanup and drops its queued input on disconnect', async () => {
  let releaseWrite: () => void = () => {}
  mock.invoke.mockImplementation((command: string) =>
    command === 'write_input'
      ? new Promise<void>((resolve) => {
          releaseWrite = resolve
        })
      : Promise.resolve(),
  )
  const fail = vi.fn()
  const conn = new Connection({ tabId: 't', connectionId: 'old' }, { type: 'echo' }, () => {}, fail)
  mock.receiver?.({ type: 'state', phase: 'online', reason: '', retry: false })
  conn.send(Uint8Array.of(1))
  conn.send(Uint8Array.of(2))
  await vi.waitFor(() =>
    expect(mock.invoke.mock.calls.filter(([cmd]) => cmd === 'write_input')).toHaveLength(1),
  )
  mock.receiver?.({ type: 'state', phase: 'offline', reason: 'network', retry: true })
  const first = conn.close(),
    second = conn.close()
  expect(first).toBe(second)
  releaseWrite()
  await first
  await vi.waitFor(() => expect(conn.waiting).toBe(0))
  expect(mock.invoke.mock.calls.filter(([cmd]) => cmd === 'write_input')).toHaveLength(1)
  expect(mock.invoke.mock.calls.filter(([cmd]) => cmd === 'close_session')).toHaveLength(1)
  expect(fail).not.toHaveBeenCalled()
})

it('T159 idle journal snapshots are bounded while active and aggregate scopes are retained', async () => {
  mock.invoke.mockResolvedValue({ enabled: true, days: 30, entries: [], archives: [] })
  const keys = Array.from({ length: 45 }, (_, i) => 'scope-' + i)
  const release = retainJournals(keys)
  const open = retainJournals([keys[0]])
  for (const key of keys) await journal(key)
  expect(journalCacheStats().held).toBe(45)
  expect(journalCacheStats().cached).toBe(45)
  release()
  expect(journalCacheStats()).toEqual({ cached: 33, held: 1 })
  expect(journals[keys[0]]).toBeDefined()
  expect(journals[keys[1]]).toBeUndefined()
  await journal(keys[1])
  expect(journals[keys[1]]).toBeDefined()
  release()
  open()
  expect(journalCacheStats()).toEqual({ cached: 32, held: 0 })
})

it('T222 a batch history policy waits for prior reads and updates active caches before later requests', async () => {
  const key = 'history-policy-concurrency'
  const other = 'history-policy-inactive'
  const release = retainJournals([key])
  let finishRead: (value: unknown) => void = () => {}
  let enabled = false
  let calls = 0
  mock.invoke.mockImplementation((command, args) => {
    if (command === 'journal_policies') {
      enabled = args.enabled
      return Promise.resolve(args.scopes.map((scope: string) => ({ scope, enabled })))
    }
    if (++calls === 1)
      return new Promise((resolve) => {
        finishRead = resolve
      })
    return Promise.resolve({ enabled, days: 30, entries: [], archives: [] })
  })
  try {
    const first = journal(key)
    const bulk = historyPolicies([key, other], true)
    const next = journal(key)
    await vi.waitFor(() => expect(mock.invoke).toHaveBeenCalledTimes(1))
    finishRead({ enabled: false, days: 30, entries: [], archives: [] })
    await Promise.all([first, bulk, next])
    expect(mock.invoke.mock.calls.map(([command]) => command)).toEqual([
      'journal',
      'journal_policies',
      'journal',
    ])
    expect(journals[key]).toEqual({ enabled: true, days: 30, entries: [], archives: [] })
    expect(journals[other]).toBeUndefined()
  } finally {
    release()
  }
})
