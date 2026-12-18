import { it, expect } from 'vitest'
import { InputTiming } from '../src/stability/inputTiming'
it('T138 reports only numeric phases and waits for matching parse and render', () => {
  let now = 0
  const timing = new InputTiming(() => now)
  timing.begin()
  now = 425
  timing.received(32, 1)
  now += 3
  timing.parsed(31)
  timing.rendered()
  expect(timing.snapshot()).toBeUndefined()
  timing.parsed(32)
  now += 11
  timing.rendered()
  expect(timing.snapshot()).toEqual({
    count: 1,
    median: { first: 425, parse: 3, paint: 11, total: 439 },
    p95: { first: 425, parse: 3, paint: 11, total: 439 },
    local: { median: 14, p95: 14 },
    jitter: null,
    trend: [{ first: 425, local: 14, total: 439 }],
  })
  timing.clear()
  expect(timing.snapshot()).toBeUndefined()
})
it('T138 excludes floods and stale samples and bounds the history', () => {
  let now = 5
  const timing = new InputTiming(() => now)
  for (const size of [60000, 0, 1]) {
    timing.begin()
    now += size === 1 ? 5100 : 1
    timing.received(size, size)
    timing.parsed(size)
    timing.rendered()
  }
  expect(timing.snapshot()).toBeUndefined()
  for (let i = 0; i < 100; i++) {
    timing.begin()
    now += i
    timing.received(i, 1)
    timing.parsed(i)
    timing.rendered()
  }
  expect(timing.snapshot()?.count).toBe(64)
  expect(timing.snapshot()?.p95.total).toBe(96)
})
it('T151 retains 64 numerical samples, measures jitter and local latency per sample', () => {
  let now = 0
  const timing = new InputTiming(() => now)
  for (const [network, local] of [
    [20, 10],
    [420, 5],
    [1080, 18],
    [30, 3],
  ]) {
    timing.begin()
    now += network
    timing.received(1, 1)
    now += 2
    timing.parsed(1)
    now += local - 2
    timing.rendered()
  }
  const report = timing.snapshot()!
  expect(report.local).toEqual({ median: 5, p95: 18 })
  expect(report.jitter).toBe(703.3)
  expect(report.trend.map((s) => s.first)).toEqual([20, 420, 1080, 30])
  expect(report.trend.map((s) => s.total)).toEqual([30, 425, 1098, 33])
  expect(Object.keys(report.trend[0]).sort()).toEqual(['first', 'local', 'total'])
  expect(timing.snapshot()).toBe(report)
  timing.clear()
  expect(timing.snapshot()).toBeUndefined()
})
