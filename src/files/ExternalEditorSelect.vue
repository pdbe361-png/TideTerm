<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import {
  editorNames,
  type AvailableEditors,
  type EditorKind,
  type ExternalEditor,
} from './external-editor'

defineProps<{ disabled?: boolean }>()
const editor = defineModel<ExternalEditor>({ required: true })
const available = ref<AvailableEditors>()
const picking = ref(false)
const error = ref(false)
const kind = computed({
  get: () => editor.value.kind,
  set: (value: EditorKind) => {
    editor.value = { ...editor.value, kind: value }
    error.value = false
  },
})

function name(value: EditorKind) {
  const title = uiText(editorNames[value])
  return value !== 'custom' && available.value && !available.value[value]
    ? title + ' · ' + uiText('未检测到')
    : title
}

async function choose() {
  if (picking.value) return
  picking.value = true
  error.value = false
  try {
    const path = await invoke<string | null>('choose_local_editor')
    if (path) editor.value = { kind: 'custom', path }
  } catch {
    error.value = true
  } finally {
    picking.value = false
  }
}

onMounted(async () => {
  available.value = await invoke<AvailableEditors>('local_editors').catch(() => undefined)
})
</script>

<template>
  <div class="external-editor-select">
    <label>
      {{ uiText('本地编辑器') }}
      <select v-model="kind" :disabled="disabled || picking" :aria-label="uiText('本地编辑器')">
        <option v-for="(_, key) in editorNames" :key="key" :value="key">{{ name(key) }}</option>
      </select>
    </label>
    <div v-if="editor.kind === 'custom'" class="external-editor-path">
      <input
        :value="editor.path"
        :aria-label="uiText('本地编辑器程序路径')"
        :placeholder="uiText('请选择编辑器 EXE 程序')"
        readonly
      />
      <button type="button" :disabled="disabled || picking" class="ghost" @click="choose">
        {{ uiText('选择程序…') }}
      </button>
    </div>
    <small v-if="error" role="alert">{{ uiText('无法使用所选编辑器程序。') }}</small>
  </div>
</template>

<style scoped>
.external-editor-select {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.external-editor-select label,
.external-editor-path {
  display: flex;
  flex-direction: row;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.external-editor-select select {
  min-width: 160px;
}
.external-editor-path input {
  flex: 1;
  min-width: 120px;
  max-width: 100%;
}
.external-editor-path button {
  flex: none;
  white-space: nowrap;
}
.external-editor-select small {
  color: var(--danger);
}
</style>
