<script setup lang="ts">
import type { DockSide, PanelName } from './model'
import { panelLabels } from './layout'
defineProps<{ panel: PanelName; side: DockSide }>()
const emit = defineEmits<{ change: [side: DockSide] }>()
function change(event: Event) {
  emit('change', (event.target as HTMLSelectElement).value as DockSide)
}
</script>
<template>
  <select
    class="dock-select"
    :aria-label="panelLabels[panel] + '停靠位置'"
    title="设置面板的停靠位置"
    :value="side"
    @change="change"
  >
    <option v-if="panel !== 'files'" value="dialog">弹窗</option>
    <option value="left">左侧</option>
    <option value="right">右侧</option>
    <option value="bottom">底部</option>
  </select>
</template>
<style scoped>
.dock-select {
  width: auto;
  min-width: 65px;
  max-width: 100px;
  font-size: 11px;
  padding: 4px 6px !important;
  background: var(--sub);
  border-color: var(--line);
  color: light-dark(#bed3e6, #225b83);
}
</style>
