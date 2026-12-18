import { computed, shallowRef } from 'vue'
import { invoke } from '@tauri-apps/api/core'

export type SecurityStatus = {
  enabled: boolean
  locked: boolean
  idleMinutes: number
  revision: number
  retrySeconds: number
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
    },
  )
}

export async function lockApplication() {
  updateSecurity(await invoke<SecurityStatus>('security_lock'))
}

export async function unlockApplication(password: string) {
  updateSecurity(await invoke<SecurityStatus>('security_unlock', { password }))
}

export async function configureSecurity(options: {
  current?: string
  password?: string
  enabled: boolean
  idleMinutes: number
}) {
  updateSecurity(await invoke<SecurityStatus>('security_configure', options))
}

export function lockError(error: unknown) {
  if (error === 'password') return '主密码不正确或长度不符合要求。'
  if (error === 'retry') return '尝试次数较多，请稍后重试。'
  if (error === 'locked') return '应用已锁定，请先解锁。'
  if (error === 'stale') return '安全设置已在另一个窗口改变，请重试。'
  return '安全设置暂时无法访问，请重试。'
}
