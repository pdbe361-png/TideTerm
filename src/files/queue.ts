import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { Channel, invoke } from '@tauri-apps/api/core'
import type { Id } from '../ipc'
import { uid, useSessions, type Tab } from '../sessions/store'
import { fmt } from './browser'

export const transferLimit = ref(0)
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
  status: 'waiting' | 'running' | 'done' | 'failed' | 'cancelled' | 'conflict' | 'paused'
  done: number
  total: number
  error: string
  part?: string
  checkpoint?: { bytes: number }
  continuing?: boolean
  limit?: number
  recovery?: string
}
type Issue = { code: string; part?: string; resume?: Transfer['checkpoint'] }
export type Recovery = {
  ready: boolean
  job: Job & { resume?: { bytes: number; source: { size: number } } }
  key: string
  version: string
}
export type FileQueue = { rows: Transfer[]; paused: boolean; endpoint: string }
export const MAX_JOBS = 1500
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
  limit: '单批最多 1500 项，最多 32 层目录，请拆分后重试',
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
}
export const describe = (code: string) => errors[code] || '传输中断'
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
        ])
      : ''
  if (tab.fileQueue?.endpoint !== endpoint) tab.fileQueue = { rows: [], paused: false, endpoint }
  const state = tab.fileQueue
  const rows = state.rows
  const current = computed(() => rows.find((t) => t.status === 'running'))
  const conflict = computed(() => rows.find((t) => t.status === 'conflict'))
  const pending = computed(() => rows.filter((t) => t.status === 'waiting').length)
  const completed = computed(() => rows.filter((t) => t.status === 'done').length)
  const message = ref('')
  let disposed = false,
    busy = false,
    attempt = '',
    pausing = false
  const valid = () => !disposed && tab.phase === 'online' && tab.connectionId === id.connectionId
  let saving = Promise.resolve()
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
    if (jobs.some((job) => ((job.upload && tab.target.type === 'ssh' && tab.target.readOnly) || (job.relay && sessions.tabs.some((t) => t.connectionId === job.relay!.to.connectionId && t.target.type === 'ssh' && t.target.readOnly))))) {
      message.value = '当前连接或传输目标已启用只读保护'
      return false
    }
    if (rows.length + jobs.length > MAX_JOBS) {
      message.value = '队列最多容纳 ' + MAX_JOBS + ' 项，请清理记录或分批传输'
      return false
    }
    const group = uid()
    const added = jobs.map((job, index): Transfer => ({
      key: uid(),
      job: { ...job, batch: { group, index, count: jobs.length } },
      status: 'waiting',
      done: 0,
      total: job.size || 0,
      error: '',
    }))
    rows.push(...added)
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
    void saving.then(() => drain())
    return true
  }
  async function run(t: Transfer, overwrite: boolean) {
    const token = uid()
    attempt = token
    pausing = false
    tab.transfer = token
    t.limit = transferLimit.value
    t.status = 'running'
    t.done = 0
    t.error = ''
    message.value = ''
    const progress = new Channel<{ done: number; total: number }>((p) => {
      if (attempt !== token || t.status !== 'running') return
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
      t.status = 'done'
      t.done = t.total
      t.part = undefined
      t.checkpoint = undefined
      t.continuing = false
      message.value =
        (t.job.relay ? '跨服务器传输完成 · ' : t.job.upload ? '上传完成 · ' : '下载完成 · ') +
        fmt(t.total)
    } catch (error) {
      const { code, part, resume }: Issue =
        typeof error === 'object' && error ? (error as Issue) : { code: String(error) }
      if (code === 'exists' && valid()) {
        t.status = 'conflict'
        return
      }
      if (!valid() || ['closed', 'stale', 'sftp', 'peerClosed'].includes(code))
        state.paused = !!pending.value || state.paused
      if (part || !t.continuing) {
        t.part = part
        t.checkpoint = resume
      }
      if (['partial', 'changed', 'unsafe', 'special', 'length', 'syncChanged'].includes(code))
        t.checkpoint = undefined
      if (resume || !t.checkpoint) t.recovery = undefined
      t.continuing = false
      const paused = pausing && code === 'cancel' && !!t.checkpoint
      t.status = paused ? 'paused' : code === 'cancel' ? 'cancelled' : 'failed'
      t.error = paused ? '已暂停 · ' + fmt(t.checkpoint!.bytes) : describe(code)
      message.value = t.error + (t.part ? ' · 临时文件 ' + t.part : '')
      if (!paused && code === 'cancel') await forget([t.key])
      if (!paused && (t.part || disposed)) report(tab.name + ' · ' + message.value)
    } finally {
      if (tab.transfer === token) tab.transfer = undefined
      attempt = ''
    }
  }
  async function drain(selected?: Transfer, overwrite = false) {
    if (busy || !valid() || current.value || conflict.value) return
    busy = true
    let touched = false
    try {
      while (valid() && !conflict.value && (!state.paused || selected)) {
        await saving
        if (!valid() || (!selected && state.paused)) break
        const next = selected ?? rows.find((t) => t.status === 'waiting')
        if (!next || (selected?.status && selected.status !== 'waiting')) break
        await run(next, overwrite)
        selected = undefined
        overwrite = false
        if (next.status === 'done') touched = true
      }
    } finally {
      busy = false
      if (touched && valid()) await refresh()
    }
  }
  function answer(yes: boolean) {
    const t = conflict.value
    if (!valid() || !t) return
    t.status = yes ? 'waiting' : 'cancelled'
    if (!yes) {
      t.error = '已跳过同名文件'
      void forget([t.key])
    }
    void drain(yes ? t : undefined, yes)
  }
  function toggle() {
    state.paused = !state.paused
    if (!state.paused) {
      message.value = ''
      void drain()
    }
  }
  function retry(t: Transfer, resume = false) {
    if (!valid() || !rows.includes(t) || !['failed', 'cancelled', 'paused'].includes(t.status))
      return
    if (resume && !t.checkpoint) return
    if (!resume) {
      t.checkpoint = undefined
      t.recovery = undefined
    }
    t.continuing = resume
    t.status = 'waiting'
    t.error = ''
    void drain(t)
  }
  function cancel(t: Transfer, pause = false) {
    if (t.status === 'waiting' || t.status === 'paused') {
      t.status = 'cancelled'
      t.error = '已取消'
      void saving.then(() => forget([t.key]))
    } else if (t.status === 'running' && attempt) {
      pausing = pause
      void invoke('cancel_transfer', { id, attempt }).catch(() => {})
    }
  }
  function recover(records: Recovery[]) {
    if (
      !valid() ||
      !records.length ||
      rows.length + records.length > MAX_JOBS ||
      busy ||
      current.value ||
      conflict.value ||
      records.some((r) => !r.ready || rows.some((t) => t.key === r.key))
    )
      return false
    const added = records.map(({ key, job: { resume, ...job }, version }): Transfer => ({
      key,
      job,
      status: 'waiting',
      done: resume?.bytes ?? 0,
      total: resume?.source.size ?? job.size ?? 0,
      error: '',
      checkpoint: resume,
      recovery: version,
      continuing: true,
    }))
    rows.push(...added)
    if (records.length === 1) void drain(rows[rows.length - 1])
    else void drain()
    return true
  }
  function retryBatch(group: string) {
    if (!valid()) return
    const failed = rows.filter((t) => t.job.batch?.group === group && t.status === 'failed')
    if (!failed.length) return
    for (const t of failed) {
      t.continuing = !!t.checkpoint || !!t.recovery
      t.status = 'waiting'
      t.error = ''
    }
    void drain()
  }
  function clear() {
    const ended = rows.filter((t) => ['failed', 'cancelled', 'done'].includes(t.status))
    const remove = new Set(ended)
    rows.splice(0, rows.length, ...rows.filter((t) => !remove.has(t)))
    message.value = ''
    void saving.then(() => forget(ended.filter((t) => t.status !== 'done').map((t) => t.key)))
  }
  onBeforeUnmount(() => {
    disposed = true
    if (current.value) cancel(current.value)
    if (conflict.value) conflict.value.status = 'waiting'
    if (pending.value) state.paused = true
  })
  return reactive({
    state,
    rows,
    current,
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
    retryBatch,
    clear,
  })
}
export type Transfers = ReturnType<typeof useTransfers>
