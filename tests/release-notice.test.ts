import { expect, it, vi } from 'vitest'
import { ReleaseNotice } from '../src/stability/releaseNotice'

it('T253 retries errors with bounded delays, refreshes periodically and preserves the last confirmed badge', async () => {
  vi.useFakeTimers()
  const publish = vi.fn()
  const check = vi
    .fn()
    .mockRejectedValueOnce('network')
    .mockRejectedValueOnce('network')
    .mockRejectedValueOnce('network')
    .mockResolvedValueOnce({ available: true, version: '99.1.2' })
    .mockRejectedValueOnce('network')
    .mockResolvedValue({ available: false })
  const notice = new ReleaseNotice(check, publish)
  try {
    notice.configure(true, true)
    await vi.advanceTimersByTimeAsync(4999)
    expect(check).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(check).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(15000)
    expect(check).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(60000)
    expect(publish).toHaveBeenLastCalledWith('99.1.2')
    await vi.advanceTimersByTimeAsync(30 * 60000)
    expect(check).toHaveBeenCalledTimes(5)
    expect(publish).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(publish).toHaveBeenLastCalledWith('')
  } finally {
    notice.dispose()
    vi.useRealTimers()
  }
})

it('T253 pauses while offline, locked or closing, discards stale responses and never overlaps checks', async () => {
  vi.useFakeTimers()
  let finish!: (update: { available: boolean; version: string }) => void
  const publish = vi.fn()
  const check = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          finish = done
        }),
    )
    .mockResolvedValue({ available: true, version: '99.1.3' })
  const notice = new ReleaseNotice(check, publish)
  try {
    notice.configure(true, false)
    await vi.advanceTimersByTimeAsync(10000)
    expect(check).not.toHaveBeenCalled()
    notice.configure(true, true)
    notice.configure(true, false)
    notice.configure(true, true)
    expect(check).toHaveBeenCalledTimes(1)
    finish({ available: true, version: 'stale' })
    await vi.advanceTimersByTimeAsync(1)
    expect(check).toHaveBeenCalledTimes(2)
    expect(publish.mock.calls).toEqual([['99.1.3']])
    notice.configure(false, true)
    expect(publish).toHaveBeenLastCalledWith('')
    await vi.advanceTimersByTimeAsync(60 * 60000)
    expect(check).toHaveBeenCalledTimes(2)
    notice.configure(true, true)
    notice.dispose()
    await vi.advanceTimersByTimeAsync(60 * 60000)
    expect(check).toHaveBeenCalledTimes(3)
    expect(publish.mock.calls).toEqual([['99.1.3'], ['']])
  } finally {
    notice.dispose()
    vi.useRealTimers()
  }
})

it('T253 limits repeated failures to three quick retries before the periodic interval', async () => {
  vi.useFakeTimers()
  const check = vi.fn().mockRejectedValue('network')
  const notice = new ReleaseNotice(check, vi.fn())
  try {
    notice.configure(true, true)
    await vi.advanceTimersByTimeAsync(80_000)
    expect(check).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(29 * 60_000)
    expect(check).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(check).toHaveBeenCalledTimes(5)
  } finally {
    notice.dispose()
    vi.useRealTimers()
  }
})
