export type SignatureState =
  | 'trusted'
  | 'unsigned'
  | 'invalid'
  | 'revocationUnknown'
  | 'untrusted'
  | 'notApplicable'
  | 'unavailable'

export const signatureLabels: Record<SignatureState, string> = {
  trusted: 'Windows 本机签名策略验证通过',
  unsigned: '未找到 Authenticode 签名',
  invalid: '签名摘要验证失败',
  revocationUnknown: '无法从本机缓存确认签名吊销状态',
  untrusted: 'Windows 签名验证未通过',
  notApplicable: '压缩包以 SHA-256 校验完整性',
  unavailable: '当前系统无法验证 Authenticode 签名',
}

export type MaintenanceAction = 'install' | 'upgrade' | 'rollback' | 'reinstall' | 'uninstall'
export type MaintenanceRequest = { token: string; action: MaintenanceAction; version: string }

export const maintenanceLabels: Record<MaintenanceAction, string> = {
  install: '安装 TideTerm',
  upgrade: '升级版本',
  rollback: '回退版本',
  reinstall: '重新安装',
  uninstall: '卸载已安装版本',
}

export function maintenanceError(error: unknown) {
  const labels: Record<string, string> = {
    installer: '安装包格式、产品名称或版本信息不正确。',
    hash: '请核对可信来源提供的 64 位 SHA-256。',
    file: '无法读取安装包，请检查文件位置和大小。',
    changed: '安装包已变化或签名校验失败，请重新选择并验证。',
    stale: '版本操作计划或安装状态已变化，请重新选择。',
    not_installed: '没有可用的 TideTerm Windows 卸载程序。',
    storage: '配置快照创建失败，请先检查本机存储。',
    cleanup: '配置快照整理失败，请核对快照目录。',
    launch: '无法启动安装或卸载程序，请重新选择。',
    large: '配置快照超过允许的大小，请先处理配置备份。',
    locked: '应用已锁定，请解锁后重新操作。',
  }
  return labels[String(error)] ?? '无法完成版本操作，请重试。'
}
