<script setup lang="ts">
import { ref, watch } from 'vue'
import { uiText } from '../i18n'
import LocalAssistant from './LocalAssistant.vue'
import AiChat from './AiChat.vue'
const props = defineProps<{ draft?: string }>()
const emit = defineEmits<{ attach: [connection: string, command: string] }>()
const online = ref(!!props.draft)
watch(
  () => props.draft,
  (value) => {
    if (value) online.value = true
  },
)
</script>
<template>
  <div class="op-row">
    <button :class="{ on: !online }" @click="online = false">{{ uiText('离线诊断') }}</button>
    <button :class="{ on: online }" @click="online = true">{{ uiText('AI 对话') }}</button>
  </div>
  <AiChat
    v-if="online"
    :draft="draft"
    @attach="(connection, command) => emit('attach', connection, command)"
  />
  <LocalAssistant v-else />
</template>
