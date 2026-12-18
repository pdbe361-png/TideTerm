import { ref, computed, watch } from 'vue'
import { useSessions, type Tab } from '../sessions/store'

export function useSplit() {
  const s = useSessions()
  const axis = ref<'horizontal' | 'vertical'>('vertical')
  const slots = ref<string[]>([])
  const ratio = ref(50)
  const secondary = ref(50),
    linked = ref(false)
  const split = computed(() => slots.value.length >= 2)
  function choose(ids: string[]) {
    if (
      ids.length < 2 ||
      ids.length > 4 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !s.tabs.some((t) => t.tabId === id))
    )
      return
    exit()
    axis.value = 'vertical'
    s.activeId = ids[0]
    slots.value = ids.slice()
  }
  function grid() {
    const keys = [s.activeId, ...s.tabs.map((t) => t.tabId).filter((k) => k !== s.activeId)]
      .filter(Boolean)
      .slice(0, 4)
    exit()
    while (keys.length < 4) {
      s.open()
      keys.push(s.activeId)
    }
    choose(keys)
  }
  function cell(id: string) {
    const index = slots.value.indexOf(id)
    if (slots.value.length < 3 || index < 0) return
    const three = slots.value.length === 3
    const right = three ? index > 0 : index % 2 === 1
    const bottom = index >= 2
    const half = (r: number) => 'calc(' + r + '% + 3px)'
    const x = right ? half(ratio.value) : '0',
      x2 = right ? '0' : half(100 - ratio.value)
    const y = bottom ? half(secondary.value) : '0',
      y2 = bottom || (three && !index) ? '0' : half(100 - secondary.value)
    return axis.value === 'vertical'
      ? { left: x, right: x2, top: y, bottom: y2 }
      : { left: y, right: y2, top: x, bottom: x2 }
  }
  const visible = (t: Tab) => t.tabId === s.activeId || slots.value.includes(t.tabId)
  function exit() {
    slots.value = []
    ratio.value = 50
    secondary.value = 50
    linked.value = false
  }
  function arrange(dir: typeof axis.value) {
    if (!s.activeId) return
    if (split.value) {
      if (axis.value === dir) exit()
      else axis.value = dir
      return
    }
    const a = s.activeId
    const other = s.tabs
      .slice()
      .reverse()
      .find((t) => t.tabId !== a)
    if (!other) s.open()
    axis.value = dir
    slots.value = [a, other?.tabId ?? s.activeId]
  }
  watch(
    () => s.activeId,
    (id, old) => {
      if (!split.value || slots.value.includes(id)) return
      const index = slots.value.indexOf(old)
      if (index >= 0 && id) slots.value[index] = id
      else exit()
    },
    { flush: 'sync' },
  )
  function close(t: Tab) {
    if (slots.value.includes(t.tabId)) {
      s.activeId = slots.value.find((id) => id !== t.tabId)!
      exit()
    }
    s.close(t.tabId)
  }
  function drag(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement
    if (!el.hasPointerCapture(e.pointerId)) return
    const box = el.parentElement!.getBoundingClientRect()
    const cross = el.classList.contains('cross-divider')
    const r =
      (axis.value === 'vertical') !== cross
        ? (e.clientX - box.left) / box.width
        : (e.clientY - box.top) / box.height
    const position = cross ? secondary : ratio
    position.value = Math.min(75, Math.max(25, 100 * r))
  }
  return {
    secondary,
    linked,
    choose,
    cell,
    grid,
    axis,
    slots,
    split,
    ratio,
    visible,
    arrange,
    close,
    exit,
    drag,
  }
}
