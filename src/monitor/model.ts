import type { Id } from '../ipc'

export type Quality = 'ok' | 'partial' | 'unavailable'
export type Rows<T> = { quality: Quality; rows: T[] }
export type Counter = { name: string; inputBytes: number; outputBytes: number }
export type Partition = {
  device: string
  totalKib: number
  usedKib: number
  availableKib: number
  mount: string
}
export type Base = {
  cpuTotal: number
  cpuIdle: number
  cpuCores: number
  memoryTotalKib: number
  memoryAvailableKib: number
  swapTotalKib: number
  swapFreeKib: number
  load: [number, number, number]
  runnable: number
  tasks: number
  uptimeSeconds: number
  kernel: string | null
  os: string | null
  networks: Rows<Counter>
  disks: Rows<Counter>
  partitions: Rows<Partition>
}
export type Snapshot = { atMs: number; tickMs: number; elapsedMs: number; data: Base }
export type Process = {
  pid: number
  user: string
  state: string
  cpuPercent: number
  memoryPercent: number
  rssKib: number
  command: string
}
export type Port = { protocol: string; state: string; address: string }
export type Container = { id: string; name: string; state: string; image: string; status: string }
export type ContainerStat = {
  id: string
  cpu: string
  memory: string
  memoryPercent: string
  network: string
  diskIo: string
  pids: string
}
export type Service = {
  unit: string
  load: string
  active: string
  sub: string
  description: string
}
export type Inventory = {
  atMs: number
  data: {
    processes: Rows<Process>
    ports: Rows<Port>
    containers: Rows<Container>
    containerStats: Rows<ContainerStat>
    services: Rows<Service>
  }
}
export type MonitorEvent = { run: string } & (
  | { type: 'sample'; id: Id; sample: Snapshot }
  | { type: 'details'; id: Id; inventory: Inventory }
  | { type: 'error'; id: Id; part: 'base' | 'details'; reason: string }
  | { type: 'offline'; id: Id }
  | { type: 'ended'; reason: 'stopped' | 'offline' }
)

export const intervalChoices = [5, 10, 15, 30, 60] as const
export const detailChoices = [15, 30, 60, 120] as const
export const concurrencyChoices = [1, 2, 3, 4] as const
export const cooldownChoices = [30, 60, 120, 300, 600] as const
export const MAX_MONITOR_TARGETS = 50
export const HISTORY_LIMIT = 120
export const ALERT_LIMIT = 200

export type MonitorSettings = {
  interval: number
  detailInterval: number
  concurrency: number
  cpuThreshold: number
  memoryThreshold: number
  swapThreshold: number
  diskThreshold: number
  latencyThreshold: number
  loadThreshold: number
  diskIoThreshold: number
  networkThreshold: number
  disconnectAlert: boolean
  serviceAlert: boolean
  containerAlert: boolean
  desktopAlert: boolean
  cooldown: number
}

export function defaultMonitorSettings(): MonitorSettings {
  return {
    interval: 10,
    detailInterval: 30,
    concurrency: 2,
    cpuThreshold: 90,
    memoryThreshold: 90,
    swapThreshold: 90,
    diskThreshold: 90,
    latencyThreshold: 1000,
    loadThreshold: 0,
    diskIoThreshold: 0,
    networkThreshold: 0,
    disconnectAlert: true,
    serviceAlert: true,
    containerAlert: true,
    desktopAlert: false,
    cooldown: 120,
  }
}
const selections = {
  interval: intervalChoices,
  detailInterval: detailChoices,
  concurrency: concurrencyChoices,
  cooldown: cooldownChoices,
} as const
export const thresholdLimits = {
  cpuThreshold: 100,
  memoryThreshold: 100,
  swapThreshold: 100,
  diskThreshold: 100,
  latencyThreshold: 60000,
  loadThreshold: 10000,
  diskIoThreshold: 100000,
  networkThreshold: 100000,
} as const
const toggles = ['disconnectAlert', 'serviceAlert', 'containerAlert', 'desktopAlert'] as const

export function readMonitorSettings(raw: unknown): MonitorSettings {
  const next = defaultMonitorSettings()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return next
  const input = raw as Record<string, unknown>
  for (const key of Object.keys(selections) as (keyof typeof selections)[]) {
    const value = input[key]
    if (typeof value === 'number' && (selections[key] as readonly number[]).includes(value))
      next[key] = value
  }
  for (const key of Object.keys(thresholdLimits) as (keyof typeof thresholdLimits)[]) {
    const value = input[key]
    if (
      typeof value === 'number' &&
      Number.isInteger(value) &&
      value >= 0 &&
      value <= thresholdLimits[key]
    )
      next[key] = value
  }
  for (const key of toggles) if (typeof input[key] === 'boolean') next[key] = input[key]
  return next
}

