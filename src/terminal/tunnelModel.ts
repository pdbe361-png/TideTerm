import { uiText } from '../i18n'

export type TunnelMode = 'local' | 'remote' | 'dynamic'
export type TunnelSpec = {
  mode: TunnelMode
  listenPort: number
  targetHost: string
  targetPort: number
}
export type TunnelReference = { id: string; rev: number }
export type TunnelTemplate = TunnelReference & {
  name: string
  spec: TunnelSpec
  autoRestore: boolean
}
export type TunnelRestore = { template: TunnelReference; route: string; port: number }
export type TunnelRecovery = {
  running: boolean
  restored: number
  failures: { port: number; code: string }[]
}
export function mergeRestores(previous: TunnelRestore[], next: TunnelRestore[]): TunnelRestore[] {
  return [...new Map([...previous, ...next].map((r) => [r.template.id, r])).values()]
}

export type TunnelInfo = {
  id: string
  spec: TunnelSpec
  boundPort: number
  template: TunnelReference | null
  name: string | null
  restore: TunnelRestore | null
  status: 'listening' | 'stopped'
  clients: number
  sent: number
  received: number
  failures: number
  lastError: string | null
}
export const modeLabels: Record<TunnelMode, string> = {
  local: '本地端口转发',
  remote: '远程端口转发',
  dynamic: '动态 SOCKS5',
}
export const tunnelError = (code: unknown) =>
  uiText(
    (
      {
        bind: '本地端口不可用，请更换端口或填 0。',
        remoteBind: '远程服务器拒绝监听，请检查端口冲突与转发权限。',
        tunnelLimit: '隧道或连接数达到上限',
        tunnelAlready: '此模板的隧道已经启动',
        tunnelUnknown: '无法确认远程监听状态，当前 SSH 会话已断开',
        tunnelTarget: '无法连接转发目标',
        tunnelProtocol: 'SOCKS5 协议请求无效',
        tunnelIo: '隧道数据传输中断',
        stale: '路由或模板已更改，请刷新后重试',
        readOnly: '当前连接已启用只读保护',
        invalid: '请填写有效的端口、地址和模板名称',
      } as Record<string, string>
    )[String(code)] ?? '操作未完成，请检查地址和 SSH 连接。',
  )
export const traffic = (bytes: number) =>
  bytes < 1024
    ? bytes + ' B'
    : bytes < 1024 * 1024
      ? (bytes / 1024).toFixed(1) + ' KiB'
      : (bytes / 1048576).toFixed(1) + ' MiB'
