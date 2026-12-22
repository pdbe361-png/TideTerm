<script setup lang="ts">
import { ref, nextTick } from 'vue'
import { uiText } from '../i18n'
import LiveLogs from './LiveLogs.vue'
import LogSnapshot from './LogSnapshot.vue'
const emit = defineEmits<{ analyze: [text: string] }>()
const live = ref(true),
  snapshot = ref<InstanceType<typeof LogSnapshot>>()
async function read() {
  live.value = false
  await nextTick()
  snapshot.value?.refresh()
}
</script>
<template>
  <div class="op-row">
    <button :class="{ on: live }" @click="live = true">{{ uiText('实时日志中心') }}</button>
    <button v-if="live" @click="read">{{ uiText('读取终端') }}</button>
    <button v-else class="on" @click="live = false">{{ uiText('终端日志快照') }}</button>
  </div>
  <LiveLogs v-if="live" @analyze="emit('analyze', $event)" />
  <LogSnapshot v-else ref="snapshot" />
</template>
