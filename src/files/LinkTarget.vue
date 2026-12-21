<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import type { Id } from '../ipc'
const props = defineProps<{ id: Id; path: string; label: string }>()
const emit = defineEmits<{ close: []; navigate: [path: string, dir: boolean] }>()
type Target = { path: string; dir: boolean }
const dialog = ref<HTMLDialogElement>(),
  target = ref<Target>(),
  busy = ref(false),
  error = ref('')
async function resolve() {
  if (busy.value) return
  busy.value = true
  try {
    target.value = await invoke<Target>('file_link_target', { id: props.id, path: props.path })
  } catch {
    error.value = '无法解析链接或目标不可访问。'
  } finally {
    busy.value = false
  }
}
async function navigate() {
  if (busy.value || !target.value) return
  busy.value = true
  try {
    const current = await invoke<Target>('file_link_target', { id: props.id, path: props.path })
    if (current.path !== target.value.path || current.dir !== target.value.dir) {
      target.value = undefined
      error.value = '链接目标已变化，请重新打开核对。'
      return
    }
    emit('navigate', current.path, current.dir)
  } catch {
    error.value = '无法解析链接或目标不可访问。'
    target.value = undefined
  } finally {
    busy.value = false
  }
}
onMounted(() => {
  dialog.value?.showModal()
  void resolve()
})
</script>
<template>
  <dialog
    ref="dialog"
    class="panel file-modal"
    :aria-label="uiText('符号链接目标')"
    @cancel.prevent="emit('close')"
  >
    <h2>{{ uiText('符号链接目标') }}</h2>
    <p>{{ label }}</p>
    <p class="break-all">{{ path }}</p>
    <p v-if="busy" role="status">{{ uiText('正在核验目标…') }}</p>
    <p v-if="error" role="alert">{{ uiText(error) }}</p>
    <template v-if="target">
      <p class="target break-all">{{ target.path }} · {{ uiText(target.dir ? '目录' : '文件') }}</p>
      <p>{{ uiText('按解析后的真实路径浏览。文件链接将打开目标所在目录。') }}</p>
    </template>
    <div class="actions">
      <button class="ghost" @click="emit('close')">{{ uiText('取消') }}</button>
      <button :disabled="!target || busy" class="primary" @click="navigate">
        {{ uiText('打开链接目标') }}
      </button>
    </div>
  </dialog>
</template>
