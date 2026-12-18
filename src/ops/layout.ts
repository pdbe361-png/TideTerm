import { provide, type InjectionKey } from 'vue'
import type { Target, LocalShell } from '../ipc'
import { useSessions } from '../sessions/store'
import type { useSplit } from '../terminal/split'
export type Layout = {
  kind: 'layout'
  tabs: string[]
  active: number
  split: number[]
  axis: 'vertical' | 'horizontal'
  secondary?: number
  ratio: number
}
type LayoutAPI = { snapshot: () => Layout; restore: (layout: Layout) => number }
export const layoutKey: InjectionKey<LayoutAPI> = Symbol('layout')
export function layouts(view: ReturnType<typeof useSplit>) {
  const s = useSessions()
  const shells: Record<LocalShell, string> = { powershell: 'PowerShell', cmd: 'CMD', wsl: 'WSL' }
  function snapshot(): Layout {
    const tabs: string[] = [],
      ids: string[] = []
    const known = new Set(s.profiles.map((p) => p.id))
    for (const t of s.tabs) {
      const target = t.target
      if (target.type === 'ssh' && (t.temporary || !known.has(target.profile.id))) continue
      ids.push(t.tabId)
      tabs.push(
        target.type === 'ssh'
          ? (target.readOnly ? 'ssh-ro:' : 'ssh:') + target.profile.id
          : target.type === 'echo'
            ? 'echo'
            : target.shell,
      )
    }
    const indices = view.slots.value.map((id) => ids.indexOf(id))
    return {
      kind: 'layout',
      tabs,
      active: Math.max(0, ids.indexOf(s.activeId)),
      split: indices.includes(-1) ? [] : indices,
      axis: view.axis.value,
      ratio: Math.round(view.ratio.value),
      secondary: indices.length >= 3 ? Math.round(view.secondary.value) : undefined,
    }
  }
  function restore(layout: Layout) {
    const ids = new Map<number, string>()
    for (const [i, key] of layout.tabs.entries()) {
      let target: Target, name: string
      if (key.startsWith('ssh:') || key.startsWith('ssh-ro:')) {
        const readOnly = key.startsWith('ssh-ro:')
        const profile = s.profiles.find((p) => p.id === key.slice(readOnly ? 7 : 4))
        if (!profile) continue
        target = { type: 'ssh', profile, readOnly }
        name = profile.name + (readOnly ? ' · 只读' : '')
      } else if (key === 'echo') {
        target = { type: 'echo' }
        name = '本地回显'
      } else if (Object.hasOwn(shells, key)) {
        target = { type: 'local', shell: key as LocalShell }
        name = shells[key as LocalShell]
      } else continue
      if (!ids.size) view.exit()
      s.open(target, name, true)
      ids.set(i, s.activeId)
    }
    if (!ids.size) return 0
    s.activeId = ids.get(layout.active) ?? s.activeId
    const slots = layout.split.map((i) => ids.get(i)).filter((k): k is string => !!k)
    if (slots.length >= 2 && slots.length <= 4 && slots.includes(s.activeId)) {
      view.slots.value = slots
      view.axis.value = layout.axis
      view.ratio.value = layout.ratio
      view.secondary.value = layout.secondary ?? 50
    }
    return ids.size
  }
  provide(layoutKey, { snapshot, restore })
  return Object.assign(restore, { snapshot })
}
