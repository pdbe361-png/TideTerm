<script setup lang="ts">
import { uiMessage, uiText } from '../i18n'
import { computed, onBeforeUnmount } from 'vue'
import { clamp } from './layout'
const props = defineProps<{
  label: string
  edge: 'left' | 'right' | 'top'
  value: number
  min: number
  max: number
  zoom: number
}>()
const emit = defineEmits<{ preview: [value: number]; commit: [value: number]; cancel: [] }>()
const vertical = computed(() => props.edge === 'top')
const sign = computed(() => (props.edge === 'right' ? 1 : -1))
let pointer: number | undefined
let origin = 0,
  base = 0,
  latest = 0
function coordinate(e: PointerEvent) {
  return vertical.value ? e.clientY : e.clientX
}
function down(e: PointerEvent) {
  if (e.button !== 0 || props.max < props.min) return
  e.preventDefault()
  e.stopPropagation()
  pointer = e.pointerId
  origin = coordinate(e)
  base = latest = props.value
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function move(e: PointerEvent) {
  if (e.pointerId !== pointer) return
  latest = Math.round(
    clamp(base + (sign.value * (coordinate(e) - origin)) / props.zoom, props.min, props.max),
  )
  emit('preview', latest)
}
function up(e: PointerEvent) {
  if (e.pointerId !== pointer) return
  move(e)
  pointer = undefined
  emit('commit', latest)
}
function cancel() {
  if (pointer === undefined) return
  pointer = undefined
  emit('cancel')
}
function key(e: KeyboardEvent) {
  if (props.max < props.min) return
  const delta = vertical.value
    ? e.key === 'ArrowUp'
      ? -16
      : e.key === 'ArrowDown'
        ? 16
        : 0
    : e.key === 'ArrowLeft'
      ? -16
      : e.key === 'ArrowRight'
        ? 16
        : 0
  if (!delta && e.key !== 'Home' && e.key !== 'End') return
  e.preventDefault()
  e.stopPropagation()
  const next =
    e.key === 'Home'
      ? props.min
      : e.key === 'End'
        ? props.max
        : clamp(props.value + delta * sign.value, props.min, props.max)
  emit('commit', Math.round(next))
}
onBeforeUnmount(cancel)
</script>
<template>
  <div
    class="resize-handle"
    :class="edge"
    role="separator"
    tabindex="0"
    :aria-label="uiMessage(label)"
    :aria-orientation="vertical ? 'horizontal' : 'vertical'"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-valuenow="value"
    :title="uiText('拖动或使用方向键调整尺寸')"
    @pointerdown="down"
    @pointermove="move"
    @pointerup="up"
    @lostpointercapture="cancel"
    @pointercancel="cancel"
    @keydown="key"
  />
</template>
<style scoped>
.resize-handle {
  position: absolute;
  z-index: 9;
  touch-action: none;
  background: transparent;
  transition: background 0.12s;
  outline: none;
}
.resize-handle:hover,
.resize-handle:focus-visible,
.resize-handle:active {
  background: var(--mint);
}
.resize-handle.left {
  inset: 0 auto 0 0;
  width: 5px;
  cursor: col-resize;
}
.resize-handle.right {
  inset: 0 0 0 auto;
  width: 5px;
  cursor: col-resize;
}
.resize-handle.top {
  inset: 0 0 auto;
  height: 5px;
  cursor: row-resize;
}
</style>
