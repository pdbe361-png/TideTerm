import { afterEach, it, expect, vi } from 'vitest'
import { lineBudget, OutputQueue } from '../src/stability/output'
afterEach(() => vi.useRealTimers())
it('T112 limits history by columns and terminal count', () => {
  expect(lineBudget(100000, 1, 100)).toBe(100000)
  expect(lineBudget(5000, 50, 200)).toBe(1200)
  expect(lineBudget(1000, 2, 120)).toBe(1000)
})
it('T112 hidden batches preserve byte order and ack only after parse', () => {
  vi.useFakeTimers()
  const output: Uint8Array[] = [],
    ends: number[] = []
  let finish = () => {}
  const queue = new OutputQueue(
    () => false,
    (bytes, ack) => {
      output.push(bytes)
      finish = ack
    },
    (end) => ends.push(end),
  )
  queue.push(Uint8Array.from([1, 2]))
  queue.push(new Uint8Array(65535).fill(3))
  vi.advanceTimersByTime(47)
  expect(output).toHaveLength(0)
  vi.advanceTimersByTime(101)
  expect(ends).toEqual([])
  expect(output[0].length).toBe(65536)
  expect(Array.from(output[0].slice(0, 4))).toEqual([1, 2, 3, 3])
  finish()
  vi.advanceTimersByTime(49)
  expect([...output[1]]).toEqual([3])
  finish()
  expect(ends).toEqual([65536, 65537])
  expect(queue.queued).toBe(0)
  queue.push(new Uint8Array(40))
  queue.dispose()
  vi.runAllTimers()
  expect(output).toHaveLength(2)
})
it('T134 frontmost echo coalesces before the next timer and acknowledges after parse', async () => {
  const batches: number[][] = [],
    acks: number[] = []
  let done = () => {}
  const q = new OutputQueue(
    () => true,
    (bytes, cb) => {
      batches.push([...bytes])
      done = cb
    },
    (n) => acks.push(n),
  )
  q.push(Uint8Array.of(0xe4))
  q.push(Uint8Array.of(0xb8, 0xad))
  await Promise.resolve()
  expect(batches).toEqual([[0xe4, 0xb8, 0xad]])
  expect(acks).toEqual([])
  q.push(Uint8Array.of(9))
  await Promise.resolve()
  expect(batches).toHaveLength(1)
  done()
  await Promise.resolve()
  expect(acks).toEqual([3])
  expect(batches[1]).toEqual([9])
  done()
  q.push(Uint8Array.of(100))
  q.dispose()
  await Promise.resolve()
  expect(acks).toEqual([3, 4])
  expect(batches).toHaveLength(2)
})
it('T135 bursts yield after eight fast turns and keep the last bytes ordered', async () => {
  vi.useFakeTimers()
  const seen: number[] = [],
    acks: number[] = []
  const q = new OutputQueue(
    () => true,
    (bytes, end) => {
      seen.push(bytes[0])
      if (bytes[0] < 12) q.push(Uint8Array.of(bytes[0] + 1))
      end()
    },
    (n) => acks.push(n),
  )
  q.push(Uint8Array.of(1))
  for (let i = 0; i < 16; i++) await Promise.resolve()
  expect(seen).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
  await vi.runAllTimersAsync()
  expect(seen).toEqual(Array.from({ length: 12 }, (_, i) => i + 1))
  expect(acks).toEqual(seen)
  expect(q.queued).toBe(0)
})
it('T135 large packets yield and queued background data wakes on foreground', async () => {
  vi.useFakeTimers()
  let shown = true
  const acks: number[] = []
  const q = new OutputQueue(
    () => shown,
    (_, done) => done(),
    (n) => acks.push(n),
  )
  q.push(Uint8Array.of(11))
  q.push(new Uint8Array(180000))
  await Promise.resolve()
  expect(acks).toEqual([])
  await vi.runAllTimersAsync()
  expect(acks).toEqual([131072, 180001])
  q.push(Uint8Array.of(12))
  shown = false
  await Promise.resolve()
  vi.advanceTimersByTime(45)
  expect(acks).toHaveLength(2)
  shown = true
  q.foreground()
  await Promise.resolve()
  expect(acks).toEqual([131072, 180001, 180002])
  vi.runAllTimers()
  expect(acks).toHaveLength(3)
})
import { frameTask } from '../src/stability/frameTask'
it('T150 coalesces repeated scroll events into one frame and cancels pending work', () => {
  const jobs = new Map<number, FrameRequestCallback>()
  let id = 0,
    updates = 0
  const work = frameTask(
    () => updates++,
    (cb) => {
      jobs.set(++id, cb)
      return id
    },
    (key) => {
      jobs.delete(key)
    },
  )
  for (let i = 0; i < 1000; i++) work.schedule()
  expect(jobs.size).toBe(1)
  const run = jobs.get(id)!
  jobs.delete(id)
  run(16)
  expect(updates).toBe(1)
  work.schedule()
  work.clear()
  expect(jobs.size).toBe(0)
  expect(updates).toBe(1)
})
it('T150 adjusts visible batch size after slow parsing, preserving byte sequence', async () => {
  vi.useFakeTimers()
  const sizes: number[] = [],
    ends: number[] = []
  let finish = () => {}
  const q = new OutputQueue(
    () => true,
    (bytes, done) => {
      sizes.push(bytes.length)
      finish = done
    },
    (end) => ends.push(end),
  )
  q.push(new Uint8Array(512 * 1024))
  await vi.advanceTimersByTimeAsync(1)
  expect(sizes).toEqual([131072])
  vi.advanceTimersByTime(30)
  finish()
  await vi.advanceTimersByTimeAsync(1)
  expect(sizes).toEqual([131072, 65536])
  finish()
  await vi.advanceTimersByTimeAsync(1)
  expect(sizes).toEqual([131072, 65536, 131072])
  while (q.queued) {
    finish()
    await vi.advanceTimersByTimeAsync(1)
  }
  expect(ends.at(-1)).toBe(512 * 1024)
  expect(sizes.reduce((sum, n) => sum + n, 0)).toBe(512 * 1024)
})

it('T160 limits hidden parsing, rotates pending terminals and wakes foreground immediately', async () => {
  vi.useFakeTimers()
  const started: string[] = []
  const completed = new Map<string, () => void>()
  let visible = ''
  const make = (name: string) =>
    new OutputQueue(
      () => visible === name,
      (_, done) => {
        started.push(name)
        completed.set(name, done)
      },
      () => {},
    )
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(make)
  for (const q of [a, b, c, d]) q.push(new Uint8Array(65537))
  vi.advanceTimersByTime(48)
  expect(started).toEqual(['a', 'b'])
  // Foreground work must not wait for the two hidden parses to finish.
  visible = 'd'
  d.foreground()
  vi.advanceTimersByTime(1)
  expect(started).toEqual(['a', 'b', 'd'])
  completed.get('a')!()
  vi.advanceTimersByTime(1)
  expect(started).toEqual(['a', 'b', 'd', 'c'])
  b.dispose()
  vi.advanceTimersByTime(50)
  expect(started).toEqual(['a', 'b', 'd', 'c', 'a'])
  for (const q of [a, c, d]) q.dispose()
  vi.runAllTimers()
  expect(started).toHaveLength(5)
})
