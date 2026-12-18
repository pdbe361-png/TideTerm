import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uid, useSessions } from '../sessions/store'
import { endpoint } from './store'
export type Outcome = { status: number | null; stdout: string; stderr: string; truncated: boolean }
export function useJob(lock: (v: boolean) => void) {
  const s = useSessions()
  const target = computed(() => {
    const t = s.active
    if (!t || t.phase !== 'online' || t.target.type !== 'ssh') return
    return {
      tabId: t.tabId,
      connectionId: t.connectionId,
      label: t.name + ' · ' + endpoint(t.target.profile),
    }
  })
  const running = ref(false),
    result = ref<Outcome>(),
    error = ref('')
  const connection = computed(() => target.value?.connectionId)
  let cancel: undefined | (() => Promise<void>)
  function reset() {
    result.value = undefined
    error.value = ''
  }
  watch(connection, reset)
  async function execute(expected: string, job: Record<string, unknown>) {
    if (running.value) return
    reset()
    const current = target.value
    if (!current || current.connectionId !== expected) {
      error.value = '目标连接已变化，请重新选择。'
      return
    }
    const { tabId, connectionId } = current
    const id = { tabId, connectionId },
      run = uid()
    running.value = true
    lock(true)
    cancel = () =>
      invoke<void>('stop_job', { id, run }).catch(() => {
        if (running.value) error.value = '请求未送达，请稍后重试。'
      })
    try {
      const out = await invoke<Outcome>('run_job', { id, job, run })
      if (connection.value !== connectionId) {
        error.value = '连接已变化，请核对远端状态。'
        return
      }
      result.value = out
      return out
    } catch (e) {
      const messages: Record<string, string> = {
        cancelled: '已关闭执行通道，远端进程可能仍在运行。',
        timeout: '等待超时，请核对远端状态。',
        exec: '服务器未接受请求或通道已关闭。',
        busy: '此会话仍有任务运行。',
        invalid: '请求格式错误，已阻止执行。',
        stale: '配置已变化，请重新打开后核实。',
      }
      error.value = messages[String(e)] ?? '连接中断，执行结果未知，请核对远端状态。'
    } finally {
      running.value = false
      cancel = undefined
      lock(false)
    }
  }
  onBeforeUnmount(() => {
    void cancel?.()
  })
  return { running, connection, target, result, error, reset, execute, cancel: () => cancel?.() }
}