export function validMonitorSettings(settings: MonitorSettings) {
  const checked = readMonitorSettings(settings)
  return (Object.keys(checked) as (keyof MonitorSettings)[]).every(
    (key) => settings[key] === checked[key],
  )
}

export type Point = {
  time: number
  cpu: number | null
  memory: number | null
  swap: number | null
  disk: number | null
  load: number | null
  diskRead: number | null
  diskWrite: number | null
  netReceive: number | null
  netSend: number | null
  latency: number | null
}
export type Metric = Exclude<keyof Point, 'time'>
export function gap(time: number): Point {
  return {
    time,
    cpu: null,
    memory: null,
    swap: null,
    disk: null,
    load: null,
    diskRead: null,
    diskWrite: null,
    netReceive: null,
    netSend: null,
    latency: null,
  }
}

function percentage(used: number, total: number): number | null {
  return Number.isFinite(used) && Number.isFinite(total) && total > 0 && used >= 0 && used <= total
    ? Math.max(0, Math.min(100, (used / total) * 100))
    : null
}

export function partitionPercent(partition: Partition) {
  // df reserves blocks for the filesystem and the privileged user.
  return percentage(partition.usedKib, partition.usedKib + partition.availableKib)
}

export function worstPartition(partitions: Rows<Partition>) {
  let worst: { mount: string; percent: number } | undefined
  for (const partition of partitions.rows) {
    const percent = partitionPercent(partition)
    if (percent !== null && (!worst || percent > worst.percent))
      worst = { mount: partition.mount, percent }
  }
  return worst
}

function rates(
  current: Rows<Counter>,
  previous: Rows<Counter>,
  dt: number,
): [number | null, number | null] {
  if (
    current.quality !== 'ok' ||
    previous.quality !== 'ok' ||
    dt <= 0 ||
    current.rows.length !== previous.rows.length
  )
    return [null, null]
  const old = new Map(previous.rows.map((row) => [row.name, row]))
  let input = 0,
    output = 0
  for (const row of current.rows) {
    const before = old.get(row.name)
    if (!before || row.inputBytes < before.inputBytes || row.outputBytes < before.outputBytes)
      return [null, null]
    input += row.inputBytes - before.inputBytes
    output += row.outputBytes - before.outputBytes
  }
  return Number.isFinite(input) && Number.isFinite(output)
    ? [input / dt, output / dt]
    : [null, null]
}

export function reading(sample: Snapshot, previous?: Snapshot, latency?: number): Point {
  const base = sample.data
  const point = gap(sample.atMs)
  point.memory = percentage(base.memoryTotalKib - base.memoryAvailableKib, base.memoryTotalKib)
  point.swap = percentage(base.swapTotalKib - base.swapFreeKib, base.swapTotalKib)
  point.disk = worstPartition(base.partitions)?.percent ?? null
  point.load = base.load[0] ?? null
  point.latency =
    typeof latency === 'number' && Number.isFinite(latency) && latency >= 0 ? latency : null
  if (
    !previous ||
    sample.tickMs <= previous.tickMs ||
    base.uptimeSeconds < previous.data.uptimeSeconds
  )
    return point
  const dt = (sample.tickMs - previous.tickMs) / 1000
  const before = previous.data
  const total = base.cpuTotal - before.cpuTotal
  const idle = base.cpuIdle - before.cpuIdle
  if (total > 0 && idle >= 0 && idle <= total) point.cpu = percentage(total - idle, total)
  ;[point.diskRead, point.diskWrite] = rates(base.disks, before.disks, dt)
  ;[point.netReceive, point.netSend] = rates(base.networks, before.networks, dt)
  return point
}

export function addPoint(history: Point[], point: Point) {
  // A sleeping or adjusted Windows clock must not make a graph run backward.
  const previous = history.at(-1)
  if (previous && point.time <= previous.time) point = { ...point, time: previous.time + 1 }
  history.push(point)
  if (history.length > HISTORY_LIMIT) history.splice(0, history.length - HISTORY_LIMIT)
}

export type ResourceAlert =
  'cpu' | 'memory' | 'swap' | 'disk' | 'load' | 'latency' | 'diskIo' | 'network'
export type Alert = {
  kind: ResourceAlert | 'disconnect' | 'service' | 'container'
  host: string
  time: number
  subject?: string
  value?: number
  threshold?: number
}

type InventoryState = Pick<Inventory['data'], 'services' | 'containers'>
function transitions<T>(
  prior: Rows<T> | undefined,
  current: Rows<T>,
  key: (row: T) => string,
  name: (row: T) => string,
  running: (row: T) => boolean,
  stopped: (row: T) => boolean,
) {
  if (!prior || prior.quality === 'unavailable' || current.quality === 'unavailable') return []
  const now = new Map(current.rows.map((row) => [key(row), row]))
  const complete = prior.quality === 'ok' && current.quality === 'ok'
  const ended: { key: string; name: string }[] = []
  for (const row of prior.rows) {
    if (!running(row)) continue
    const next = now.get(key(row))
    if ((next && stopped(next)) || (!next && complete))
      ended.push({ key: key(row), name: name(row) })
  }
  return ended
}

