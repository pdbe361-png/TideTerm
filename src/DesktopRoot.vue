<script setup lang="ts">
import { uiMessage, uiText } from './i18n'
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { LockKeyhole } from 'lucide-vue-next'
import App from './App.vue'
import { setLanguage, uiLanguage } from './i18n'
import {
  isLocked,
  checkHello,
  helloDescription,
  lockError,
  refreshSecurity,
  securityStatus,
  unlockApplication,
  unlockWithHello,
  updateSecurity,
  type SecurityStatus,
  type HelloAvailability,
} from './stability/security'

const started = ref(false),
  password = ref(''),
  error = ref(''),
  busy = ref(false)
const dialog = ref<HTMLDialogElement>(),
  input = ref<HTMLInputElement>()
const application = ref<InstanceType<typeof App>>()
const closePrompt = ref(false)
const exiting = ref(false)
const helloAvailability = ref<HelloAvailability>()
let timer: number | undefined,
  unlisten: (() => void) | undefined,
  polling = false,
  disposed = false

async function refresh() {
  if (polling) return
  polling = true
  try {
    await refreshSecurity()
    if (!securityStatus.value?.locked) error.value = ''
  } catch (reason) {
    if (!securityStatus.value) error.value = lockError(reason)
  } finally {
    polling = false
  }
}
watch(
  securityStatus,
  async (status) => {
    if (!status) return
    if (!status.locked) {
      started.value = true
      password.value = ''
      closePrompt.value = false
      dialog.value?.close()
    } else if (!dialog.value?.open) {
      error.value = ''
      await nextTick()
      if (isLocked.value && !dialog.value?.open) {
        dialog.value?.showModal()
        input.value?.focus()
      }
    }
  },
  { immediate: true },
)
watch(
  () => isLocked.value && !!securityStatus.value?.helloEnabled,
  async (active) => {
    helloAvailability.value = undefined
    if (active) {
      const availability = await checkHello().catch(() => 'unavailable' as const)
      if (isLocked.value && securityStatus.value?.helloEnabled)
        helloAvailability.value = availability
    }
  },
  { immediate: true },
)

async function unlock() {
  if (busy.value || exiting.value || !password.value || securityStatus.value?.retrySeconds) return
  busy.value = true
  const value = password.value
  password.value = ''
  error.value = ''
  try {
    await unlockApplication(value)
  } catch (reason) {
    error.value = lockError(reason)
    await refresh()
  } finally {
    busy.value = false
    if (isLocked.value) input.value?.focus()
  }
}
async function unlockHello() {
  if (busy.value || exiting.value || helloAvailability.value !== 'available') return
  busy.value = true
  password.value = ''
  error.value = ''
  try {
    await unlockWithHello(uiLanguage.value === 'en-US')
  } catch (reason) {
    error.value = lockError(reason)
    await refresh()
  } finally {
    busy.value = false
    if (isLocked.value) input.value?.focus()
  }
}
function requestExit() {
  closePrompt.value = true
}
async function exitLocked() {
  if (exiting.value) return
  exiting.value = true
  error.value = ''
  try {
    await application.value?.rememberWindowLayout()
    await invoke('shutdown_sessions').catch(() => {})
    await getCurrentWindow().destroy()
  } catch {
    error.value = '窗口关闭失败，请重试。'
    exiting.value = false
  }
}
onMounted(() => {
  window.addEventListener('tideterm-locked-close', requestExit)
  void invoke<string>('ui_language')
    .then(setLanguage)
    .catch(() => {})
    .finally(refresh)
  void listen<SecurityStatus>('application-lock', ({ payload }) => updateSecurity(payload))
    .then((remove) => {
      if (disposed) remove()
      else unlisten = remove
    })
    .catch(() => {})
  timer = window.setInterval(() => void refresh(), 1000)
})
onUnmounted(() => {
  disposed = true
  clearInterval(timer)
  unlisten?.()
  window.removeEventListener('tideterm-locked-close', requestExit)
})
</script>

