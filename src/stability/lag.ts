import { onUnmounted, shallowRef } from 'vue'
import { invoke, isTauri } from '@tauri-apps/api/core'
export type Lag = { ms: number; time: number; tabs: number }
export function useLag(count: () => number) {
  const events = shallowRef<Lag[]>([])
  let last = performance.now(),
    wasHidden = document.hidden
  const timer = setInterval(() => {
    const t = performance.now(),
      ms = Math.round(t - last - 500)
    if (!wasHidden && !document.hidden && ms >= 250 && ms <= 15000) {
      const tabs = count()
      events.value = [{ ms, tabs, time: Date.now() }, ...events.value.slice(0, 19)]
      if (isTauri()) void invoke('report_lag', { ms, tabs }).catch(() => {})
    }
    wasHidden = document.hidden
    last = t
  }, 500)
  onUnmounted(() => clearInterval(timer))
  return events
}
