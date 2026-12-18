import { ref } from 'vue'

type Modifiers = { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }

export function useProfileSelection() {
  const ids = ref<string[]>([])
  let anchor = ''

  function set(next: readonly string[], last = next.at(-1) ?? '') {
    ids.value = [...new Set(next)]
    anchor = last
  }

  function select(id: string, order: readonly string[], modifiers: Modifiers = {}) {
    if (!order.includes(id)) return
    const toggle = !!(modifiers.ctrlKey || modifiers.metaKey)
    const from = order.indexOf(anchor)
    if (modifiers.shiftKey && from >= 0) {
      const to = order.indexOf(id)
      const range = order.slice(Math.min(from, to), Math.max(from, to) + 1)
      set(toggle ? [...ids.value, ...range] : range, anchor)
    } else if (toggle) {
      set(
        ids.value.includes(id) ? ids.value.filter((value) => value !== id) : [...ids.value, id],
        id,
      )
    } else set([id], id)
  }

  function context(id: string) {
    if (!ids.value.includes(id)) set([id], id)
  }

  function prune(visible: ReadonlySet<string>) {
    const next = ids.value.filter((id) => visible.has(id))
    if (next.length !== ids.value.length) ids.value = next
    if (!visible.has(anchor)) anchor = next.at(-1) ?? ''
  }

  return { ids, set, select, context, prune }
}
