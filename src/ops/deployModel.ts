import type { Parameter, RowPhase, Schedule, TargetInfo, TemplateRef } from './batchModel'
import { defaultSchedule, reasons as batchReasons } from './batchModel'
import { uid } from '../sessions/store'

export type ScriptStep = {
  name: string
  beforePublish: boolean
  confirmBefore: boolean
  body: string
  timeoutSeconds: number
}
export type Check =
  | { kind: 'http'; url: string; status: number }
  | { kind: 'port'; port: number }
  | { kind: 'process' | 'docker'; name: string }
  | { kind: 'service'; unit: string }
export type Health = {
  check: Check
  timeoutSeconds: number
  attempts: number
  intervalSeconds: number
}
export type Template = {
  id: string
  rev: number
  name: string
  members: string[]
  environment: string
  directory: string
  artifactName: string
  newFileMode: number
  parameters: Parameter[]
  preflight: {
    minFreeMib: number
    service: string
    port: { port: number; listening: boolean } | null
  }
  steps: ScriptStep[]
  schedule: Schedule
  approveEachBatch: boolean
  approvePublish: boolean
  health: Health[]
  rollback: {
    restoreArtifact: boolean
    removeNewArtifact: boolean
    script: string
    timeoutSeconds: number
    checkHealth: boolean
  }
}
export type Revision = TemplateRef & { name: string; createdAt: number }
export type StageKind =
  | 'preflight'
  | 'approval'
  | 'script'
  | 'upload'
  | 'verify'
  | 'backup'
  | 'publish'
  | 'health'
  | 'rollbackPreflight'
  | 'rollbackArtifact'
  | 'rollbackScript'
export type Stage = {
  kind: StageKind
  name: string
  index: number | null
  timeoutSeconds: number
  everyBatch: boolean
}
export type Paths = {
  directory: string
  destination: string | null
  upload: string | null
  backup: string | null
}
export type Artifact = { name: string; bytes: number; sha256: string }
export type Review = {
  token: string
  template: TemplateRef
  name: string
  release: string
  stages: Stage[]
  artifact: Artifact | null
  rollback: boolean
  parent: string | null
  targets: {
    target: TargetInfo
    paths: Paths
    scripts: { index: number; name: string; body: string }[]
    recovery: Recovery | null
  }[]
}
export type Proof = {
  bytes: number
  sha256: string
  mode: number
  uid: number | null
  gid: number | null
  modified: number | null
}
export type Recovery = {
  action: 'restore' | 'remove' | 'scriptOnly'
  current: Proof | null
  original: Proof | null
  backup: Proof | null
  unknownChecked: boolean
}
export const recoveryLabels: Record<Recovery['action'], string> = {
  restore: '核验备份并恢复原发布文件',
  remove: '移除本次新增的发布文件',
  scriptOnly: '执行已配置的回滚脚本',
}
export type StepResult = {
  phase: RowPhase
  reason: string
  detail: string
  startedAt: number | null
  finishedAt: number | null
  exitCode: number | null
  output: { stdout: string; stderr: string } | null
  attempts: number
  truncated: boolean
}
export type DeployRow = {
  target: TargetInfo
  paths: Paths
  phase: RowPhase
  wave: number
  reason: string
  steps: StepResult[]
  recovery: Recovery | null
  facts: {
    preflight: boolean
    freeBytes: number | null
    requiredBytes: number | null
    original: Proof | null
    uploaded: Proof | null
    backupComplete: boolean
    backup: Proof | null
    published: Proof | null
    removed: boolean
  }
}
export type Counts = {
  succeeded: number
  failed: number
  unknown: number
  running: number
  incomplete: number
}
export type Snapshot = {
  header: {
    run: string
    parent: string | null
    template: Template
    release: string
    artifact: Artifact | null
    stages: Stage[]
    targetCount: number
    startedAt: number
    updatedAt: number
    sequence: number
    endedAt: number | null
    wave: number
    totalWaves: number
    paused: boolean
    gate: { id: string; wave: number; stage: number; targets: string[] } | null
    stopReason: string
    counts: Counts
  }
  rows: DeployRow[]
}
export type HistorySummary = {
  run: string
  parent: string | null
  name: string
  rev: number
  release: string
  startedAt: number
  endedAt: number | null
  targetCount: number
  targets: TargetInfo[]
  counts: Counts
  stopReason: string
}
export const resultReasons: Record<string, string> = {
  failureStop: '失败后停止派发后续步骤',
  cancelledPending: '已停止后续步骤',
  cancelled: '用户取消',
  closed: 'SSH 连接已断开',
  windowClosed: '窗口已关闭',
  locked: '应用锁定',
  reload: '窗口重新加载',
  interrupted: '上次进程中断，请核对远端状态',
  system: '目标不是受支持的 Linux 系统',
  path: '部署目录不存在、不是规范路径或包含链接',
  permission: '部署目录不可写入或访问',
  disk: '无法确认可用空间或磁盘空间不足',
  service: '预检要求的服务状态不满足',
  port: '预检要求的端口状态不满足',
  preflightProtocol: '预检响应无法验证',
  owner: '无法验证文件所有者或分组',
  hash: '发布文件 SHA-256 不一致',
  verify: '文件内容或属性验证失败',
  backupChanged: '远端备份已变化',
  changed: '远端文件已变化',
  exists: '远端临时文件已存在',
  missing: '远端文件或备份不存在',
  special: '文件类型、权限或大小不受支持',
  noReplace: '服务器不支持原子覆盖',
  health: '健康检查未通过',
  timeout: '步骤超时',
  stale: '会话身份或执行计划已变化',
  readOnly: '只读连接',
  storage: '部署记录写入失败',
  worker: '部署任务异常终止',
  noPreviousFile: '首次发布，没有原文件',
  approved: '人工确认通过',
  automatic: '按模板规则继续',
  removed: '已核验新增文件移除',
  notApplicable: '按所选回滚范围跳过文件操作',
  rollbackPolicy: '原部署模板的回滚配置不允许此操作',
  noRollback: '该目标没有可核验的回滚操作',
  checkUnknown: '请先核对远端状态未知的目标',
  read: '远端文件读取失败',
  write: '远端文件写入失败',
  mode: '文件权限设置失败',
  rename: '远端重命名响应异常',
}
export const resultReason = (reason: string) =>
  resultReasons[reason] ?? batchReasons[reason] ?? reason

