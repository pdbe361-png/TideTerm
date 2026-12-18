import { onUnmounted, ref, type Ref } from 'vue'
import { useSessions, type Tab } from './store'
import { orderTab } from './tabs'

type Gesture = {
  source: string
  pointer: number
  element: HTMLElement
  startX: number
  startY: number
  x: number
  y: number
}

export function useTabDrag(
  strip: Ref<HTMLElement | undefined>,
  hidePreview: () => void,
  finish: () => void,
) {
  const sessions = useSessions()
  const dragged = ref('')
  const dropTarget = ref<{ id: string; edge: 'before' | 'after' }>()
  let gesture: Gesture | undefined
  let ignoredClick = ''
  let scrollFrame = 0

  function clear() {
    const g = gesture
    gesture = undefined
    if (g && dragged.value) ignoredClick = g.source
    dragged.value = ''
    dropTarget.value = undefined
    cancelAnimationFrame(scrollFrame)
    scrollFrame = 0
    if (g?.element.hasPointerCapture(g.pointer)) g.element.releasePointerCapture(g.pointer)
  }

  function down(t: Tab, e: PointerEvent) {
    if (e.button !== 0 || !e.isPrimary) return
    clear()
    ignoredClick = ''
    const element = e.currentTarget as HTMLElement
    gesture = {
      source: t.tabId,
      pointer: e.pointerId,
      element,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
    }
    element.setPointerCapture(e.pointerId)
  }

  function inside(g: Gesture, area: DOMRect) {
    return g.x >= area.left && g.x <= area.right && g.y >= area.top && g.y <= area.bottom
  }

  function updateTarget() {
    const g = gesture,
      el = strip.value
    if (!g || !el || !inside(g, el.getBoundingClientRect())) {
      dropTarget.value = undefined
      return
    }
    const node = Array.from(el.querySelectorAll<HTMLElement>('.tab[data-tab-id]')).find((tab) => {
      const rect = tab.getBoundingClientRect()
      return g.x >= rect.left && g.x < rect.right
    })
    const source = sessions.tabs.findIndex((t) => t.tabId === g.source)
    const target = sessions.tabs.findIndex((t) => t.tabId === node?.dataset.tabId)
    if (
      source < 0 ||
      target < 0 ||
      source === target ||
      !!sessions.tabs[source].pinned !== !!sessions.tabs[target].pinned
    ) {
      dropTarget.value = undefined
      return
    }
    const id = sessions.tabs[target].tabId
    const edge = source < target ? 'after' : 'before'
    if (dropTarget.value?.id !== id || dropTarget.value.edge !== edge)
      dropTarget.value = { id, edge }
  }

  function scrollNearEdge() {
    scrollFrame = 0
    const g = gesture,
      el = strip.value
    if (!g || !dragged.value || !el || el.scrollWidth <= el.clientWidth) return
    const area = el.getBoundingClientRect()
    if (!inside(g, area)) return
    const band = Math.min(40, area.width / 3)
    const distance =
      g.x < area.left + band ? g.x - area.left - band : Math.max(0, g.x - area.right + band)
    if (!distance) return
    const previous = el.scrollLeft
    const zoom = area.width / el.clientWidth || 1
    el.scrollLeft += distance / (3 * zoom)
    if (el.scrollLeft !== previous) {
      updateTarget()
      scrollFrame = requestAnimationFrame(scrollNearEdge)
    }
  }

  function move(e: PointerEvent) {
    const g = gesture
    if (!g || e.pointerId !== g.pointer) return
    g.x = e.clientX
    g.y = e.clientY
    if (!dragged.value) {
      if (Math.hypot(g.x - g.startX, g.y - g.startY) < 6) return
      dragged.value = g.source
      hidePreview()
    }
    e.preventDefault()
    updateTarget()
    if (!scrollFrame) scrollFrame = requestAnimationFrame(scrollNearEdge)
  }

  function up(e: PointerEvent) {
    const g = gesture
    if (!g || e.pointerId !== g.pointer) return
    if (!dragged.value) {
      clear()
      return
    }
    g.x = e.clientX
    g.y = e.clientY
    updateTarget()
    const target = dropTarget.value?.id
    clear()
    e.preventDefault()
    if (target) orderTab(sessions.tabs, g.source, target)
    finish()
  }

  function lost(e: PointerEvent) {
    if (gesture?.pointer === e.pointerId) clear()
  }

  function suppressClick(t: Tab, e: MouseEvent) {
    const suppress = e.detail > 0 && ignoredClick === t.tabId
    ignoredClick = ''
    return suppress
  }

  window.addEventListener('blur', clear)
  window.addEventListener('resize', clear)
  onUnmounted(() => {
    clear()
    window.removeEventListener('blur', clear)
    window.removeEventListener('resize', clear)
  })
  return { dragged, dropTarget, down, move, up, lost, cancel: clear, suppressClick }
}
