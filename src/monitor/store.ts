import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { Channel, invoke } from '@tauri-apps/api/core'
import { uid, useSessions, type Tab } from '../sessions/store'
import { endpoint } from '../ops/store'
import type { Id } from '../ipc'
import {
  addPoint,
  ALERT_LIMIT,
  defaultMonitorSettings,
  gap,
  MAX_MONITOR_TARGETS,
  MonitorAlerts,
  reading,
  validMonitorSettings,
  type Alert,
  type Inventory,
  type MonitorEvent,
  type MonitorSettings,
  type Point,
  type Snapshot,
} from './model'

export type MonitorPhase =
  'idle' | 'starting' | 'running' | 'pausing' | 'paused' | 'stopping' | 'stopped'
export type HostState = 'waiting' | 'online' | 'error' | 'offline'
export type Host = {
  id: Id
  name: string
  address: string
  state: HostState
  sample?: Snapshot
  latest?: Point
  inventory?: Inventory
  error: string
  detailError: string
  history: Point[]
}
export type AlertRecord = Alert & { id: string; name: string }

const errors: Record<string, string> = {
  targets: '请选择 1 至 50 个已连接的 SSH 标签。',
  invalid: '监控参数无效，请检查采样设置。',
  stale: '选中的连接已变化，请重新选择监控目标。',
  busy: '监控任务仍在运行或正在停止，请稍后重试。',
  locked: '应用已锁定，请解锁后手动启动监控。',
  timeout: '远端采样超时，下次按设定间隔重试。',
  exec: 'SSH 连接未接受监控命令。',
  unsupported: '系统采样不可用，请确认目标为支持 /proc 的 Linux 主机。',
  incomplete: '远端采样输出不完整。',
  limit: '远端采样输出超出大小限制。',
  closed: '监控目标连接已断开。',
}
export const monitorError = (reason: unknown) =>
  errors[String(reason)] ?? '无法完成监控操作，请重试。'

function online(tab: Tab) {
  return tab.target.type === 'ssh' && tab.phase === 'online' && !tab.dormant
}
function target(tab: Tab): Host {
  return {
    id: { tabId: tab.tabId, connectionId: tab.connectionId },
    name: tab.name,
    address: tab.target.type === 'ssh' ? endpoint(tab.target.profile) : '',
    state: 'waiting',
    error: '',
    detailError: '',
    history: [],
  }
}

