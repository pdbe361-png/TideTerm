import { ref } from 'vue'
import english from './locales/en.json'
import patterns from './locales/messages.json'

export type UiLanguage = 'zh-CN' | 'en-US'
export const uiLanguage = ref<UiLanguage>('zh-CN')
const catalog: Record<string, string> = english

export function readLanguage(value: unknown): UiLanguage {
  return value === 'en-US' ? 'en-US' : 'zh-CN'
}

export function setLanguage(value: unknown) {
  uiLanguage.value = readLanguage(value)
  if (typeof document !== 'undefined') document.documentElement.lang = uiLanguage.value
}

// Use this for application-owned labels only. Host names, commands, paths,
// terminal output and other user-provided fields stay in their original form.
export function uiText(source: unknown): string {
  const text = source == null ? '' : String(source)
  return uiLanguage.value === 'en-US' && Object.hasOwn(catalog, text) ? catalog[text] : text
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const formats = patterns.map(({ source, target }) => ({
  pattern: new RegExp('^' + source.map(escape).join('([\\s\\S]*?)') + '$'),
  target,
}))

// A small set of full-message templates covers messages containing counts
// or parameters. Captured values are copied literally.
export function uiMessage(source: unknown): string {
  const text = source == null ? '' : String(source)
  if (uiLanguage.value !== 'en-US' || !text) return text
  if (Object.hasOwn(catalog, text)) return catalog[text]
  if (text.length > 4096) return text
  for (const { pattern, target } of formats) {
    const match = pattern.exec(text)
    if (match) return target.map((part, index) => (index ? match[index] : '') + part).join('')
  }
  return text
}

export function uiAction(prefix: string, action: string): string {
  return uiText(prefix) + (uiLanguage.value === 'en-US' ? ' ' : '') + uiMessage(action)
}
