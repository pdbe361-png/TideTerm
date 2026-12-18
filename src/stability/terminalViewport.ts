// Only panes that can be seen need host-size observation. The terminal buffer
// and connection remain live while a tab is in the background.
const observed = new Map<HTMLElement, () => void>()
let observer: ResizeObserver | undefined
let resolution: MediaQueryList | undefined
const visibility = new Set<() => void>()

export function refreshTerminalViewport() {
  for (const measure of observed.values()) measure()
}

function observeResolution() {
  resolution?.removeEventListener('change', onResolution)
  resolution = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
  resolution.addEventListener('change', onResolution)
}

function onResolution() {
  observeResolution()
  refreshTerminalViewport()
}

export function observeTerminalHost(host: HTMLElement, measure: () => void) {
  if (!observer) {
    observer = new ResizeObserver((entries) => {
      for (const entry of entries) observed.get(entry.target as HTMLElement)?.()
    })
    observeResolution()
  }
  observed.set(host, measure)
  observer.observe(host)
  return () => {
    if (observed.get(host) !== measure) return
    observed.delete(host)
    observer?.unobserve(host)
    if (!observed.size) {
      observer?.disconnect()
      observer = undefined
      resolution?.removeEventListener('change', onResolution)
      resolution = undefined
    }
  }
}

function dispatchVisibility() {
  for (const callback of visibility) callback()
}

export function watchTerminalVisibility(callback: () => void) {
  if (!visibility.size) document.addEventListener('visibilitychange', dispatchVisibility)
  visibility.add(callback)
  return () => {
    visibility.delete(callback)
    if (!visibility.size) document.removeEventListener('visibilitychange', dispatchVisibility)
  }
}

export function terminalViewportStats() {
  return { mounted: visibility.size, observed: observed.size }
}
