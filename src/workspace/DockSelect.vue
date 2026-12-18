<script setup lang="ts">
import { uiMessage, uiText } from '../i18n'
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
    :aria-label="uiMessage(panelLabels[panel] + '停靠位置')"
    :title="uiText('设置面板的停靠位置')"
    :value="side"
    @change="change"
  >
    <option v-if="panel !== 'files'" value="dialog">{{ uiText('弹窗') }}</option>
    <option value="left">{{ uiText('左侧') }}</option>
    <option value="right">{{ uiText('右侧') }}</option>
    <option value="bottom">{{ uiText('底部') }}</option>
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
  color: light-dark(#225b83, #bed3e6);
}
</style>
