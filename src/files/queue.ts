import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { Channel, invoke } from '@tauri-apps/api/core'
import type { Id } from '../ipc'
import { uid, useSessions, type Tab } from '../sessions/store'
import { fmt } from './browser'

export type TransferPreferences = {
  perSession: number
  window: number
  taskRate: number
  totalRate: number
  uploadRate: number
  downloadRate: number
  adaptive: boolean
  autoResume: boolean
}
export const transferPreferences = ref<TransferPreferences>({
  perSession: 3,
  window: 4,
  taskRate: 0,
  totalRate: 0,
  uploadRate: 0,
  downloadRate: 0,
  adaptive: false,
  autoResume: false,
})
let preferencesLoaded = false
let preferencesRequest: Promise<void> | undefined
export function loadTransferPreferences() {
  if (preferencesLoaded) return Promise.resolve()
  if (!preferencesRequest)
    preferencesRequest = invoke<TransferPreferences>('transfer_preferences')
      .then((saved) => {
        transferPreferences.value = saved
        preferencesLoaded = true
      })
      .catch(() => {})
      .finally(() => {
        preferencesRequest = undefined
      })
  return preferencesRequest
}
export async function saveTransferPreferences(preferences: TransferPreferences) {
  await loadTransferPreferences()
  transferPreferences.value = await invoke<TransferPreferences>('save_transfer_preferences', {
    preferences,
  })
}
export const transferLimit = computed(() => transferPreferences.value.taskRate)
export type Job = {
  batch?: { group: string; index: number; count: number }
  relay?: { to: Id; dest: string; label: string; expected: unknown }
  upload: boolean
  local: string
  remote: string
  dir?: boolean
  size?: number
}
export type Transfer = {
  key: string
  job: Job
  status: 'waiting' | 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'conflict' | 'paused'
  done: number
  total: number
  error: string
  part?: string
  checkpoint?: { bytes: number }
  continuing?: boolean
  limit?: number
  recovery?: string
  attempt?: string
  speed?: number
  average?: number
  rateAt?: number
  interrupted?: boolean
  priority?: boolean
}
type Issue = { code: string; part?: string; resume?: Transfer['checkpoint'] }
export type Recovery = {
  ready: boolean
  job: Job & { resume?: { bytes: number; source: { size: number } } }
  key: string
  version: string
}
export type FileQueue = {
  rows: Transfer[]
  paused: boolean
  endpoint: string
  resumeAfterReconnect?: boolean
  interruptedGeneration?: string
  counts?: Record<Transfer['status'], number>
  activeKeys?: string[]
}
export const MAX_JOBS = 12000
const errors: Record<string, string> = {
  readOnly: '当前连接已启用只读保护',
  peerClosed: '目标会话已断开，请重新登录原会话后重试',
  sftp: 'SFTP 连接已中断',
  transfer: '读写中断，请核对连接与文件权限',
  storage: '本机恢复记录不可用，请重新核对',
  write: '无法创建临时文件，请核对目录权限',
  peerExists: '目标服务器已有同名文件，未覆盖',
  syncChanged: '同步预览已过期，请重新比较目录',
  syncLimit: '两侧合计超过 4 GiB，请选择更小的目录',
  limit: '单批最多 12000 项，最多 32 层目录，请拆分后重试',
  duplicate: '本批包含重名目标，未加入队列，请分别传输',
  cancel: '已取消',
  partial: '临时文件缺失或校验失败，请从头重试',
  noReplace: '此服务器不支持原子替换，原文件已保留。请更换文件名。',
  local: '无法访问本地文件',
  remote: '无法访问远程文件',
  path: '请使用有效的完整路径',
  special: '不支持链接或特殊文件',
  length: '文件长度不符',
  closed: '连接已关闭',
  stale: '连接已变化',
  timeout: '连接超时',
  stalled: '文件传输长时间无进展，已停止此任务',
  busy: '此连接仍有任务在退出',
  rename: '无法发布文件，请检查目标和权限',
  changed: '源文件已变化，请重新选择',
  unsafe: '目录或名称不安全，已停止传输',
  parentFailed: '上级目录未完成，请重试本批任务',
}
export const describe = (code: string) => errors[code] || '传输中断'
export const isActiveTransfer = (row: Transfer) =>
  row.status === 'running' || row.status === 'queued'