export const useMonitor = defineStore('monitor', () => {
  const sessions = useSessions()
  const phase = ref<MonitorPhase>('idle')
  const run = ref('')
  const selected = ref<string[]>([])
  const hosts = ref<Host[]>([])
  const activeHost = ref('')
  const alerts = ref<AlertRecord[]>([])
  const unread = ref(0)
  const alertRevision = ref(0)
  const error = ref('')
  const archiveError = ref('')
  const settings = ref(defaultMonitorSettings())
  const previous = new Map<string, Snapshot>()
  const archivedMinute = new Map<string, number>()
  const intentional = new Set<string>()
  const engine = new MonitorAlerts()
  const running = computed(() => phase.value === 'starting' || phase.value === 'running')
  const busy = computed(() => ['starting', 'pausing', 'stopping'].includes(phase.value))
  const live = computed(() => sessions.tabs.filter(online))
  const chosen = computed(() =>
    live.value.filter((tab) => selected.value.includes(tab.connectionId)),
  )
  const current = computed(() =>
    hosts.value.find((host) => host.id.connectionId === activeHost.value),
  )

  function choose(ids: string[]) {
    if (running.value || busy.value) return
    const values = [...new Set(ids)]
    if (values.length > MAX_MONITOR_TARGETS) {
      error.value = errors.targets
      return
    }
    error.value = ''
    selected.value = values
  }

  function configure(value: MonitorSettings) {
    if (validMonitorSettings(value)) settings.value = { ...value }
  }

  function record(host: Host, received: Alert[], point?: Point) {
    const created = received.map((alert) => ({ ...alert, id: uid(), name: host.name }))
    if (created.length) {
      for (const alert of created) alerts.value.unshift(alert)
      if (alerts.value.length > ALERT_LIMIT) alerts.value.splice(ALERT_LIMIT)
      unread.value = Math.min(999, unread.value + received.length)
      alertRevision.value++
      if (settings.value.desktopAlert) void invoke('monitor_notice').catch(() => {})
    }
    const key = host.id.connectionId
    const minute = point ? Math.floor(point.time / 60_000) : undefined
    const newPoint = minute !== undefined && minute !== archivedMinute.get(key)
    if (newPoint) archivedMinute.set(key, minute)
    if ((!newPoint && !created.length) || !run.value) return
    const expected = run.value
    void invoke('monitor_archive_record', {
      run: expected,
      id: host.id,
      point: newPoint ? point : null,
      alerts: created.map(({ id, time, kind, subject, value, threshold }) => ({
        id,
        time,
        kind,
        subject,
        value,
        threshold,
      })),
    }).catch((reason) => {
      if (run.value !== expected || reason === 'stale' || reason === 'locked') return
      if (newPoint && archivedMinute.get(key) === minute) archivedMinute.delete(key)
      archiveError.value = '监控历史保存失败，请检查本地数据库。'
    })
  }

  function markRead() {
    unread.value = 0
  }
  function clearAlerts() {
    alerts.value = []
    markRead()
  }

  function end(expected: string) {
    if (run.value !== expected) return
    run.value = ''
    previous.clear()
    phase.value = phase.value === 'pausing' ? 'paused' : 'stopped'
  }

  function receive(event: MonitorEvent) {
    if (event.run !== run.value || !run.value) return
    if (event.type === 'ended') {
      end(event.run)
      return
    }
    if (!running.value) return
    const host = hosts.value.find(
      (host) => host.id.tabId === event.id.tabId && host.id.connectionId === event.id.connectionId,
    )
    if (!host || host.state === 'offline') return
    const key = host.id.connectionId
    const tab = sessions.tabs.find(
      (entry) => entry.tabId === event.id.tabId && entry.connectionId === key,
    )
    if ((event.type === 'sample' || event.type === 'details') && (!tab || !online(tab))) return
    switch (event.type) {
      case 'sample': {
        const ping = tab && online(tab) && !tab.missed ? tab.ping : undefined
        const point = reading(event.sample, previous.get(key), ping)
        host.sample = event.sample
        host.latest = point
        host.state = 'online'
        host.error = ''
        previous.set(key, event.sample)
        addPoint(host.history, point)
        record(
          host,
          engine.sample(key, point, event.sample.data, settings.value, performance.now()),
          point,
        )
        break
      }
      case 'details':
        host.inventory = event.inventory
        host.detailError = ''
        record(host, engine.inventory(key, event.inventory, settings.value, performance.now()))
        break
      case 'error':
        if (event.part === 'details') {
          host.detailError = monitorError(event.reason)
        } else {
          if (host.state !== 'error' && host.history.length) addPoint(host.history, gap(Date.now()))
          host.state = 'error'
          host.error = monitorError(event.reason)
          previous.delete(key)
        }
        break
      case 'offline':
        host.state = 'offline'
        host.error = errors.closed
        previous.delete(key)
        if (host.history.length) addPoint(host.history, gap(Date.now()))
        if (!intentional.delete(key))
          record(host, engine.disconnect(key, settings.value, performance.now(), Date.now()))
        break
    }
  }

  async function start(value: MonitorSettings) {
    if (running.value || busy.value) return
    if (!validMonitorSettings(value)) {
      error.value = errors.invalid
      return
    }
    if (!chosen.value.length || chosen.value.length > MAX_MONITOR_TARGETS) {
      error.value = errors.targets
      return
    }
    const resume = phase.value === 'paused'
    const old = new Map(hosts.value.map((host) => [host.id.connectionId, host]))
    const next = chosen.value.map((tab) => {
      const before = resume ? old.get(tab.connectionId) : undefined
      if (!before) return target(tab)
      if (before.history.length) addPoint(before.history, gap(Date.now()))
      return { ...before, state: 'waiting' as const, error: '', detailError: '' }
    })
    hosts.value = next
    if (!next.some((host) => host.id.connectionId === activeHost.value))
      activeHost.value = next[0].id.connectionId
    selected.value = next.map((host) => host.id.connectionId)
    configure(value)
    previous.clear()
    archivedMinute.clear()
    archiveError.value = ''
    intentional.clear()
    if (resume) engine.resetInventory()
    else engine.clear()
    error.value = ''
    const expected = uid()
    run.value = expected
    phase.value = 'starting'
    const channel = new Channel<MonitorEvent>(receive)
    try {
      await invoke('monitor_start', {
        run: expected,
        targets: next.map((host) => host.id),
        sampling: {
          interval: value.interval,
          detailInterval: value.detailInterval,
          concurrency: value.concurrency,
        },
        channel,
      })
      if (run.value === expected && phase.value === 'starting') phase.value = 'running'
    } catch (reason) {
      if (run.value !== expected) return
      error.value = monitorError(reason)
      end(expected)
    }
  }

  async function stop(pause = false) {
    if (phase.value === 'paused') {
      if (!pause) phase.value = 'stopped'
      return
    }
    if (!run.value || busy.value) return
    const expected = run.value
    phase.value = pause ? 'pausing' : 'stopping'
    error.value = ''
    try {
      await invoke('monitor_stop', { run: expected })
      end(expected)
    } catch (reason) {
      if (run.value === expected) {
        error.value = monitorError(reason)
        // The native scheduler may still be closing a channel. Its Ended
        // event will finish stopping; do not start a new overlapping run.
      }
    }
  }

  function resetOnLock() {
    const expected = run.value
    run.value = ''
    phase.value = 'idle'
    selected.value = []
    hosts.value = []
    activeHost.value = ''
    previous.clear()
    archivedMinute.clear()
    archiveError.value = ''
    intentional.clear()
    engine.clear()
    clearAlerts()
    error.value = ''
    if (expected) void invoke('monitor_stop', { run: expected }).catch(() => {})
  }

  function intentionalClose(id: Id) {
    if (running.value && hosts.value.some((host) => host.id.connectionId === id.connectionId))
      intentional.add(id.connectionId)
  }

  return {
    phase,
    selected,
    hosts,
    activeHost,
    current,
    alerts,
    unread,
    alertRevision,
    error,
    archiveError,
    settings,
    running,
    busy,
    live,
    chosen,
    choose,
    configure,
    start,
    stop,
    resetOnLock,
    intentionalClose,
    markRead,
    clearAlerts,
  }
})