<template>
  <div class="desktop-root">
    <div
      v-if="started"
      class="desktop-content"
      :class="{ 'lock-hidden': isLocked }"
      :inert="isLocked"
    >
      <div id="workspace-overlays" />
      <App ref="application" />
    </div>
    <div v-if="!started && !securityStatus" class="lock-loading">
      <span>{{ uiMessage(error) || uiText('正在读取安全设置…') }}</span>
      <button v-if="error" class="ghost" @click="refresh">{{ uiText('重试') }}</button>
    </div>
    <dialog
      v-if="isLocked"
      ref="dialog"
      class="app-lock"
      :aria-label="uiText('TideTerm 已锁定')"
      @cancel.prevent
    >
      <form class="lock-card" @submit.prevent="unlock">
        <LockKeyhole :size="34" />
        <h1>{{ uiText('TideTerm 已锁定') }}</h1>
        <p>{{ uiText('输入主密码解锁应用。') }}</p>
        <label>
          {{ uiText('主密码') }}
          <input
            ref="input"
            v-model="password"
            type="password"
            autocomplete="current-password"
            :disabled="busy || exiting"
          />
        </label>
        <p v-if="error" role="alert" class="lock-error">{{ uiMessage(error) }}</p>
        <p v-if="securityStatus?.retrySeconds" class="lock-error">
          {{ securityStatus.retrySeconds }} {{ uiText('秒后可重试。') }}
        </p>
        <button
          class="primary"
          type="submit"
          :disabled="busy || exiting || !password || !!securityStatus?.retrySeconds"
        >
          {{ busy ? uiText('正在验证…') : uiText('解锁') }}
        </button>
        <template v-if="securityStatus?.helloEnabled">
          <button
            type="button"
            class="ghost"
            :disabled="busy || exiting || helloAvailability !== 'available'"
            @click="unlockHello"
          >
            {{ uiText('使用 Windows Hello 解锁') }}
          </button>
          <p v-if="helloAvailability !== 'available'">
            {{ uiMessage(helloDescription(helloAvailability)) }}
          </p>
        </template>
        <button v-if="!closePrompt" class="ghost" type="button" @click="requestExit">
          {{ uiText('退出应用') }}
        </button>
        <template v-else>
          <p>{{ uiText('退出将断开当前窗口的连接，并结束后台任务。') }}</p>
          <div class="flex gap-2">
            <button class="ghost" type="button" :disabled="exiting" @click="closePrompt = false">
              {{ uiText('取消') }}
            </button>
            <button class="ghost" type="button" :disabled="exiting" @click="exitLocked">
              {{ exiting ? uiText('正在退出…') : uiText('确认退出') }}
            </button>
          </div>
        </template>
      </form>
    </dialog>
  </div>
</template>

<style>
.desktop-root,
.desktop-content {
  width: 100%;
  height: 100%;
}
.lock-hidden,
.lock-hidden dialog,
.lock-hidden dialog::backdrop {
  visibility: hidden !important;
  pointer-events: none !important;
}
.lock-hidden * {
  visibility: hidden !important;
}
.lock-loading {
  display: flex;
  width: 100%;
  height: 100%;
  gap: 14px;
  align-items: center;
  justify-content: center;
  color: var(--soft);
}
.app-lock {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 20px;
  color: inherit;
  background: var(--bg);
  border: 0;
}
.app-lock[open] {
  display: grid;
  place-items: center;
}
.app-lock::backdrop {
  background: var(--bg);
}
.lock-card {
  display: grid;
  gap: 15px;
  width: min(360px, 100%);
  padding: 28px;
  color: inherit;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 14px;
}
.lock-card > svg {
  color: var(--mint);
}
.lock-card h1 {
  font-size: 22px;
  font-weight: 650;
}
.lock-card p {
  color: var(--soft);
}
.lock-card label {
  display: grid;
  gap: 7px;
}
.lock-card input {
  width: 100%;
  border: 1px solid var(--line);
  background: var(--sub);
  border-radius: 6px;
  padding: 9px;
}
.lock-card .lock-error {
  color: light-dark(#a9323c, #f09d9d);
}
</style>
