<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { Activity, X } from 'lucide-vue-next'
import type { Id } from '../ipc'
const props = defineProps<{ id: Id }>()
defineEmits<{ close: [] }>()
type Reading = [number, number][]
let timer: ReturnType<typeof setTimeout>,
  stopped = false,
  last: Reading | undefined,
  time = 0
const data = ref<{ label: string; percent?: number; value: string }[]>([]),
  failed = ref(false)
const ratio = (x: number, total: number) =>
  Math.max(0, Math.min(100, Math.round((100 * x) / total)))
const rate = (bytes: number) =>
  bytes >= 1048576
    ? (bytes / 1048576).toFixed(1) + ' MiB/s'
    : (Math.max(0, bytes) / 1024).toFixed(1) + ' KiB/s'
async function sample() {
  if (stopped) return
  failed.value = false
  try {
    const r = await invoke<Reading>('sample_system', { id: props.id })
    if (stopped) return
    const now = performance.now(),
      dt = (now - time) / 1000
    const [cpu, m, d, n] = r
    const delta = last ? cpu[0] - last[0][0] : 0
    const cpuP = last && delta > 0 ? ratio(delta - cpu[1] + last[0][1], delta) : undefined
    const memP = ratio(m[0] - m[1], m[0]),
      diskP = ratio(d[1], d[0])
    data.value = [
      { label: 'CPU', percent: cpuP, value: cpuP === undefined ? '采样中' : cpuP + '%' },
      { label: '内存', percent: memP, value: memP + '%' },
      { label: '磁盘 /', percent: diskP, value: diskP + '%' },
      {
        label: '网络',
        value: last
          ? '↓ ' + rate((n[0] - last[3][0]) / dt) + '　↑ ' + rate((n[1] - last[3][1]) / dt)
          : '采样中',
      },
    ]
    last = r
    time = now
    failed.value = false
    timer = setTimeout(sample, 3000)
  } catch {
    failed.value = true
  }
}
onMounted(sample)
onBeforeUnmount(() => {
  stopped = true
  clearTimeout(timer)
})
</script>
<template>
  <div class="metrics">
    <Activity :size="16" color="#65dfbc" />
    <template v-if="failed">
      <span>{{ uiText('无法采样，请确认 Linux 主机允许执行只读监控命令。') }}</span>
      <button @click="sample">{{ uiText('重试') }}</button>
    </template>
    <span v-else-if="!data.length">{{ uiText('正在读取 Linux 系统指标…') }}</span>
    <template v-else>
      <span v-for="m in data" :key="m.label">
        <small>{{ uiMessage(m.label) }}</small>
        {{ m.value }}
        <progress v-if="m.percent !== undefined" :value="m.percent" max="100" />
      </span>
    </template>
    <button
      class="icon"
      :title="uiText('停止监控')"
      :aria-label="uiText('停止监控')"
      @click="$emit('close')"
    >
      <X />
    </button>
  </div>
</template>
<style scoped>
.metrics {
  display: flex;
  align-items: center;
  gap: 18px;
  padding: 3px 14px;
  background: light-dark(#f4f7fa, #101f27);
  border-bottom: 1px solid var(--line);
  overflow-x: auto;
  white-space: nowrap;
  font-size: 12px;
  flex: none;
  font-variant-numeric: tabular-nums;
}
small {
  color: light-dark(#33485d, #abc1d0);
  font-size: 12px;
  margin-right: 4px;
}
button {
  margin-left: auto;
  flex: none;
}
progress {
  accent-color: var(--mint);
  width: 46px;
  height: 7px;
  vertical-align: middle;
  margin-left: 4px;
}
</style>
