import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { phaseName } from '../ipc'
import { useSessions, type Tab } from './store'
import { uiText } from '../i18n'

export function displayTabName(tab: Tab) {
  if (tab.target.type === 'echo' && tab.name === '本地回显') return uiText('本地回显')
  const suffix = ' · 只读'
  if (tab.target.type === 'ssh' && tab.target.readOnly && tab.name.endsWith(suffix))
    return tab.name.slice(0, -suffix.length) + uiText(suffix)
  return tab.name
}

export function tabAddress(tab: Tab) {
  if (tab.target.type !== 'ssh') return uiText(tab.target.type === 'echo' ? '本地回显' : '本机终端')
  const { host, port, user } = tab.target.profile
  return user + '@' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port
}

export function tabStatus(t: Tab) {
  if (t.dormant) return uiText('尚未连接')
  return uiText(t.phase === 'closing' ? '正在关闭' : phaseName(t.phase))
}

export function matchesTab(text: string, number: number, terms: string[]) {
  const lower = text.toLowerCase()
  return terms.every((part) => (/^#\d+$/.test(part) ? '#' + number === part : lower.includes(part)))
}

export function visibleOverlay(ignoreAuth = false) {
  return (
    !!document.querySelector('dialog[open], .workspace-menu') ||
    [...document.querySelectorAll('.veil')].some(
      (el) => (!ignoreAuth || !el.closest('.pane')) && el.getClientRects().length > 0,
    )
  )
}

export function useTabNavigation(focus: () => void) {
  const s = useSessions()
  const picking = ref(false)
  const strip = ref<HTMLElement>()
  const openTabs = computed(() => {
    const result = new Map<string, string[]>()
    for (const t of s.tabs) {
      if (t.target.type !== 'ssh') continue
      const key = t.target.profile.id
      const list = result.get(key) ?? []
      list.push(t.tabId)
      result.set(key, list)
    }
    return result
  })
  function revealActive() {
    const el = strip.value
    const item = el?.querySelector<HTMLElement>('.tab.active')
    if (!el || !item || !el.clientWidth) return
    const area = el.getBoundingClientRect()
    const tab = item.getBoundingClientRect()
    const zoom = area.width / el.clientWidth || 1
    if (tab.left < area.left) el.scrollLeft += (tab.left - area.left) / zoom
    else if (tab.right > area.right) el.scrollLeft += (tab.right - area.right) / zoom
  }
  watch(
    () => s.activeId,
    () => void nextTick(revealActive),
    { flush: 'post' },
  )
  function select(id: string) {
    if (!s.tabs.some((t) => t.tabId === id)) return
    picking.value = false
    s.activeId = id
    void nextTick(() => {
      revealActive()
      focus()
    })
  }
  function cycle(ids: string[], step: number) {
    if (!ids.length) return
    const current = ids.indexOf(s.activeId)
    select(ids[current < 0 ? 0 : (current + ids.length + step) % ids.length])
  }
  function keyboard(e: KeyboardEvent) {
    if (e.isComposing || e.defaultPrevented || !e.ctrlKey || e.altKey || e.metaKey) return
    let step = 0
    if (e.code === 'Tab') step = e.shiftKey ? -1 : 1
    else if (!e.shiftKey && e.code === 'PageUp') step = -1
    else if (!e.shiftKey && e.code === 'PageDown') step = 1
    if (!step) return
    // Never forward workspace shortcuts to xterm. Ignore hidden auth forms in other tabs.
    e.preventDefault()
    e.stopPropagation()
    if (visibleOverlay(true)) return
    if (s.tabs.length > 1)
      cycle(
        s.tabs.map((t) => t.tabId),
        step,
      )
  }
  function wheel(e: WheelEvent) {
    const el = strip.value
    if (
      !el ||
      e.ctrlKey ||
      !e.deltaY ||
      Math.abs(e.deltaX) > Math.abs(e.deltaY) ||
      el.scrollWidth <= el.clientWidth
    )
      return
    e.preventDefault()
    el.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? el.clientWidth : 1)
  }
  window.addEventListener('keydown', keyboard, true)
  onUnmounted(() => window.removeEventListener('keydown', keyboard, true))
  return { picking, select, cycle, strip, wheel, openTabs }
}
