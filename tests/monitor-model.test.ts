import { describe, expect, it } from 'vitest'
import {
  addPoint,
  defaultMonitorSettings,
  gap,
  HISTORY_LIMIT,
  MonitorAlerts,
  partitionPercent,
  readMonitorSettings,
  reading,
  validMonitorSettings,
  type Base,
  type Inventory,
  type Point,
  type Snapshot,
} from '../src/monitor/model'
import { parsePreferences } from '../src/terminal/preferences'

const base: Base = {
  cpuTotal: 100,
  cpuIdle: 75,
  cpuCores: 4,
  memoryTotalKib: 1000,
  memoryAvailableKib: 250,
  swapTotalKib: 0,
  swapFreeKib: 0,
  load: [1, 0.5, 0.2],
  runnable: 2,
  tasks: 50,
  uptimeSeconds: 100,
  kernel: '6.8',
  os: 'Linux fixture',
  networks: { quality: 'ok', rows: [{ name: 'eth0', inputBytes: 4096, outputBytes: 512 }] },
  disks: { quality: 'ok', rows: [{ name: 'sda', inputBytes: 1024, outputBytes: 2048 }] },
  partitions: {
    quality: 'ok',
    rows: [{ device: '/dev/sda1', totalKib: 1000, usedKib: 400, availableKib: 500, mount: '/' }],
  },
}
const snap = (data: Base = base, time = 1000): Snapshot => ({
  atMs: 1700000000000 + time,
  tickMs: time,
  elapsedMs: 25,
  data,
})
const id = 'a'.repeat(64)
const inventory = (
  service = 'active',
  container = 'running',
  quality: 'ok' | 'partial' | 'unavailable' = 'ok',
): Inventory => ({
  atMs: 1700000000000,
  data: {
    processes: { quality: 'ok', rows: [] },
    ports: { quality: 'ok', rows: [] },
    services: {
      quality,
      rows:
        quality === 'unavailable'
          ? []
          : [
              {
                unit: 'orders.service',
                load: 'loaded',
                active: service,
                sub: service,
                description: 'fixture',
              },
            ],
    },
    containers: {
      quality,
      rows:
        quality === 'unavailable'
          ? []
          : [{ id, name: 'fixture', state: container, image: 'sample:1', status: container }],
    },
    containerStats: { quality: 'unavailable', rows: [] },
  },
})

describe('T193 monitoring resource model', () => {
  it('derives usage and rates from two real-time samples, with a gap during warmup', () => {
    const first = reading(snap(), undefined, 50)
    expect(first.cpu).toBeNull()
    expect(first.memory).toBe(75)
    expect(first.swap).toBeNull()
    expect(partitionPercent(base.partitions.rows[0])).toBeCloseTo(44.444)
    expect(first.latency).toBe(50)
    const second = reading(
      snap(
        {
          ...base,
          cpuTotal: 200,
          cpuIdle: 150,
          uptimeSeconds: 105,
          networks: {
            quality: 'ok',
            rows: [{ name: 'eth0', inputBytes: 9096, outputBytes: 1512 }],
          },
          disks: { quality: 'ok', rows: [{ name: 'sda', inputBytes: 11264, outputBytes: 4096 }] },
        },
        6000,
      ),
      snap(),
      60,
    )
    expect(second.cpu).toBe(25)
    expect(second.netReceive).toBe(1000)
    expect(second.netSend).toBe(200)
    expect(second.diskRead).toBe(2048)
    expect(second.diskWrite).toBeCloseTo(409.6)
  })
  it('does not show false rates across counter resets, device changes, reboot or incomplete sections', () => {
    const reset = reading(
      snap(
        {
          ...base,
          cpuTotal: 5,
          cpuIdle: 2,
          networks: { quality: 'ok', rows: [{ name: 'eth0', inputBytes: 3, outputBytes: 2 }] },
        },
        6000,
      ),
      snap(),
    )
    expect(reset.cpu).toBeNull()
    expect(reset.netReceive).toBeNull()
    const changed = reading(
      snap(
        {
          ...base,
          disks: { quality: 'partial', rows: base.disks.rows },
          networks: {
            quality: 'ok',
            rows: [{ name: 'eth1', inputBytes: 99999, outputBytes: 99999 }],
          },
        },
        6000,
      ),
      snap(),
    )
    expect(changed.diskRead).toBeNull()
    expect(changed.netSend).toBeNull()
    const reboot = reading(
      snap({ ...base, uptimeSeconds: 1, cpuTotal: 1000, cpuIdle: 750 }, 6000),
      snap(),
    )
    expect(reboot.cpu).toBeNull()
    expect(reboot.diskRead).toBeNull()
    expect(reading(snap(), snap()).cpu).toBeNull()
  })
  it('bounds history and keeps chronological order when wall time changes', () => {
    const history: Point[] = []
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) addPoint(history, gap(1000 - i))
    expect(history.length).toBe(HISTORY_LIMIT)
    expect(history.at(-1)?.time).toBeGreaterThan(history[0].time)
  })
})

