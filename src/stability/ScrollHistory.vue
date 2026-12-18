<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { displayTabName } from '../sessions/navigation'
import { ref, onBeforeUnmount } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { Tab } from '../sessions/store'
import '../files/file-tools.css'
const { tab } = defineProps<{ tab: Tab }>()
const emit = defineEmits<{ warn: [message: string] }>()
const id = { tabId: tab.tabId, connectionId: tab.connectionId }
const box = ref<HTMLDialogElement>(),
  agree = ref(false),
  clearing = ref(false),
  busy = ref(false),
  error = ref(''),
  body = ref(''),
  before = ref<number>()
const call = (op: string, args = {}) =>
  invoke<{ text: string; before?: number }>('scroll_history', { id, op, ...args })
const encoder = new TextEncoder()
let decoder = new TextDecoder(),
  length = 0,
  pending = '',
  writing: Promise<void> | undefined,
  timer: ReturnType<typeof setInterval> | undefined,
  closed = false
function reset() {
  tab.rolling = false
  clearInterval(timer)
  pending = ''
  length = 0
  decoder = new TextDecoder()
}
function failed() {
  reset()
  void call('stop').catch(() => {})
  error.value = '磁盘回滚已停止，部分输出未保存。'
  if (!closed) emit('warn', error.value)
}
function flush() {
  if (!pending || writing) return writing
  const text = pending
  pending = ''
  length = 0
  writing = call('append', { text })
    .then(() => {})
    .catch(failed)
    .finally(() => {
      writing = undefined
    })
  return writing
}
function feed(chunk: Uint8Array) {
  if (!tab.rolling) return
  const next = decoder.decode(chunk, { stream: true })
  const size = encoder.encode(next).length
  if (size > 60000) {
    failed()
    return
  }
  if (length + size > 60000) {
    if (writing) {
      failed()
      return
    }
    void flush()
  }
  pending += next
  length += size
}
async function perform(op: string, cursor?: number) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  clearing.value = false
  try {
    if (op === 'start') {
      if (!agree.value || tab.rolling) return
      await call('start')
      if (closed) return
      tab.rolling = true
      agree.value = false
      timer = setInterval(() => void flush(), 1000)
    } else if (op === 'stop') {
      tab.rolling = false
      clearInterval(timer)
      await writing
      await flush()
      await call('stop')
      reset()
    } else if (op === 'clear') await call('clear')
    if (closed || !box.value?.open) return
    const page = await call('read', { before: cursor })
    if (closed || !box.value?.open) return
    before.value = page.before
    // Render inert text only. Never replay output into a terminal.
    body.value = page.text
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  } catch {
    body.value = ''
    error.value = '记录损坏、会话信息变化或本机存储不可用。'
  } finally {
    busy.value = false
  }
}
function open() {
  box.value?.showModal()
  void perform('read')
}
function dismiss() {
  box.value?.close()
  body.value = ''
  agree.value = false
  clearing.value = false
}
onBeforeUnmount(() => {
  closed = true
  reset()
})
defineExpose({ open, feed })
</script>
<template>
  <dialog
    class="file-modal panel scroll-history"
    ref="box"
    :aria-label="uiText('磁盘回滚记录')"
    @cancel.prevent="dismiss"
  >
    <header>
      <h2>{{ uiText('磁盘回滚') }}</h2>
      <span class="truncate">{{ displayTabName(tab) }}</span>
      <button class="ghost" @click="dismiss">{{ uiText('关闭回滚窗口') }}</button>
    </header>
    <p>
      {{
        uiText(
          '仅记录本次连接开启后的远端输出，可能包含回显的口令和业务数据。使用 Windows 账户加密，24 小时后过期，每个会话最多 128 段，全库 1024 段。断开时可能丢失最后一秒。',
        )
      }}
    </p>
    <div class="controls">
      <template v-if="!tab.rolling">
        <label>
          <input type="checkbox" v-model="agree" />
          {{ uiText('我了解输出可能含有敏感信息') }}
        </label>
        <button class="primary" :disabled="!agree || busy" @click="perform('start')">
          {{ uiText('开始记录') }}
        </button>
        <button v-if="!clearing" :disabled="busy" @click="clearing = true">
          {{ uiText('清除本会话记录') }}
        </button>
        <button v-else :disabled="busy" @click="perform('clear')">
          {{ uiText('确认清除记录') }}
        </button>
      </template>
      <button v-else :disabled="busy" @click="perform('stop')">{{ uiText('停止并保存') }}</button>
      <button :disabled="busy" @click="perform('read')">{{ uiText('读取最新') }}</button>
      <button :disabled="busy || !before" @click="perform('read', before)">
        {{ uiText('更早记录') }}
      </button>
    </div>
    <p v-if="error" role="alert">{{ uiMessage(error) }}</p>
    <pre v-else>{{ body || (busy ? uiText('读取中…') : uiText('暂无记录')) }}</pre>
  </dialog>
</template>
<style scoped>
.scroll-history {
  width: min(790px, 93vw);
}
header,
.controls label {
  display: flex;
  align-items: center;
  gap: 9px;
}
header h2 {
  margin: 0;
}
header span {
  flex: 1;
  color: light-dark(#33485d, #9db3cb);
}
.scroll-history p {
  color: light-dark(#33485d, #a7b9cc);
  margin: 14px 0;
  line-height: 1.65;
}
.controls label {
  margin: 0;
  flex-direction: row;
}
.controls button:not(.primary) {
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 7px 9px;
}
.controls {
  margin-bottom: 12px;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow: auto;
  height: 36vh;
  background: light-dark(#ffffff, #0c121a);
  color: light-dark(#225b83, #dceaff);
  padding: 12px;
  border-radius: 6px;
  user-select: text;
}
[role='alert'] {
  color: light-dark(#835915, #ffb489);
}
</style>
