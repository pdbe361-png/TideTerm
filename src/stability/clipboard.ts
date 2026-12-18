import { invoke } from '@tauri-apps/api/core'

let expiry = 0
export function setClipboardExpiry(seconds: number) {
  expiry = seconds
}

export function copyText(text: string): Promise<void> {
  if (expiry) return invoke('copy_text', { text, seconds: expiry })
  return navigator.clipboard.writeText(text)
}
