import { afterEach, expect, it, vi } from 'vitest'
import {
  ReconnectQueue,
  retryDelay,
  recoveryLabel,
  type RecoveryRequest,
} from '../src/stability/reconnect'
const job = (tabId: string, attempts = 0, established = true): RecoveryRequest => ({
  tabId,
  connectionId: tabId + '-generation',
  attempts,
  established,
})
afterEach(() => vi.useRealTimers())

it('T161 long network outages consume no attempts and wake only pending generations, staggered', () => {
  vi.useFakeTimers()
  const notify = vi.fn(),
    retry = vi.fn()
  const queue = new ReconnectQueue(notify, retry)
  queue.setOffline(true)
  for (const id of ['a', 'b', 'c']) queue.schedule(job(id, 7))
  vi.advanceTimersByTime(30 * 60 * 1000)
  expect(retry).not.toHaveBeenCalled()
  expect(notify.mock.calls.at(-1)?.[1]).toMatchObject({ state: 'waiting-network', attempt: 8 })
  queue.retain(
    new Map([
      ['a', 'a-generation'],
      ['c', 'c-generation'],
    ]),
  )
  queue.setOffline(false)
  vi.advanceTimersByTime(1)
  expect(retry.mock.calls.map(([id]) => id.tabId)).toEqual(['a'])
  vi.advanceTimersByTime(400)
  expect(retry.mock.calls.map(([id]) => id.tabId)).toEqual(['a', 'c'])
  expect(retry.mock.calls.every(([, attempt]) => attempt === 8)).toBe(true)
  queue.dispose()
})

it('T161 bounded staggered backoff keeps recovering previously online SSH without the old three-attempt limit', () => {
  vi.useFakeTimers()
  const notify = vi.fn(),
    retry = vi.fn()
  const queue = new ReconnectQueue(notify, retry)
  for (let attempt = 0; attempt < 10; attempt++) {
    queue.schedule({ ...job('stable', attempt), connectionId: 'generation-' + attempt })
    vi.advanceTimersByTime(retryDelay(attempt, 'stable'))
    expect(retry.mock.calls.at(-1)?.[1]).toBe(attempt + 1)
  }
  expect(retryDelay(100, 'stable')).toBeLessThanOrEqual(60000)
  expect(retryDelay(100, 'stable')).toBeGreaterThanOrEqual(51000)
  expect(retryDelay(2, 'stable')).toBeGreaterThan(retryDelay(1, 'stable'))
  queue.dispose()
})

it('T161 manual pause, initial failure limit, explicit resume and settings are respected', () => {
  vi.useFakeTimers()
  const notify = vi.fn(),
    retry = vi.fn()
  const queue = new ReconnectQueue(notify, retry)
  queue.schedule(job('initial', 3, false))
  expect(notify.mock.calls.at(-1)?.[1]).toMatchObject({
    state: 'paused',
    pauseReason: 'initial-limit',
  })
  vi.advanceTimersByTime(120000)
  expect(retry).not.toHaveBeenCalled()
  queue.resume('initial')
  vi.advanceTimersByTime(1)
  expect(retry.mock.calls.at(-1)?.[1]).toBe(1)
  queue.schedule(job('paused'))
  queue.pause('paused')
  queue.setOffline(true)
  queue.setOffline(false)
  vi.advanceTimersByTime(120000)
  expect(retry).toHaveBeenCalledTimes(1)
  queue.cancel('paused')
  queue.setEnabled(false)
  queue.schedule(job('disabled'))
  expect(notify.mock.calls.at(-1)?.[1]).toMatchObject({ state: 'paused', pauseReason: 'setting' })
  vi.advanceTimersByTime(120000)
  expect(retry).toHaveBeenCalledTimes(1)
  queue.setEnabled(true)
  vi.advanceTimersByTime(1000)
  expect(retry.mock.calls.at(-1)?.[0].tabId).toBe('disabled')
  expect(recoveryLabel({ state: 'waiting-network', attempt: 1 }, 0)).toBe('等待网络恢复后重连')
  queue.dispose()
})
