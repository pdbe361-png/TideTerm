import { describe, it, expect } from 'vitest'
import { AdaptivePrediction } from '../src/stability/adaptivePrediction'

describe('T142 per-connection prediction adaptation', () => {
  it('needs two slow or three fast echo observations and ignores invalid values', () => {
    const p = new AdaptivePrediction()
    p.reset()
    expect(p.sample(424)).toBe(false)
    expect(p.sample(1085)).toBe(true)
    expect(p.heartbeat(3)).toBe(true)
    expect(p.sample(60)).toBe(true)
    expect(p.sample(80)).toBe(true)
    for (const ms of [20, NaN, 40]) expect(p.sample(ms)).toBe(true)
    expect(p.sample(65)).toBe(false)
    expect(p.sample(70)).toBe(false)
    expect(p.sample(6000)).toBe(false)
    expect(p.sample(200)).toBe(false)
    expect(p.sample(150)).toBe(true)
  })
  it('uses a heartbeat at startup and clears old evidence on reconnect', () => {
    const p = new AdaptivePrediction()
    p.reset(418)
    expect(p.active).toBe(true)
    expect(p.sample(40)).toBe(true)
    expect(p.heartbeat(1)).toBe(true)
    p.reset()
    expect(p.active).toBe(false)
    expect(p.heartbeat(500)).toBe(true)
    p.reset(1)
    expect(p.active).toBe(false)
  })
})
