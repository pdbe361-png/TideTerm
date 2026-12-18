import type { Id } from '../ipc'

type PauseReason = 'user' | 'setting' | 'initial-limit'
export type RecoveryNotice = {
  state: 'scheduled' | 'waiting-network' | 'paused' | 'connecting'
  attempt: number
  due?: number
  pauseReason?: PauseReason
}
export type RecoveryRequest = Id & { attempts: number; established: boolean }
type Pending = RecoveryRequest & { due: number; paused?: 'user' | 'initial-limit' }

// A stable per-tab spread keeps simultaneous failures from retrying in lockstep.
export function retryDelay(attempts: number, tabId: string) {
  let hash = 0
  for (const ch of tabId) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0
  const base = Math.min(60000, 1000 * 2 ** Math.min(6, Math.max(0, attempts)))
  return Math.round(base * (0.85 + 0.15 * ((hash % 1000) / 999)))
}

export function recoveryLabel(notice: RecoveryNotice, now: number) {
  if (notice.state === 'waiting-network') return '等待网络恢复后重连'
  if (notice.state === 'connecting') return `正在自动重连 · 第 ${notice.attempt} 次`
  if (notice.state === 'paused') {
    if (notice.pauseReason === 'setting') return '自动重连已关闭'
    if (notice.pauseReason === 'initial-limit') return '首次连接多次失败，已暂停自动重连'
    return '已暂停自动重连'
  }
  return `${Math.max(0, Math.ceil(((notice.due ?? now) - now) / 1000))} 秒后重连 · 第 ${notice.attempt} 次`
}

// One retry timer per window. Network outages do not consume attempts; an SSH
// generation that already worked can keep recovering at a capped interval.
export class ReconnectQueue {
  private jobs = new Map<string, Pending>()
  private timer?: ReturnType<typeof setTimeout>
  private offline = false
  private enabled = true
  private nextStart = 0

  constructor(
    private notify: (id: Id, notice?: RecoveryNotice) => void,
    private retry: (id: Id, attempt: number) => void,
  ) {}

  private publish(job: Pending) {
    const attempt = job.attempts + 1
    if (job.paused || !this.enabled) {
      this.notify(job, { state: 'paused', attempt, pauseReason: job.paused || 'setting' })
    } else if (this.offline) {
      this.notify(job, { state: 'waiting-network', attempt })
    } else {
      this.notify(job, { state: 'scheduled', attempt, due: job.due })
    }
  }

  private earliest() {
    if (this.offline || !this.enabled) return
    let next: Pending | undefined
    for (const job of this.jobs.values()) {
      if (!job.paused && (!next || job.due < next.due)) next = job
    }
    return next
  }

  private arm() {
    clearTimeout(this.timer)
    this.timer = undefined
    const job = this.earliest()
    if (job)
      this.timer = setTimeout(
        () => this.dispatch(),
        Math.max(0, Math.max(this.nextStart, job.due) - Date.now()),
      )
  }

  private dispatch() {
    this.timer = undefined
    const job = this.earliest()
    const now = Date.now()
    if (!job || job.due > now || this.nextStart > now) {
      this.arm()
      return
    }
    this.jobs.delete(job.tabId)
    this.nextStart = now + 160
    const attempt = job.attempts + 1
    try {
      this.notify(job, { state: 'connecting', attempt })
      this.retry(job, attempt)
    } finally {
      this.arm()
    }
  }

  schedule(request: RecoveryRequest) {
    if (this.jobs.get(request.tabId)?.connectionId === request.connectionId) return
    const job: Pending = {
      ...request,
      due: Date.now() + retryDelay(request.attempts, request.tabId),
    }
    if (!request.established && request.attempts >= 3) job.paused = 'initial-limit'
    this.jobs.set(request.tabId, job)
    this.publish(job)
    this.arm()
  }

  cancel(tabId: string) {
    const job = this.jobs.get(tabId)
    if (job) {
      this.jobs.delete(tabId)
      this.notify(job)
      this.arm()
    }
  }

  pause(tabId: string) {
    const job = this.jobs.get(tabId)
    if (job) {
      job.paused = 'user'
      this.publish(job)
      this.arm()
    }
  }

  resume(tabId: string) {
    const job = this.jobs.get(tabId)
    if (!job || !this.enabled) return
    if (job.paused === 'initial-limit') job.attempts = 0
    job.paused = undefined
    job.due = Date.now()
    this.publish(job)
    this.arm()
  }

  setOffline(value: boolean) {
    if (value === this.offline) return
    this.offline = value
    this.wake()
  }

  setEnabled(value: boolean) {
    if (value === this.enabled) return
    this.enabled = value
    this.wake()
  }

  wake() {
    const now = Date.now()
    let slot = 0
    if (!this.offline && this.enabled) {
      this.nextStart = Math.min(this.nextStart, now + 160)
      for (const job of this.jobs.values()) {
        if (job.paused) continue
        const earliest = now + slot++ * 160
        job.due = Math.max(earliest, Math.min(job.due, earliest + 250))
      }
    }
    for (const job of this.jobs.values()) this.publish(job)
    this.arm()
  }

  retain(generations: ReadonlyMap<string, string>) {
    for (const job of this.jobs.values()) {
      if (generations.get(job.tabId) !== job.connectionId) this.jobs.delete(job.tabId)
    }
    this.arm()
  }

  dispose() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.jobs.clear()
  }
}
