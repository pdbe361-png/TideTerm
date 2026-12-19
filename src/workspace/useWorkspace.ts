import { ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import {
  readWorkspace,
  defaultWorkspace,
  changeWorkspace,
  type WorkspaceChange,
  type WorkspaceState,
} from './model'

export function useWorkspace(notify: (message: string) => void) {
  const state = ref(defaultWorkspace())
  let sequence = 0
  const initial = invoke<WorkspaceState>('workspace_preferences')
    .then((raw) => {
      if (sequence === 0) state.value = readWorkspace(raw)
    })
    .catch(() => notify('无法读取工作区设置'))
  let queue = initial.then(() => {})
  function change(patch: WorkspaceChange) {
    state.value = changeWorkspace(state.value, patch)
    const ticket = ++sequence
    queue = queue
      .then(async () => {
        const saved = await invoke<WorkspaceState>('update_workspace', { change: patch })
        if (saved && ticket === sequence) state.value = readWorkspace(saved)
      })
      .catch(async () => {
        notify('无法保存工作区设置')
        if (ticket === sequence) {
          try {
            state.value = readWorkspace(await invoke('workspace_preferences'))
          } catch {
            /* retain last visible state */
          }
        }
      })
  }
  return { state, change, flush: () => queue }
}
