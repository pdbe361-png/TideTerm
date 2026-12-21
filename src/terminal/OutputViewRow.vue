<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, ChevronRight } from 'lucide-vue-next'
import { uiText } from '../i18n'
import { displayTime } from './lineTimeline'
import { formatOutput, type OutputMode, type ViewRow } from './outputViewModel'
import type { DisplayPart } from './jsonOutput'

const props = defineProps<{
  row: ViewRow
  mode: OutputMode
  count?: number
  folded?: boolean
  numbers: boolean
  timestamps: boolean
  context?: boolean
  located?: boolean
}>()
const emit = defineEmits<{ toggle: [] }>()
const text = computed(() => props.row.text)
const formatted = computed(() => formatOutput(text.value, props.mode))
const parts = computed<DisplayPart[]>(() => {
  const value = formatted.value.parts
  return value.length > 450 ? [{ text: value.map((part) => part.text).join('') }] : value
})
</script>

<template>
  <div
    class="output-row"
    :class="{ 'command-row': count, 'context-row': context, 'located-output': located }"
    :data-line="row.meta?.number"
    :data-context="context || undefined"
    :title="context ? uiText('命令上下文') : undefined"
  >
    <span v-if="timestamps" class="received-time">{{ displayTime(row.meta?.time) }}</span>
    <span v-if="numbers" class="line-number">{{ row.meta?.number ?? '·' }}</span>
    <button
      v-if="count"
      class="fold-toggle"
      :aria-expanded="!folded"
      :aria-label="uiText(folded ? '展开此段输出' : '折叠此段输出')"
      @click="emit('toggle')"
    >
      <ChevronRight v-if="folded" :size="15" />
      <ChevronDown v-else :size="15" />
    </button>
    <span v-else class="fold-placeholder"></span>
    <div v-if="formatted.log" class="structured-log">
      <span v-if="formatted.log.timestamp" class="log-time">{{ formatted.log.timestamp }}</span>
      <b :data-tone="formatted.log.tone" class="log-level">{{ formatted.log.level }}</b>
      <span class="log-message">{{ formatted.log.message }}</span>
      <code v-if="formatted.log.extra" class="log-extra">{{ formatted.log.extra }}</code>
    </div>
    <div v-else class="output-text">
      <span v-for="(part, index) in parts" :key="index" :data-tone="part.tone">
        {{ part.text }}
      </span>
      <span v-if="folded && count" class="fold-count">{{ count }} {{ uiText('行已折叠') }}</span>
    </div>
  </div>
</template>

<style scoped>
.output-row {
  display: flex;
  align-items: flex-start;
  min-height: 24px;
  gap: 4px;
  padding: 2px 12px 2px 8px;
  font:
    12px/20px Consolas,
    'Microsoft YaHei UI',
    monospace;
}
.output-row:hover {
  background: light-dark(#e8eff6, #151f2c);
}
.received-time,
.line-number,
.fold-placeholder,
.fold-toggle {
  flex: none;
  user-select: none;
}
.received-time {
  color: var(--output-muted);
  width: var(--gutter-time-width, 70px);
  font-size: 12px;
}
.line-number {
  text-align: right;
  width: var(--gutter-number-width, 16px);
  font-size: 12px;
  color: var(--output-key);
}
.fold-placeholder,
.fold-toggle {
  width: 16px;
  height: 20px;
}
.fold-toggle {
  display: grid;
  place-items: center;
  color: var(--output-key);
  border-radius: 4px;
}
.fold-toggle:hover {
  background: light-dark(#dce7f1, #23384a);
}
.output-text,
.structured-log {
  flex: 1;
  min-width: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
.command-row {
  background: light-dark(#eaf2f3, #142522);
}
.command-row .output-text {
  color: var(--output-success);
}
.context-row {
  opacity: 0.72;
}
.located-output {
  outline: 1px solid var(--mint);
  outline-offset: -1px;
  background: var(--highlight);
}
.fold-count {
  margin-left: 10px;
  color: var(--output-muted);
  font-size: 11px;
  padding: 1px 6px;
  border: 1px solid var(--line);
  border-radius: 4px;
}
.structured-log {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}
.log-time {
  color: var(--output-muted);
}
.log-level {
  flex: none;
  min-width: 45px;
  letter-spacing: 0.03em;
  color: var(--output-key);
}
.log-message {
  flex: 1;
  min-width: 120px;
}
.log-extra {
  width: 100%;
  color: var(--output-muted);
  font-size: 11px;
  padding-left: 0;
}
[data-tone='key'] {
  color: var(--output-key);
}
[data-tone='string'],
[data-tone='success'] {
  color: var(--output-success);
}
[data-tone='number'] {
  color: var(--output-number);
}
[data-tone='literal'],
[data-tone='warn'] {
  color: var(--output-warn);
}
[data-tone='info'] {
  color: var(--output-info);
}
[data-tone='debug'] {
  color: var(--output-muted);
}
[data-tone='error'] {
  color: var(--output-error);
}
</style>
