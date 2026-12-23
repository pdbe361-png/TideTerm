<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import type { DockSide, PanelName } from './model'
import type { Zone } from './layout'
import { panelLabels } from './layout'
import ResizeHandle from './ResizeHandle.vue'
import DockSelect from './DockSelect.vue'
const props = defineProps<{
  panel: PanelName
  side: DockSide
  zone?: Zone
  members: PanelName[]
  visible: boolean
  full?: boolean
  floating?: boolean
  value: number
  limit: number
  zoom: number
}>()
const emit = defineEmits<{
  select: [panel: PanelName]
  dock: [panel: PanelName, side: DockSide]
  preview: [panel: PanelName, axis: 'width' | 'height', value: number]
  commit: [panel: PanelName, axis: 'width' | 'height', value: number]
  cancel: [panel: PanelName]
}>()
const axis = () => (props.zone === 'bottom' ? 'height' : 'width')
</script>
<template>
  <aside
    v-show="visible"
    class="workspace-dock"
    :class="{ 'full-file': full, 'floating-dock': floating }"
    :data-docked-panel="panel"
    :data-dock-zone="zone"
    :style="{ gridArea: zone }"
  >
    <div v-if="!full" class="dock-bar">
      <div class="dock-tabs" role="tablist" :aria-label="uiText('停靠面板')">
        <button
          v-for="member in members"
          :key="member"
          type="button"
          role="tab"
          :aria-selected="panel === member"
          :class="{ selected: panel === member }"
          @click="emit('select', member)"
        >
          {{ uiMessage(panelLabels[member]) }}
        </button>
      </div>
      <small
        v-if="!floating && side !== zone"
        :title="uiText('窄窗口临时停靠底部，窗口加宽后恢复')"
      >
        {{ uiText('窄窗') }}
      </small>
      <DockSelect :panel="panel" :side="side" @change="emit('dock', panel, $event)" />
    </div>
    <div class="dock-content"><slot /></div>
    <ResizeHandle
      v-if="visible && !full && zone && limit >= (zone === 'bottom' ? 110 : 220)"
      :label="uiText('调整') + uiMessage(panelLabels[panel]) + uiText('尺寸')"
      :edge="zone === 'bottom' ? 'top' : zone === 'left' ? 'right' : 'left'"
      :value="value"
      :min="zone === 'bottom' ? 110 : 220"
      :max="limit"
      :zoom="zoom"
      @preview="emit('preview', panel, axis(), $event)"
      @commit="emit('commit', panel, axis(), $event)"
      @cancel="emit('cancel', panel)"
    />
  </aside>
</template>
<style scoped>
.workspace-dock {
  position: relative;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--panel);
  border: 1px solid var(--line);
  display: flex;
  flex-direction: column;
}
.dock-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 33px;
  flex: none;
  background: light-dark(#f4f7fa, #131d29);
  border-bottom: 1px solid var(--line);
  padding: 3px 8px;
}
.dock-tabs {
  display: flex;
  flex: 1;
  overflow: auto;
  scrollbar-width: none;
  gap: 4px;
  min-width: 0;
}
.dock-tabs button {
  padding: 4px 7px;
  font-size: 11px;
  color: var(--soft);
  border-radius: 4px;
  flex: none;
}
.dock-tabs button.selected {
  color: var(--mint);
  background: light-dark(#e9f0f6, #233740);
}
.dock-bar small {
  color: var(--soft);
  font-size: 10px;
  white-space: nowrap;
}
.dock-content {
  min-height: 0;
  min-width: 0;
  flex: 1;
  overflow: auto;
  position: relative;
}
.workspace-dock.full-file {
  position: absolute;
  inset: 0;
  z-index: 7;
  display: flex;
  border: 0;
}
.workspace-dock.floating-dock {
  position: absolute;
  z-index: 8;
  top: 8px;
  right: 8px;
  bottom: 8px;
  width: min(530px, calc(100% - 16px));
  border-radius: 10px;
  box-shadow: 0 12px 40px #0005;
}
</style>
