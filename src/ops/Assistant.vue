<script setup lang="ts">
import { ref, watch } from 'vue'
import { uiText } from '../i18n'
import type { Id } from '../ipc'
import { PanelRightOpen, X } from 'lucide-vue-next'
import LocalAssistant from './LocalAssistant.vue'
import AiChat from './AiChat.vue'
const props = defineProps<{
  draft?: string
  draftVersion?: number
  draftId?: Id
  docked?: boolean
}>()
const emit = defineEmits<{
  attach: [connection: string, command: string]
  dock: [text: string]
  close: []
}>()
const online = ref(!!props.draft || !!props.docked)
watch(
  () => [props.draft, props.draftVersion],
  () => {
    if (props.draft) online.value = true
  },
)
</script>
<template>
  <section
    class="assistant-view"
    :class="{ 'assistant-docked': docked, 'assistant-online': online }"
  >
    <div class="assistant-nav op-row">
      <button :class="{ on: !online }" @click="online = false">{{ uiText('离线诊断') }}</button>
      <button :class="{ on: online }" @click="online = true">{{ uiText('AI 对话') }}</button>
      <span class="grow"></span>
      <button
        v-if="docked"
        class="icon"
        :aria-label="uiText('关闭 AI 助手')"
        :title="uiText('关闭 AI 助手')"
        @click="emit('close')"
      >
        <X :size="16" />
      </button>
      <button v-else class="ghost" @click="emit('dock', draft || '')">
        <PanelRightOpen :size="15" />
        {{ uiText('打开常驻 AI') }}
      </button>
    </div>
    <AiChat
      v-if="online"
      :draft="draft"
      :draft-version="draftVersion"
      :draft-id="draftId"
      :docked="docked"
      @attach="(connection, command) => emit('attach', connection, command)"
    />
    <LocalAssistant v-else />
  </section>
</template>
<style scoped>
.assistant-view {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  min-height: 0;
}
.assistant-docked {
  height: 100%;
  min-height: 0;
  overflow: auto;
  container-type: size;
  gap: 6px;
  padding: 8px;
  font-size: 13px;
}
.assistant-docked.assistant-online {
  overflow: hidden;
}
.assistant-nav {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  flex: none;
}
.assistant-docked :deep(button:not(.icon)) {
  min-height: 29px;
  padding: 5px 8px;
  font-size: 12px;
  gap: 4px;
}
.assistant-docked :deep(.op-row) {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.assistant-docked :deep(.field) {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.assistant-docked :deep(input),
.assistant-docked :deep(select),
.assistant-docked :deep(textarea) {
  min-width: 0;
  font-size: 12px;
}
.assistant-docked :deep(p),
.assistant-docked :deep(small) {
  color: var(--soft);
}
.assistant-docked :deep([role='alert']) {
  color: light-dark(#a12f35, #ffb5aa);
}
.assistant-docked :deep([role='status']) {
  color: var(--mint);
}
.assistant-docked :deep(.ai-grid) {
  grid-template-columns: minmax(0, 1fr);
}
</style>
