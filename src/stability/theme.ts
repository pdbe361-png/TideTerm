import { onUnmounted, watch } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { Preferences } from '../terminal/preferences'

export function useUiTheme(current: () => Preferences['uiTheme']) {
  const media = window.matchMedia('(prefers-color-scheme: light)')
  function apply() {
    const value = current()
    document.documentElement.dataset.uiTheme =
      value === 'system' ? (media.matches ? 'light' : 'dark') : value
    if (isTauri())
      void getCurrentWindow()
        .setTheme(value === 'system' ? null : value)
        .catch(() => {})
  }
  watch(current, apply, { immediate: true })
  media.addEventListener('change', apply)
  onUnmounted(() => media.removeEventListener('change', apply))
}
