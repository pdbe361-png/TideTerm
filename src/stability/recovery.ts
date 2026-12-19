import { ref, watch, onUnmounted } from 'vue'
import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Layout } from '../ops/layout'
import { useSessions } from '../sessions/store'
type Previous = { key: string; layout: Layout }
type Restore = ((l: Layout) => number) & { snapshot: () => Layout }
export function useRecovery(restore: Restore, toast: (s: string) => void) {
  const windows = ref<Previous[]>([]),
    busy = ref(false)
  const s = useSessions()
  let timer: ReturnType<typeof setTimeout> | undefined,
    writing = false,
    dirty = false,
    closed = false,
    warned = false
  async function save() {
    dirty = true
    if (writing) return
    writing = true
    try {
      while (dirty && !closed) {
        dirty = false
        const layout = restore.snapshot()
        const useful = layout.tabs.length > 1 || layout.tabs.some((k) => k !== 'echo')
        await invoke('checkpoint_window', { layout: useful ? layout : null })
      }
    } catch {
      if (!warned) {
        toast('无法保存窗口布局，异常退出后可能无法恢复')
        warned = true
      }
    } finally {
      writing = false
    }
  }
  if (isTauri()) {
    watch(
      () => JSON.stringify(restore.snapshot()),
      () => {
        clearTimeout(timer)
        timer = setTimeout(() => void save(), 400)
      },
    )
    onUnmounted(() => {
      closed = true
      clearTimeout(timer)
    })
  }
  async function check() {
    try {
      windows.value = (await invoke<Previous[]>('pending_windows')) ?? []
    } catch {
      toast('无法读取上次窗口布局')
    }
  }
  async function choose(yes: boolean) {
    const w = windows.value[0]
    if (!w || busy.value) return
    busy.value = true
    try {
      if (yes) {
        await s.refresh()
        const same =
          s.tabs.every((t) => t.dormant) &&
          JSON.stringify(restore.snapshot()) === JSON.stringify(w.layout)
        if (!same) {
          const count = restore(w.layout)
          if (!count) {
            toast('上次窗口中的会话已不存在')
            return
          }
          if (count < w.layout.tabs.length) toast('已跳过不存在的会话')
          await save()
        }
      }
      windows.value = await invoke<Previous[]>('pending_windows', { dismiss: w.key })
    } catch {
      toast('恢复记录不可用，请检查目录或其他窗口')
    } finally {
      busy.value = false
    }
  }
  return { windows, busy, check, choose }
}
