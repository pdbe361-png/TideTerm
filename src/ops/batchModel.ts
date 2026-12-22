import { profileBlocked, type Id, type Profile } from '../ipc'
import { identity } from '../sessions/catalog'
import type { Tab } from '../sessions/store'

export const maxBatchTargets = 100
export type Parameter = {
  name: string
  label: string
  kind: 'text' | 'integer' | 'choice' | 'boolean' | 'secret'
  default: string
  choices: string[]
  required: boolean
}
export type TaskTemplate = { mode: 'command' | 'script'; body: string; parameters: Parameter[] }
export type TargetSet = { kind: 'targets'; members: string[] }
export type TemplateSet = { kind: 'template'; template: TaskTemplate }
export type BatchCatalog<T extends TargetSet | TemplateSet = TargetSet | TemplateSet> = {
  id: string
  name: string
  rev: number
  detail: T
}
export type Filters = {
  project: string
  group: string
  environment: string
  tag: string
  query: string
}
export type Binding = { profileId: string; id: Id }
export type Schedule = {
  concurrency: number
  batchSize: number
  timeoutSeconds: number
  stopOnFailure: boolean
}
export type TemplateRef = { id: string; rev: number }
export type TargetInfo = {
  profileId: string
  connectionId: string
  name: string
  endpoint: string
  environment: string
  group: string
  authentication: string
  fingerprint: string
  proxy?: string | null
  jump?: string | null
  jumpFingerprint?: string | null
  hops?: { endpoint: string; fingerprint: string; proxy?: string | null }[]
}
export type Review = {
  token: string
  name: string
  schedule: Schedule
  targets: { target: TargetInfo; script: string }[]
}
export type RowPhase =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'notStarted'
  | 'unknown'
  | 'cancelled'
  | 'skipped'
export type Row = {
  target: TargetInfo
  phase: RowPhase
  startedAt: number | null
  finishedAt: number | null
  elapsedMs: number
  exitCode: number | null
  reason: string
  truncated: boolean
  hasSecret: boolean
}
export type Run = {
  run: string
  name: string
  template: TaskTemplate
  source: TemplateRef | null
  schedule: Schedule
  startedAt: number
  endedAt: number | null
  paused: boolean
  stopReason: string
  rows: Row[]
  historyError?: boolean
  keepOutput?: boolean
}
export type ResultOutput = { stdout: string; stderr: string }
export const defaultTemplate = (): TaskTemplate => ({ mode: 'command', body: '', parameters: [] })
export const defaultSchedule = (): Schedule => ({
  concurrency: 3,
  batchSize: 10,
  timeoutSeconds: 120,
  stopOnFailure: true,
})
export const phases: Record<RowPhase, string> = {
  pending: '等待执行',
  running: '正在执行',
  succeeded: '执行成功',
  failed: '执行失败',
  notStarted: '未发送命令',
  unknown: '远端状态未知',
  cancelled: '已取消',
  skipped: '已跳过',
}
export const reasons: Record<string, string> = {
  stale: '目标或模板已变化',
  closed: '连接已断开',
  readOnly: '只读连接',
  busy: '已有执行任务',
  timeout: '执行超时',
  exec: '通道执行异常',
  execRefused: '远端拒绝请求',
  cancelled: '用户取消',
  cancelledPending: '等待项已取消',
  failureStop: '失败后停止排队',
  noExitStatus: '缺少退出码',
  worker: '执行线程异常',
  locked: '应用已锁定',
  windowClosed: '窗口退出',
  reload: '窗口重载',
  exit: '非零退出码',
}
export const batchError = (error: unknown) =>
  (
    ({
      invalid: '目标、参数或调度设置不符合要求。',
      parameter: '请填写有效的运行参数。',
      stale: '目标、模板或预览已变化，请重新核对。',
      readOnly: '只读连接无法运行批量命令。',
      busy: '当前有批量任务正在执行。',
      closed: '目标连接已断开。',
      retry: '重试目标或身份不符合原任务，请核对远端状态。',
      storage: '本机存储暂不可用。',
      locked: '应用已锁定。',
    }) as Record<string, string>
  )[String(error)] ?? '批量操作未完成，请重试。'
export const profileTags = (profile: Profile) =>
  (profile.meta?.tags ?? '').split(/[\s,，;；]+/u).filter(Boolean)

export function filterTargets(profiles: Profile[], filters: Filters, members?: string[]) {
  const query = filters.query.trim().toLowerCase()
  return profiles.filter(
    (p) =>
      (!members || members.includes(p.id)) &&
      (!filters.group ||
        (filters.group === '@ungrouped'
          ? !p.group
          : p.group === filters.group || p.group.startsWith(filters.group + '/'))) &&
      (!filters.environment ||
        (filters.environment === '@none' ? !p.meta?.env : p.meta?.env === filters.environment)) &&
      (!filters.tag || profileTags(p).includes(filters.tag)) &&
      (!query ||
        [p.name, p.group, p.host, p.user, p.meta?.tags, p.meta?.note, p.meta?.owner]
          .join(' ')
          .toLowerCase()
          .includes(query)),
  )
}

export function eligibleConnections(profile: Profile, tabs: Tab[]) {
  if (profileBlocked(profile)) return []
  return tabs.filter(
    (tab) =>
      tab.target.type === 'ssh' &&
      tab.phase === 'online' &&
      !tab.dormant &&
      !tab.masked &&
      !tab.target.readOnly &&
      !tab.temporary &&
      tab.target.profile.id === profile.id &&
      identity(tab.target.profile) === identity(profile) &&
      tab.target.profile.auth === profile.auth &&
      tab.target.profile.keyPath === profile.keyPath &&
      !profileBlocked(tab.target.profile) &&
      (tab.target.profile.meta?.env ?? '') === (profile.meta?.env ?? ''),
  )
}

export function addTargets(selected: string[], matching: string[]) {
  const result = [...new Set([...selected, ...matching])]
  return result.length <= maxBatchTargets ? result : undefined
}
