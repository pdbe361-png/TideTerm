import { computed, shallowRef } from 'vue'
import { invoke } from '@tauri-apps/api/core'

export type SecurityStatus = {
  enabled: boolean
  locked: boolean
  idleMinutes: number
  revision: number
  retrySeconds: number
  helloEnabled: boolean
}

export type HelloAvailability =
  | 'available'
  | 'unsupported'
  | 'noDevice'
  | 'notConfigured'
  | 'policyDisabled'
  | 'busy'
  | 'unavailable'

export const helloDescription = (availability?: HelloAvailability) => {
  switch (availability) {
    case 'available':
      return 'Windows Hello 已可用。'
    case 'unsupported':
      return '此 Windows 版本不支持桌面 Windows Hello 解锁。'
    case 'noDevice':
      return '未检测到可用的 Windows Hello 设备。'
    case 'notConfigured':
      return '当前 Windows 用户尚未配置 Windows Hello。'
    case 'policyDisabled':
      return 'Windows 策略已禁用此身份验证方式。'
    case 'busy':
      return 'Windows Hello 正忙，请稍后重试。'
    case 'unavailable':
      return 'Windows Hello 暂时不可用，请使用主密码。'
    default:
      return '正在检查 Windows Hello…'
  }
}

export async function checkHello(): Promise<HelloAvailability> {
  return (await invoke<HelloAvailability>('security_hello_availability')) ?? 'unavailable'
}

export const securityStatus = shallowRef<SecurityStatus>()
export const isLocked = computed(() => securityStatus.value?.locked === true)

export function updateSecurity(status: SecurityStatus | undefined) {
  if (!status) return
  const previous = securityStatus.value
  if (
    !previous ||
    (status.revision >= previous.revision &&
      (status.revision !== previous.revision ||
        status.enabled !== previous.enabled ||
        status.locked !== previous.locked ||
        status.helloEnabled !== previous.helloEnabled ||
        status.idleMinutes !== previous.idleMinutes ||
        status.retrySeconds !== previous.retrySeconds))
  )
    securityStatus.value = status
}

export async function refreshSecurity() {
  const status = await invoke<SecurityStatus>('security_status')
  // The browser-only preview has no native security service.
  updateSecurity(
    status ?? {
      enabled: false,
      locked: false,
      idleMinutes: 15,
      revision: 0,
      retrySeconds: 0,
      helloEnabled: false,
    },
  )
}

export async function lockApplication() {
  updateSecurity(await invoke<SecurityStatus>('security_lock'))
}

export async function unlockApplication(password: string) {
  updateSecurity(await invoke<SecurityStatus>('security_unlock', { password }))
}

export async function unlockWithHello(english = false) {
  updateSecurity(await invoke<SecurityStatus>('security_unlock_hello', { english }))
}

export async function configureSecurity(options: {
  current?: string
  password?: string
  enabled: boolean
  idleMinutes: number
  hello?: boolean
  english?: boolean
}) {
  updateSecurity(await invoke<SecurityStatus>('security_configure', options))
}

export function lockError(error: unknown) {
  if (error === 'password') return '主密码不正确或长度不符合要求。'
  if (error === 'retry') return '尝试次数较多，请稍后重试。'
  if (error === 'locked') return '应用已锁定，请先解锁。'
  if (error === 'stale') return '安全设置已在另一个窗口改变，请重试。'
  if (error === 'hello_canceled') return 'Windows Hello 验证已取消。'
  if (error === 'hello_denied') return 'Windows Hello 未通过验证，请重试或使用主密码。'
  if (error === 'hello_disabled') return '尚未为此配置启用 Windows Hello。'
  if (error === 'hello_binding') return 'Windows Hello 的本机绑定已失效，请使用主密码重新启用。'
  if (error === 'hello_busy') return 'Windows Hello 正忙，请稍后重试。'
  if (error === 'hello_unavailable') return 'Windows Hello 暂时不可用，请使用主密码。'
  return '安全设置暂时无法访问，请重试。'
}