export const blankTemplate = (): Template => ({
  id: uid(),
  rev: 0,
  name: '',
  members: [],
  environment: '',
  directory: '',
  artifactName: '',
  newFileMode: 0o644,
  parameters: [],
  preflight: { minFreeMib: 64, service: '', port: null },
  steps: [],
  schedule: defaultSchedule(),
  approveEachBatch: true,
  approvePublish: false,
  health: [],
  rollback: {
    restoreArtifact: true,
    removeNewArtifact: false,
    script: '',
    timeoutSeconds: 120,
    checkHealth: false,
  },
})

export const checkLabels: Record<Check['kind'], string> = {
  http: 'HTTP 状态码',
  port: '本机监听端口',
  process: '进程',
  docker: 'Docker 容器',
  service: 'systemd 服务',
}
export function defaultCheck(kind: Check['kind']): Check {
  switch (kind) {
    case 'http':
      return { kind, url: 'http://127.0.0.1:8080/health', status: 200 }
    case 'port':
      return { kind, port: 8080 }
    case 'process':
    case 'docker':
      return { kind, name: '' }
    case 'service':
      return { kind, unit: '' }
  }
}
export const stageLabels: Record<string, string> = {
  preflight: '部署预检',
  batchApproval: '本批人工确认',
  scriptApproval: '脚本人工确认',
  upload: '上传发布文件',
  verify: '校验 SHA-256',
  backup: '备份现有文件',
  publishApproval: '发布前人工确认',
  publish: '原子发布',
  health: '健康检查',
  rollbackPreflight: '回滚预检',
  rollbackApproval: '回滚前人工确认',
  rollbackArtifact: '恢复或移除发布文件',
  rollbackScript: '执行回滚脚本',
}
export function stageTitle(stage: Stage, template?: Template) {
  if (stage.kind === 'script') return stage.name
  if (stage.kind === 'health' && template && stage.index !== null)
    return checkLabels[template.health[stage.index]?.check.kind] || stageLabels.health
  return stageLabels[stage.name] ?? stage.name
}
export function stageDetail(stage: Stage, template: Template) {
  if (stage.kind !== 'health' || stage.index === null) return ''
  const check = template.health[stage.index]?.check
  if (!check) return ''
  switch (check.kind) {
    case 'http':
      return check.url + ' → ' + check.status
    case 'port':
      return String(check.port)
    case 'service':
      return check.unit
    case 'process':
    case 'docker':
      return check.name
  }
}
export function rollbackCandidates(source: Snapshot): DeployRow[] {
  if (!source.header.endedAt || source.header.parent) return []
  const policy = source.header.template.rollback
  return source.rows.filter((row) => {
    const publish = source.header.stages.findIndex((s) => s.kind === 'publish')
    const possiblePublish =
      !!row.facts.published || (publish >= 0 && row.steps[publish].phase === 'unknown')
    const possibleScript = source.header.stages.some(
      (s, i) =>
        s.kind === 'script' && ['succeeded', 'failed', 'unknown'].includes(row.steps[i].phase),
    )
    return (
      row.facts.preflight &&
      ((possiblePublish &&
        policy.restoreArtifact &&
        (!!row.facts.original || policy.removeNewArtifact)) ||
        (!!policy.script.trim() && (possiblePublish || possibleScript)))
    )
  })
}
export const unknownRow = (row: DeployRow) =>
  row.phase === 'unknown' || row.steps.some((s) => s.phase === 'unknown')
export function deployError(error: unknown) {
  const labels: Record<string, string> = {
    invalid: '部署模板、目标或执行参数不符合要求。',
    parameter: '请输入有效的运行参数。',
    stale: '模板、连接或远端状态已变化，请重新核对。',
    readOnly: '只读 SSH 连接不能执行部署。',
    busy: '已有部署或远端任务正在执行。',
    closed: '目标连接已断开。',
    locked: '应用已锁定。',
    storage: '本机部署记录存储失败。',
    artifact: '无法读取发布文件，请检查路径、权限和大小。',
    exists: '目标文件已存在，请选择新的保存路径。',
    write: '无法写入报告文件。',
    backupChanged: '历史备份缺失或内容、属性已变化，请核对备份。',
    noRollback: '所选目标没有可核验的回滚操作。',
    rollbackPolicy: '原模板的回滚配置不允许此操作。',
    checkUnknown: '请先核对远端状态未知的目标。',
    changed: '发布文件或远端内容已变化，请重新预览。',
    duplicateTarget: '部署目标包含同一认证服务器的重复目录。',
    limit: '达到保存或操作数量上限。',
  }
  return labels[String(error)] ?? '部署操作未完成，请核对设置与远端状态。'
}
