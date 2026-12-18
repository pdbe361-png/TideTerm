import { ref, onUnmounted } from 'vue'
import { invoke, isTauri } from '@tauri-apps/api/core'
export const offline = ref(!navigator.onLine)
export function useNetwork() {
  const now = ref(Date.now())
  const wakeRevision = ref(0)
  const network = (navigator as Navigator & { connection?: EventTarget }).connection
  let pending: ReturnType<typeof setTimeout> | undefined
  function probe() {
    clearTimeout(pending)
    pending = setTimeout(() => {
      if (offline.value) return
      wakeRevision.value++
      if (isTauri()) void invoke('probe_connections').catch(() => {})
    }, 400)
  }
  function up() {
    offline.value = !navigator.onLine
    probe()
  }
  function down() {
    offline.value = true
  }
  function resumed() {
    offline.value = !navigator.onLine
    probe()
  }
  function tick() {
    const old = now.value
    now.value = Date.now()
    if (Math.abs(now.value - old) > 15000) resumed()
  }
  window.addEventListener('online', up)
  window.addEventListener('offline', down)
  network?.addEventListener('change', probe)
  document.addEventListener('resume', resumed)
  const timer = setInterval(tick, 1000)
  onUnmounted(() => {
    clearInterval(timer)
    clearTimeout(pending)
    window.removeEventListener('online', up)
    window.removeEventListener('offline', down)
    network?.removeEventListener('change', probe)
    document.removeEventListener('resume', resumed)
  })
  return { now, offline, probe, wakeRevision }
}
