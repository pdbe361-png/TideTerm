import { Channel, invoke } from '@tauri-apps/api/core'
import type { TunnelRestore } from '../terminal/tunnelModel'

export type Id = { tabId: string; connectionId: string }
export type Metadata = {
  tags: string
  note: string
  owner: string
  expires: string
  env: string
  pin: boolean
  rank?: number
}
export type ProxyConfig = {
  kind: 'httpConnect' | 'socks5'
  host: string
  port: number
  user: string
  remember: boolean
  blocked: boolean
}
export type Profile = {
  meta?: Metadata
  id: string
  name: string
  host: string
  port: number
  user: string
  auth: 'password' | 'key' | 'interactive' | 'agent'
  group: string
  keyPath: string
  favorite: boolean
  remember: boolean
  blocked: boolean
  jumpId?: string
  proxy?: ProxyConfig
}
export const profileBlocked = (p: Profile) => p.proxy?.blocked ?? p.blocked
export const proxyKey = (p: Profile) =>
  p.proxy ? [p.proxy.kind, p.proxy.host.toLowerCase(), p.proxy.port, p.proxy.user] : null
export const proxyName = (p: Profile) =>
  p.proxy
    ? (p.proxy.kind === 'socks5' ? 'SOCKS5' : 'HTTP CONNECT') +
      ' ' +
      p.proxy.host +
      ':' +
      p.proxy.port
    : ''
export type LocalShell = 'powershell' | 'cmd' | 'wsl'
export type Target =
  | { type: 'echo' }
  | { type: 'local'; shell: LocalShell }
  | {
      type: 'ssh'
      profile: Profile
      readOnly?: boolean
      recovery?: { saved: boolean; jump: Profile | null; hops?: Profile[] }
    }
export const isReadOnly = (target: Target) => target.type === 'ssh' && target.readOnly === true
export type Prompt = {
  type: 'prompt'
  endpoint?: string
  request: string
  kind: string
  detail: string
  fields: [string, boolean][]
}
export const explain = (code: string) =>
  (
    ({
      vault: '无法访问系统凭据库，请编辑会话并关闭记住凭据',
      invalid: '服务器或登录信息不完整',
      local: '本地终端无法启动，请确认系统组件可用',
      localExit: '本地程序返回非零退出码',
      jump: '跳板机不可用或不允许转发，请检查会话设置',
      jumpCycle: '跳板机配置存在循环引用，请修改路由',
      jumpLimit: '跳板机链路最多支持 8 跳，请缩短路由',
      proxyNetwork: '无法连接代理或代理连接已中断',
      proxyTimeout: '代理握手超时',
      proxyProtocol: '代理协议或地址无效，请检查代理设置',
      proxyAuth: '代理身份验证未通过',
      proxyDenied: '代理或上一跳拒绝转发请求',
      tunnelUnknown: '无法确认远程监听状态，当前 SSH 会话已断开',
      network: '网络连接已中断',
      changed: '主机指纹已变化，连接已阻止。请向管理员核实。',
      timeout: '等待超时',
      auth: '身份验证未通过',
      key: '私钥或口令无效',
      agent: '无法使用 SSH Agent，请确认本机 OpenSSH 代理已运行并加载密钥',
      agentSelection: 'SSH Agent 公钥选择无效，请重新连接并选择密钥',
      readOnly: '当前连接已启用只读保护',
      handshake: 'SSH 握手未完成',
      cancel: '已取消认证',
      shell: '服务器未分配终端',
      unsupportedKey: '暂不支持该主机证书',
      storage: '本地数据访问失败',
      worker: '连接处理异常，请重新连接',
      recoveryChanged: '已保存的登录目标或身份配置发生变化，请核对后手动连接',
    }) as Record<string, string>
  )[code] ?? '会话已结束'
export const phaseName = (phase: string) =>
  (
    ({
      online: '已连接',
      connecting: '连接中',
      queued: '排队中',
      verifying: '核验主机',
      auth: '身份验证',
      shell: '打开终端',
      offline: '已断开',
    }) as Record<string, string>
  )[phase] ?? phase
export type Event =
  | Prompt
  | { type: 'route'; jump: Profile | null; hops?: Profile[] }
  | { type: 'routeProgress'; index: number }
  | { type: 'tunnelRecovery'; tunnels: TunnelRestore[]; retry: boolean }
  | { type: 'health'; elapsed: number; misses: number }
  | { type: 'output'; data: number[]; end: number }
  | { type: 'state'; phase: string; reason: string; retry: boolean }
  | { type: 'size'; cols: number; rows: number }

export const taskCount = () => invoke<number>('active_tasks')

export class Connection {
  private alive = true
  private writable = false
  private readOnly: boolean
  private closing?: Promise<void>
  private opened: Promise<void>
  private queued = 0
  private pending = Promise.resolve()
  private offset = 0
  private timer?: ReturnType<typeof setTimeout>
  private channel: Channel<Event>
  constructor(
    readonly id: Id,
    target: Target,
    receive: (e: Event) => void,
    private fail: (e: unknown) => void,
  ) {
    this.readOnly = isReadOnly(target)
    this.channel = new Channel<Event>((e) => {
      if (!this.alive) return
      if (e.type === 'state') this.writable = e.phase === 'online'
      receive(e)
    })
    this.opened = invoke<void>('open_session', { id, target, events: this.channel })
    void this.opened.catch((e) => {
      if (this.alive) fail(e)
    })
  }
  async reply(request: string, answers: string[] | null) {
    if (this.alive) await invoke('reply', { id: this.id, request, answers })
  }
  send(bytes: Uint8Array) {
    if (!this.alive || !this.writable || this.readOnly || !bytes.length) return
    if (this.queued + bytes.length > 1024 * 1024) {
      this.fail('tooLarge')
      return
    }
    this.queued += bytes.length
    this.pending = this.pending
      .then(async () => {
        await this.opened
        for (let i = 0; this.alive && this.writable && i < bytes.length; i += 32768) {
          await invoke('write_input', {
            id: this.id,
            data: Array.from(bytes.subarray(i, i + 32768)),
          })
        }
      })
      .catch((e) => {
        if (this.alive && this.writable) {
          this.writable = false
          this.fail(e)
        }
      })
      .finally(() => {
        this.queued -= bytes.length
      })
  }
  async resize(cols: number, rows: number) {
    if (!this.alive || !this.writable || !cols || !rows) return
    try {
      await this.opened
      if (this.alive && this.writable) await invoke('resize_pty', { id: this.id, cols, rows })
    } catch {
      /* The session state notification owns disconnect reporting. */
    }
  }
  ack(end: number) {
    if (!this.alive) return
    this.offset = Math.max(this.offset, end)
    if (!this.timer)
      this.timer = setTimeout(() => {
        this.timer = undefined
        if (this.alive)
          void invoke('ack', { id: this.id, end: this.offset }).catch((e) => {
            if (this.alive && this.writable) this.fail(e)
          })
      }, 12)
  }
  get waiting() {
    return this.queued
  }
  close() {
    if (this.closing) return this.closing
    this.alive = false
    this.writable = false
    this.channel.onmessage = () => {}
    clearTimeout(this.timer)
    this.closing = (async () => {
      try {
        await this.opened
      } catch {
        return
      }
      await invoke('close_session', { id: this.id })
    })()
    const request = this.closing
    // If the command itself cannot complete, an explicit retry may ask the backend
    // to close the same generation again. The connection never accepts new input.
    void request.catch(() => {
      if (this.closing === request) this.closing = undefined
    })
    return this.closing
  }
}