describe('T195 monitoring alerts and settings', () => {
  it('validates legacy and current settings without persisting activation or targets', () => {
    expect(parsePreferences('{"uiTheme":"light"}').monitor).toEqual(defaultMonitorSettings())
    const input = {
      ...defaultMonitorSettings(),
      interval: 5,
      detailInterval: 15,
      concurrency: 4,
      cpuThreshold: 42,
      desktopAlert: true,
    }
    expect(validMonitorSettings(input)).toBe(true)
    expect(parsePreferences(JSON.stringify({ monitor: input })).monitor).toEqual(input)
    expect(validMonitorSettings({ ...input, interval: 1 })).toBe(false)
    expect(validMonitorSettings({ ...input, cpuThreshold: -1 })).toBe(false)
    expect(readMonitorSettings({ concurrency: 99, selected: ['private'], running: true })).toEqual(
      defaultMonitorSettings(),
    )
  })
  it('acts on enabled thresholds with per-target cooldown and suppresses unavailable values', () => {
    const alerts = new MonitorAlerts(),
      settings = {
        ...defaultMonitorSettings(),
        cpuThreshold: 80,
        memoryThreshold: 70,
        swapThreshold: 90,
        diskThreshold: 0,
        cooldown: 30,
      }
    const point = { ...reading(snap()), cpu: 95 }
    const first = alerts.sample('host-a', point, base, settings, 0)
    expect(first.map((a) => a.kind)).toEqual(['cpu', 'memory'])
    expect(alerts.sample('host-a', point, base, settings, 10000)).toEqual([])
    expect(alerts.sample('host-b', point, base, settings, 10000).length).toBe(2)
    expect(alerts.sample('host-a', point, base, settings, 31000).length).toBe(2)
    expect(alerts.disconnect('host-a', settings, 32000, point.time).length).toBe(1)
    expect(alerts.disconnect('host-a', settings, 33000, point.time)).toEqual([])
    expect(
      alerts.disconnect('host-b', { ...settings, disconnectAlert: false }, 33000, point.time),
    ).toEqual([])
  })
  it('alerts only on observed service and container transitions; incomplete inventories cannot imply disappearance', () => {
    const alerts = new MonitorAlerts(),
      settings = defaultMonitorSettings()
    expect(alerts.inventory('one', inventory(), settings, 0)).toEqual([])
    const missing = inventory('active', 'running', 'partial')
    missing.data.containers.rows = []
    missing.data.services.rows = []
    expect(alerts.inventory('one', missing, settings, 100)).toEqual([])
    expect(alerts.inventory('two', inventory(), settings, 100)).toEqual([])
    expect(
      alerts.inventory('two', inventory('active', 'running', 'unavailable'), settings, 200),
    ).toEqual([])
    expect(
      alerts.inventory('two', inventory('failed', 'exited'), settings, 300).map((a) => a.kind),
    ).toEqual(['service', 'container'])
    expect(alerts.inventory('two', inventory('failed', 'exited'), settings, 400)).toEqual([])
    expect(alerts.inventory('three', inventory('failed', 'exited'), settings, 500)).toEqual([])
    alerts.resetInventory()
    expect(alerts.inventory('two', inventory('failed', 'exited'), settings, 600)).toEqual([])
  })
})
