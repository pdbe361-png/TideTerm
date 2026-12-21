import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { onMounted, onBeforeUnmount, ref, watch } from 'vue'
import type { Id } from '../ipc'
import { isLocked } from '../stability/security'
import { uiMessage, uiText } from '../i18n'
import type { ExternalEditor } from './external-editor'

export type EditDocument = Id & {
  path: string
  label: string
  external?: boolean
  hit?: { offset: number; matched: string; line: number }
}
export type ExternalEdit = {
  token: string
  target: Id
  label: string
  path: string
  localPath: string
  status:
    | 'editing'
    | 'pending'
    | 'syncing'
    | 'synced'
    | 'offline'
    | 'locked'
    | 'conflict'
    | 'error'
    | 'localError'
  dirty: boolean
  reason?: string | null
  savedAt?: number | null
}
export type EditConnection = { id: Id; label: string; name: string }
export type EditComparison = {
  remote: string
  local: string
  remoteStamp: string
  localHash: string
}
const states: Record<ExternalEdit['status'], string> = {
  editing: '监听保存',
  pending: '等待保存完成',
  syncing: '正在自动回传',
  synced: '已同步',
  offline: '连接已断开',
  locked: '锁定期间暂停',
  conflict: '远程文件已变化',
  error: '回传已暂停',
  localError: '本地副本待处理',
}
const errors: Record<string, string> = {
  editorUnavailable: '未找到所选编辑器，请选择已安装的程序。',
  editorLaunch: '本地编辑器启动失败，请检查程序路径。',
  busy: '此文件已有编辑副本或待恢复草稿。',
  editLimit: '当前窗口最多同时编辑 16 个远程文件。',
  editOffline: '该文件的旧编辑连接已断开，可以在外部编辑中心核对并恢复连接。',
  draftAvailable: '发现已保存的外部编辑草稿。',
  changed: '远程文件已发生修改，请先对比远程和本地版本。',
  readOnly: '当前连接已启用只读保护',
  large: '自动回传支持 8 MiB 以内的 UTF-8 文本。',
  binary: '文件包含二进制数据或不是 UTF-8。',
  local: '无法读取或清理本地副本，请检查本地编辑器。',
  localChanged: '本地副本仍在变化，请完成保存后重试。',
  closed: '连接已断开，已保存到本地的改动可保留为草稿。',
  stale: '连接或主机身份已变化，请结束编辑并重新核对。',
  storage: '草稿登记无法更新，请重试。',
  special: '只允许编辑普通文件，不能编辑链接或带特殊权限的文件。',
  unsupported: '服务器不支持原子替换，未覆盖原文件。',
  mode: '无法保留原权限，已停止替换。',
  owner: '临时文件属主或组与原文件不同，已停止替换。',
  verify: '保存后无法校验，请重新核对远程文件。',
}
export const editStatus = (row: ExternalEdit) => uiText(states[row.status])
export function editError(reason: unknown) {
  const [code, partial] = String(reason).split('|')
  return (
    uiMessage(errors[code] || '操作未完成，请检查连接、权限和远端状态。') +
    (partial ? ' · ' + partial : '')
  )
}

export function useExternalEdits(onSaved: (row: ExternalEdit) => void) {
  const rows = ref<ExternalEdit[]>([])
  let sequence = 0,
    disposed = false
  let stop: (() => void) | undefined
  async function refresh() {
    if (!isTauri() || isLocked.value || disposed) return
    const call = ++sequence
    try {
      const result = await invoke<ExternalEdit[]>('external_edit_list')
      if (disposed || call !== sequence || !Array.isArray(result)) return
      const old = new Map(rows.value.map((row) => [row.token, row.savedAt]))
      rows.value = result
      for (const row of result) if (row.savedAt && row.savedAt !== old.get(row.token)) onSaved(row)
    } catch {
      /* The application may have locked during the request. */
    }
  }
  async function open(doc: EditDocument, editor: ExternalEditor, restore = false) {
    const row = await invoke<ExternalEdit>('external_edit_open', {
      id: { tabId: doc.tabId, connectionId: doc.connectionId },
      path: doc.path,
      editor,
      restore,
    })
    await refresh()
    return row
  }
  async function finish(token: string) {
    const retained = await invoke<boolean>('external_edit_finish', { token })
    await refresh()
    return retained
  }
  function retry(token: string) {
    return invoke('external_edit_retry', { token })
  }
  function reopen(token: string, editor: ExternalEditor) {
    return invoke('external_edit_reopen', { token, editor })
  }
  async function rebind(token: string, id: Id) {
    const row = await invoke<ExternalEdit>('external_edit_rebind', { token, id })
    await refresh()
    return row
  }
  function compare(token: string) {
    return invoke<EditComparison>('external_edit_compare', { token })
  }
  async function accept(token: string, comparison: EditComparison) {
    const row = await invoke<ExternalEdit>('external_edit_accept', {
      token,
      remoteStamp: comparison.remoteStamp,
      localHash: comparison.localHash,
    })
    await refresh()
    return row
  }
  onMounted(async () => {
    if (!isTauri()) return
    try {
      stop = await listen('external-edits-changed', () => void refresh())
      if (disposed) stop()
      else await refresh()
    } catch {
      /* Native events are unavailable in the browser preview. */
    }
  })
  watch(isLocked, (locked) => {
    if (!locked) void refresh()
  })
  onBeforeUnmount(() => {
    disposed = true
    stop?.()
  })
  return { rows, open, finish, retry, reopen, rebind, compare, accept, refresh }
}