export class MonitorAlerts {
  private sent = new Map<string, number>()
  private inventories = new Map<string, InventoryState>()

  resetInventory() {
    this.inventories.clear()
  }
  clear() {
    this.sent.clear()
    this.inventories.clear()
  }

  private offer(
    key: string,
    alert: Alert,
    settings: MonitorSettings,
    now: number,
    result: Alert[],
  ) {
    const last = this.sent.get(key)
    if (last !== undefined && now - last < settings.cooldown * 1000) return
    this.sent.set(key, now)
    // Retain one cooldown per observed identity. Bound the state even if
    // temporary containers or service instances constantly change names.
    if (this.sent.size > 16384) {
      for (const [id, time] of this.sent) {
        if (now - time >= settings.cooldown * 1000) this.sent.delete(id)
      }
      while (this.sent.size > 16384) this.sent.delete(this.sent.keys().next().value!)
    }
    result.push(alert)
  }

  sample(host: string, point: Point, base: Base, settings: MonitorSettings, now: number): Alert[] {
    const result: Alert[] = []
    const io =
      point.diskRead === null || point.diskWrite === null
        ? null
        : (point.diskRead + point.diskWrite) / 1048576
    const network =
      point.netReceive === null || point.netSend === null
        ? null
        : (point.netReceive + point.netSend) / 1048576
    const values: [ResourceAlert, number | null, number, string?][] = [
      ['cpu', point.cpu, settings.cpuThreshold],
      ['memory', point.memory, settings.memoryThreshold],
      ['swap', point.swap, settings.swapThreshold],
      ['disk', point.disk, settings.diskThreshold, worstPartition(base.partitions)?.mount],
      ['load', point.load, settings.loadThreshold],
      ['latency', point.latency, settings.latencyThreshold],
      ['diskIo', io, settings.diskIoThreshold],
      ['network', network, settings.networkThreshold],
    ]
    for (const [kind, value, threshold, subject] of values) {
      if (threshold > 0 && value !== null && value >= threshold)
        this.offer(
          host + ':' + kind,
          { host, kind, subject, time: point.time, value, threshold },
          settings,
          now,
          result,
        )
    }
    return result
  }

  inventory(host: string, inventory: Inventory, settings: MonitorSettings, now: number): Alert[] {
    const previous = this.inventories.get(host)
    const current = inventory.data
    const result: Alert[] = []
    if (settings.serviceAlert) {
      for (const ended of transitions(
        previous?.services,
        current.services,
        (row) => row.unit,
        (row) => row.unit,
        (row) => row.active === 'active',
        (row) => ['inactive', 'failed', 'deactivating'].includes(row.active),
      )) {
        this.offer(
          host + ':service:' + ended.key,
          { host, kind: 'service', subject: ended.name, time: inventory.atMs },
          settings,
          now,
          result,
        )
      }
    }
    if (settings.containerAlert) {
      for (const ended of transitions(
        previous?.containers,
        current.containers,
        (row) => row.id,
        (row) => row.name,
        (row) => row.state === 'running',
        (row) => ['exited', 'dead', 'removing', 'restarting'].includes(row.state),
      )) {
        this.offer(
          host + ':container:' + ended.key,
          { host, kind: 'container', subject: ended.name, time: inventory.atMs },
          settings,
          now,
          result,
        )
      }
    }
    // Missing tools and permission errors do not erase the last known inventory.
    this.inventories.set(host, {
      services:
        current.services.quality === 'unavailable' && previous
          ? previous.services
          : current.services,
      containers:
        current.containers.quality === 'unavailable' && previous
          ? previous.containers
          : current.containers,
    })
    return result
  }

  disconnect(host: string, settings: MonitorSettings, now: number, time: number): Alert[] {
    const result: Alert[] = []
    if (settings.disconnectAlert)
      this.offer(host + ':disconnect', { host, kind: 'disconnect', time }, settings, now, result)
    return result
  }
}

export function formatPercent(value: number | null | undefined) {
  return value == null ? '—' : value.toFixed(1) + '%'
}
export function formatRate(value: number | null | undefined) {
  if (value == null) return '—'
  if (value >= 1073741824) return (value / 1073741824).toFixed(1) + ' GiB/s'
  if (value >= 1048576) return (value / 1048576).toFixed(1) + ' MiB/s'
  return (value / 1024).toFixed(1) + ' KiB/s'
}
export function formatSize(kib: number | null | undefined) {
  if (kib == null) return '—'
  const units = ['KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  let value = kib,
    i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i++
  }
  return value.toFixed(i > 0 ? 1 : 0) + ' ' + units[i]
}