export function currentSpeed(row: Transfer, now = Date.now()) {
  return row.status === 'running' && now - (row.rateAt ?? 0) < 2500 ? (row.speed ?? 0) : 0
}
export function remainingSeconds(row: Transfer, now = Date.now()) {
  const speed = currentSpeed(row, now)
  return speed > 0 && row.total > row.done ? Math.ceil((row.total - row.done) / speed) : undefined
}
export function formatEta(seconds: number) {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = seconds % 60
  return hours ? `${hours}h ${minutes}m` : minutes ? `${minutes}m ${rest}s` : `${rest}s`
}

function destination(row: Transfer) {
  return (
    row.job.relay?.dest ??
    (row.job.upload ? row.job.remote : row.job.local.replace(/\\/g, '/').toUpperCase())
  )
}
function directoryKey(row: Transfer, path: string) {
  return `${row.job.batch?.group ?? ''}\0${path}`
}
export function useTransfers(
  tab: Tab,
  id: Id,
  report: (text: string) => void,
  refresh: () => Promise<void>,
) {
  const sessions = useSessions()
  const endpoint =
    tab.target.type === 'ssh'
      ? JSON.stringify([
          tab.target.profile.host,
          tab.target.profile.user,
          tab.target.profile.port,
          tab.target.profile.jumpId,
          ...(tab.target.profile.proxy
            ? [
                tab.target.profile.proxy.kind,
                tab.target.profile.proxy.host,
                tab.target.profile.proxy.port,
                tab.target.profile.proxy.user,
              ]
            : []),
        ])
      : ''
  if (tab.fileQueue?.endpoint !== endpoint) tab.fileQueue = { rows: [], paused: false, endpoint }
  const state = tab.fileQueue
  const rows = state.rows
  const rowByKey = new Map(rows.map((row) => [row.key, row]))
  const waitingRows = new Map(
    rows.filter((row) => row.status === 'waiting').map((row) => [row.key, row]),
  )
  const priorityRows = new Map(
    rows.filter((row) => row.status === 'waiting' && row.priority).map((row) => [row.key, row]),
  )
  const directories = new Map(
    rows.filter((row) => row.job.dir).map((row) => [directoryKey(row, destination(row)), row]),
  )
  if (!state.counts) {
    const initial = {
      waiting: 0,
      queued: 0,
      running: 0,
      done: 0,
      failed: 0,
      cancelled: 0,
      conflict: 0,
      paused: 0,
    }
    for (const row of rows) initial[row.status]++
    state.counts = initial
  }
  state.activeKeys ??= rows.filter(isActiveTransfer).map((row) => row.key)
  const counts = state.counts
  const activeKeys = state.activeKeys
  const active = computed(() =>
    activeKeys.flatMap((key) => {
      const row = rowByKey.get(key)
      return row ? [row] : []
    }),
  )
  const current = computed(() => active.value[0])
  const conflict = computed(() =>
    counts.conflict ? rows.find((t) => t.status === 'conflict') : undefined,
  )
  const pending = computed(() => counts.waiting)
  const completed = computed(() => counts.done)
  const message = ref('')
  type Attempt = { token: string; intent?: 'pause' | 'cancel' | 'defer' | 'disconnect' }
  const attempts = new Map<string, Attempt>()
  const forced = new Map<string, boolean>()
  let disposed = false,
    dispatching = false,
    requested = false,
    refreshTimer: ReturnType<typeof setTimeout> | undefined,
    resuming = false
  const valid = () => !disposed && tab.phase === 'online' && tab.connectionId === id.connectionId
  let saving = Promise.resolve()
  function setStatus(row: Transfer, status: Transfer['status']) {
    const previous = row.status
    if (previous === status) return
    const wasActive = isActiveTransfer(row)
    counts[previous]--
    counts[status]++
    row.status = status
    if (previous === 'waiting') {
      waitingRows.delete(row.key)
      priorityRows.delete(row.key)
      row.priority = undefined
    }
    if (status === 'waiting') waitingRows.set(row.key, row)
    if (wasActive && !isActiveTransfer(row)) {
      const index = activeKeys.indexOf(row.key)
      if (index >= 0) activeKeys.splice(index, 1)
    } else if (!wasActive && isActiveTransfer(row)) activeKeys.push(row.key)
  }
  function addRows(added: Transfer[]) {
    const offset = rows.length
    rows.push(...added)
    const inserted = rows.slice(offset)
    for (const row of inserted) {
      rowByKey.set(row.key, row)
      counts[row.status]++
      if (row.status === 'waiting') waitingRows.set(row.key, row)
      if (row.job.dir) directories.set(directoryKey(row, destination(row)), row)
    }
    return inserted
  }
  function scheduleRefresh() {
    if (!valid()) return
    const more = active.value.length > 0 || (pending.value > 0 && !state.paused)
    if (refreshTimer && more) return
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(
      () => {
        refreshTimer = undefined
        if (valid()) void refresh().catch(() => {})
      },
      more ? 2000 : 100,
    )
  }
  function updateTab() {
    if (tab.connectionId === id.connectionId) tab.transfer = attempts.values().next().value?.token
  }
  function markInterrupted() {
    if (!state.paused) {
      state.resumeAfterReconnect = true
      state.interruptedGeneration = id.connectionId
    }
    state.paused = true
    if (state.resumeAfterReconnect)
      for (const row of rows)
        if (['waiting', 'queued', 'running'].includes(row.status)) row.interrupted = true
  }
  async function forget(keys: string[]) {
    if (!keys.length || tab.temporary) return
    try {
      await invoke('forget_files', { id, keys })
    } catch {
      message.value = '部分续传记录未能清理'
    }
  }
  function enqueue(jobs: Job[]) {
    if (!valid() || !jobs.length) return false
    if (
      jobs.some(
        (job) =>
          (job.upload && tab.target.type === 'ssh' && tab.target.readOnly) ||
          (job.relay &&
            sessions.tabs.some(
              (t) =>
                t.connectionId === job.relay!.to.connectionId &&
                t.target.type === 'ssh' &&
                t.target.readOnly,
            )),
      )
    ) {
      message.value = '当前连接或传输目标已启用只读保护'
      return false
    }
    if (rows.length + jobs.length > MAX_JOBS) {
      message.value = '队列最多容纳 ' + MAX_JOBS + ' 项，请清理记录或分批传输'
      return false
    }
    const group = uid()
    const added = addRows(
      jobs.map((job, index): Transfer => ({
        key: uid(),
        job: { ...job, batch: { group, index, count: jobs.length } },
        status: 'waiting',
        done: 0,
        total: job.size || 0,
        error: '',
      })),
    )
    message.value = state.paused ? '已加入暂停的队列' : ''
    if (!tab.temporary) {
      saving = saving.then(async () => {
        try {
          const saved = await invoke<Job[]>('queue_files', {
            id,
            items: added.map(({ key, job }) => ({ key, job: { ...job, overwrite: false } })),
          })
          added.forEach((v, i) => {
            v.job = saved[i]
          })
          await forget(added.filter((t) => t.status === 'cancelled').map((t) => t.key))
        } catch {
          report(tab.name + ' · 本批无法保存待执行项，仅保留在当前窗口。请检查会话与文件。')
        }
      })
    }
    void drain()
    return true
  }
  async function run(t: Transfer, overwrite: boolean) {
    const token = uid()
    const attempt: Attempt = { token }
    attempts.set(t.key, attempt)
    t.attempt = token
    updateTab()
    t.limit = transferLimit.value
    setStatus(t, 'queued')
    t.done = t.continuing ? (t.checkpoint?.bytes ?? t.done) : 0
    t.error = ''
    t.speed = 0
    t.average = 0
    t.rateAt = undefined
    message.value = ''
    let start = 0,
      initialBytes = t.done,
      lastAt = 0,
      lastBytes = t.done
    const progress = new Channel<{ done: number; total: number; started: boolean }>((p) => {
      if (t.attempt !== token || !isActiveTransfer(t)) return
      if (!p.started) return
      const now = Date.now()
      if (t.status === 'queued') {
        setStatus(t, 'running')
        start = lastAt = now
        initialBytes = lastBytes = p.done
      } else if (now - lastAt >= 80) {
        const rate = (Math.max(0, p.done - lastBytes) * 1000) / (now - lastAt)
        t.speed = t.speed ? t.speed * 0.4 + rate * 0.6 : rate
        t.rateAt = now
        lastAt = now
        lastBytes = p.done
      }
      if (now > start) t.average = (Math.max(0, p.done - initialBytes) * 1000) / (now - start)
      t.done = p.done
      t.total = p.total
    })
    try {
      await invoke('transfer', {
        id,
        attempt: token,
        options: {
          rate: t.limit,
          key: t.key,
          recovery: t.continuing ? t.recovery : null,
          peers: t.job.relay
            ? sessions.tabs
                .filter((s) => s.phase === 'online' && s.target.type === 'ssh')
                .map(({ tabId, connectionId }) => ({ tabId, connectionId }))
            : undefined,
        },
        job: { ...t.job, overwrite, resume: t.continuing ? t.checkpoint : null },
        progress,
      })
      if (t.attempt !== token) return
      setStatus(t, 'done')
      t.done = t.total
      if (start)
        t.average = (Math.max(0, t.done - initialBytes) * 1000) / Math.max(1, Date.now() - start)
      t.part = undefined
      t.checkpoint = undefined
      t.continuing = false
      t.interrupted = false
      message.value =
        (t.job.relay ? '跨服务器传输完成 · ' : t.job.upload ? '上传完成 · ' : '下载完成 · ') +
        fmt(t.total)
      scheduleRefresh()
    } catch (error) {
      if (t.attempt !== token) return
      const { code, part, resume }: Issue =
        typeof error === 'object' && error ? (error as Issue) : { code: String(error) }
      if (code === 'exists' && valid()) {
        setStatus(t, 'conflict')
        return
      }
      const connectionLost = !valid() || ['closed', 'stale', 'sftp', 'peerClosed'].includes(code)
      if (connectionLost) markInterrupted()
      if (part || !t.continuing) {
        t.part = part
        t.checkpoint = resume
      }
      if (['partial', 'changed', 'unsafe', 'special', 'length', 'syncChanged'].includes(code))
        t.checkpoint = undefined
      if (resume || !t.checkpoint) t.recovery = undefined
      const interrupted =
        (connectionLost || attempt.intent === 'disconnect') && attempt.intent !== 'cancel'
      const deferred = attempt.intent === 'defer' && code === 'cancel' && valid()
      const paused = attempt.intent === 'pause' && code === 'cancel'
      t.continuing = deferred && (!!t.checkpoint || !!t.recovery)
      t.interrupted =
        !paused &&
        !deferred &&
        attempt.intent !== 'cancel' &&
        (interrupted || ['transfer', 'stalled', 'timeout'].includes(code))
      setStatus(
        t,
        deferred
          ? 'waiting'
          : paused || (interrupted && code === 'cancel')
            ? 'paused'
            : code === 'cancel'
              ? 'cancelled'
              : 'failed',
      )
      t.error = paused
        ? '已暂停' + (t.checkpoint ? ' · ' + fmt(t.checkpoint.bytes) : '')
        : deferred
          ? ''
          : describe(code)
      message.value = t.error + (t.part ? ' · 临时文件 ' + t.part : '')
      if (!paused && !deferred && !interrupted && code === 'cancel') await forget([t.key])
      if (!paused && !deferred && (t.part || disposed)) report(tab.name + ' · ' + message.value)
    } finally {
      if (attempts.get(t.key)?.token === token) attempts.delete(t.key)
      if (t.attempt === token) t.attempt = undefined
      updateTab()
      if (valid()) void drain()
    }
  }
  function nextTask() {
    const normal = !state.paused && !conflict.value
    function ready(row: Transfer, parentsFirst = false): Transfer | undefined {
      if (row.status !== 'waiting') return
      const path = destination(row)
      let ancestor = path.slice(0, path.lastIndexOf('/'))
      let blocked = false
      let prerequisite = row
      while (ancestor) {
        const parent = directories.get(directoryKey(row, ancestor))
        if (!parent) break
        if (parent.status === 'failed' || parent.status === 'cancelled') {
          setStatus(row, 'failed')
          row.error = describe('parentFailed')
          forced.delete(row.key)
          return
        }
        blocked ||= parent.status !== 'done'
        if (parent.status === 'waiting') prerequisite = parent
        ancestor = ancestor.slice(0, ancestor.lastIndexOf('/'))
      }
      if (!blocked) return row
      // A prioritized file must still wait for its own directory chain.
      if (parentsFirst && prerequisite !== row) return ready(prerequisite)
    }
    for (const key of forced.keys()) {
      const row = waitingRows.get(key)
      const next = row && ready(row)
      if (next) return next
    }
    if (normal) {
      for (const row of priorityRows.values()) {
        const next = ready(row, true)
        if (next) return next
      }
      for (const row of waitingRows.values()) if (ready(row)) return row
    }
    return undefined
  }
  function setPriority(row: Transfer, enabled: boolean) {
    if (row.status !== 'waiting') return
    row.priority = enabled || undefined
    if (enabled) priorityRows.set(row.key, row)
    else priorityRows.delete(row.key)
  }
  function prioritize(row: Transfer) {
    const current = rowByKey.get(row.key)
    if (!valid() || !current) return
    setPriority(current, !current.priority)
    void drain()
  }
  function prioritizeBatch(group: string, enabled: boolean) {
    if (!valid()) return
    for (const row of batchRows(group)) setPriority(row, enabled)
    void drain()
  }
  async function drain(selected?: Transfer, overwrite = false) {
    if (selected) forced.set(selected.key, overwrite)
    requested = true
    if (dispatching || !valid()) return
    dispatching = true
    try {
      await loadTransferPreferences()
      do {
        requested = false
        const prepared = saving
        await prepared
        if (!valid()) break
        if (prepared !== saving) {
          requested = true
          continue
        }
        while (valid() && active.value.length < transferPreferences.value.perSession) {
          const next = nextTask()
          if (!next) break
          const replace = forced.get(next.key) ?? false
          forced.delete(next.key)
          void run(next, replace)
        }
      } while (requested)
    } finally {
      dispatching = false
      if (requested && valid()) void drain()
    }
  }
  function answer(yes: boolean) {
    const t = conflict.value
    if (!valid() || !t) return
    setStatus(t, yes ? 'waiting' : 'cancelled')
    if (!yes) {
      t.error = '已跳过同名文件'
      void forget([t.key])
    }
    void drain(yes ? t : undefined, yes)
  }
  function toggle() {
    state.paused = !state.paused
    state.resumeAfterReconnect = false
    if (state.paused) {
      for (const row of active.value) if (row.status === 'queued') stopAttempt(row, 'defer')
    }
    if (!state.paused) {
      message.value = ''
      void drain()
    }
  }
  function retry(t: Transfer, resume = false) {
    if (!valid() || !rows.includes(t) || !['failed', 'cancelled', 'paused'].includes(t.status))
      return
    if (resume && !t.checkpoint && !t.recovery) return
    if (!resume) {
      t.checkpoint = undefined
      t.recovery = undefined
    }
    t.continuing = resume
    t.interrupted = false
    setStatus(t, 'waiting')
    t.error = ''
    void drain(t)
  }
  function cancel(t: Transfer, pause = false) {
    forced.delete(t.key)
    if (isActiveTransfer(t)) stopAttempt(t, pause ? 'pause' : 'cancel')
    else if (['waiting', 'paused', 'conflict'].includes(t.status)) {
      setStatus(t, pause ? 'paused' : 'cancelled')
      t.error = pause ? '已暂停' : '已取消'
      t.interrupted = false
      if (!pause) void saving.then(() => forget([t.key]))
      void drain()
    }
  }
  function stopAttempt(t: Transfer, intent: NonNullable<Attempt['intent']>) {
    const attempt = attempts.get(t.key)
    if (!attempt) return
    attempt.intent = intent
    void invoke('cancel_transfer', { id, attempt: attempt.token }).catch(() => {})
  }
  function recover(records: Recovery[]) {
    if (
      !valid() ||
      !records.length ||
      rows.length + records.length > MAX_JOBS ||
      current.value ||
      conflict.value ||
      records.some((r) => !r.ready || rowByKey.has(r.key))
    )
      return false
    const added = addRows(
      records.map(({ key, job: { resume, ...job }, version }): Transfer => ({
        key,
        job,
        status: 'waiting',
        done: resume?.bytes ?? 0,
        total: resume?.source.size ?? job.size ?? 0,
        error: '',
        checkpoint: resume,
        recovery: version,
        continuing: true,
      })),
    )
    for (const row of added) forced.set(row.key, false)
    void drain()
    return true
  }
  function retryBatch(group: string) {
    if (!valid()) return
    const failed = rows.filter((t) => t.job.batch?.group === group && t.status === 'failed')
    if (!failed.length) return
    for (const t of failed) {
      t.continuing = !!t.checkpoint || !!t.recovery
      t.interrupted = false
      setStatus(t, 'waiting')
      t.error = ''
    }
    void drain()
  }
  function batchRows(group: string) {
    return rows.filter((row) => (row.job.batch?.group ?? row.key) === group)
  }
  function pauseBatch(group: string) {
    for (const row of batchRows(group))
      if (row.status === 'waiting' || isActiveTransfer(row)) cancel(row, true)
  }
  function resumeBatch(group: string) {
    for (const row of batchRows(group))
      if (row.status === 'paused') {
        row.continuing = !!row.checkpoint || !!row.recovery
        setStatus(row, 'waiting')
        row.error = ''
        row.interrupted = false
        forced.set(row.key, false)
      }
    void drain()
  }
  function cancelBatch(group: string) {
    const keys: string[] = []
    for (const row of batchRows(group)) {
      forced.delete(row.key)
      if (isActiveTransfer(row)) stopAttempt(row, 'cancel')
      else if (['waiting', 'paused', 'conflict'].includes(row.status)) {
        setStatus(row, 'cancelled')
        row.error = '已取消'
        row.interrupted = false
        keys.push(row.key)
      }
    }
    void saving.then(() => forget(keys))
    void drain()
  }
  async function resumeInterrupted() {
    if (
      !valid() ||
      resuming ||
      active.value.length ||
      !state.resumeAfterReconnect ||
      state.interruptedGeneration === id.connectionId ||
      tab.temporary
    )
      return
    await loadTransferPreferences()
    if (!transferPreferences.value.autoResume || !valid() || resuming || active.value.length) return
    resuming = true
    try {
      const result = await invoke<{ rows: Recovery[] }>('interrupted_files', {
        id,
        peers: sessions.tabs
          .filter((t) => t.phase === 'online' && t.target.type === 'ssh')
          .map(({ tabId, connectionId }) => ({ tabId, connectionId })),
      })
      if (
        !valid() ||
        !state.resumeAfterReconnect ||
        state.interruptedGeneration === id.connectionId
      )
        return
      const records = new Map(result.rows.filter((row) => row.ready).map((row) => [row.key, row]))
      let restored = 0
      for (const row of rows) {
        const record = records.get(row.key)
        if (!row.interrupted || !record || isActiveTransfer(row)) continue
        const { resume, ...job } = record.job
        row.job = job
        row.checkpoint = resume
        row.recovery = record.version
        row.continuing = true
        row.done = resume?.bytes ?? 0
        setStatus(row, 'waiting')
        row.error = ''
        row.interrupted = false
        forced.set(row.key, false)
        restored++
      }
      state.resumeAfterReconnect = false
      state.interruptedGeneration = undefined
      if (restored) {
        if (!rows.some((row) => row.interrupted)) state.paused = false
        message.value = '已核对并恢复中断的队列'
        void drain()
      }
    } catch {
      message.value = '无法自动核对中断队列，请手动恢复'
    } finally {
      resuming = false
    }
  }
  function clear() {
    const ended = rows.filter((t) => ['failed', 'cancelled', 'done'].includes(t.status))
    const remove = new Set(ended)
    for (const row of ended) {
      counts[row.status]--
      rowByKey.delete(row.key)
      forced.delete(row.key)
      priorityRows.delete(row.key)
      if (row.job.dir) directories.delete(directoryKey(row, destination(row)))
    }
    rows.splice(0, rows.length, ...rows.filter((t) => !remove.has(t)))
    message.value = ''
    void saving.then(() => forget(ended.filter((t) => t.status !== 'done').map((t) => t.key)))
  }
  onBeforeUnmount(() => {
    disposed = true
    if (active.value.length || pending.value || rows.some((row) => row.interrupted))
      markInterrupted()
    for (const row of active.value) stopAttempt(row, 'disconnect')
    clearTimeout(refreshTimer)
    for (const row of rows) if (row.status === 'conflict') setStatus(row, 'waiting')
    if (pending.value) state.paused = true
  })
  watch(
    () => transferPreferences.value.perSession,
    () => void drain(),
  )
  watch(
    () => active.value.length,
    () => {
      if (!active.value.length) void resumeInterrupted()
    },
  )
  void resumeInterrupted()
  return reactive({
    state,
    rows,
    current,
    active,
    pending,
    completed,
    conflict,
    message,
    enqueue,
    recover,
    cancel,
    answer,
    toggle,
    retry,
    prioritize,
    prioritizeBatch,
    retryBatch,
    pauseBatch,
    resumeBatch,
    cancelBatch,
    clear,
  })
}
export type Transfers = ReturnType<typeof useTransfers>
