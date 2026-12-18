<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { computed, nextTick, onMounted, ref } from 'vue'
import { tabPreviewInfo } from './tabs'
import type { Tab } from './store'
const props = defineProps<{ tab: Tab; anchor: HTMLElement }>()
const info = computed(() => tabPreviewInfo(props.tab))
const card = ref<HTMLElement>(),
  left = ref(0),
  top = ref(0),
  visible = ref(false)
onMounted(async () => {
  await nextTick()
  if (!card.value || !props.anchor.isConnected) return
  const bounds = props.anchor.getBoundingClientRect()
  const { width, height } = card.value.getBoundingClientRect()
  left.value = Math.max(6, Math.min(bounds.left, window.innerWidth - width - 6))
  top.value =
    bounds.bottom + height + 6 <= window.innerHeight
      ? bounds.bottom + 6
      : Math.max(6, bounds.top - height - 6)
  visible.value = true
})
</script>
<template>
  <Teleport to="#workspace-overlays">
    <div
      ref="card"
      class="tab-preview"
      role="tooltip"
      :id="'tab-preview-' + tab.tabId"
      :style="{ left: left + 'px', top: top + 'px', visibility: visible ? 'visible' : 'hidden' }"
    >
      <div class="preview-title">
        <i class="dot" :class="tab.dormant ? 'idle' : tab.phase" />
        <b>{{ info.name }}</b>
      </div>
      <div class="preview-details">
        <span>{{ uiText('连接') }}</span>
        <strong>{{ uiMessage(info.type) }} · {{ uiMessage(info.status) }}</strong>
        <template v-if="info.latency">
          <span>{{ uiText('SSH 心跳') }}</span>
          <strong>{{ uiMessage(info.latency) }}</strong>
        </template>
        <template v-if="info.dimensions">
          <span>{{ uiText('终端尺寸') }}</span>
          <strong>{{ info.dimensions }}</strong>
        </template>
        <template v-if="info.environment">
          <span>{{ uiText('环境') }}</span>
          <strong>{{ uiMessage(info.environment) }}</strong>
        </template>
      </div>
      <div
        class="preview-flags"
        v-if="info.protected || info.pinned || info.transfer || info.unread"
      >
        <span v-if="info.protected">{{ uiText('已保护') }}</span>
        <span v-if="info.pinned">{{ uiText('已固定') }}</span>
        <span v-if="info.transfer">{{ uiText('文件传输中') }}</span>
        <span v-if="info.unread">{{ uiText('有新输出') }}</span>
      </div>
    </div>
  </Teleport>
</template>
<style scoped>
.tab-preview {
  position: fixed;
  z-index: 45;
  width: min(260px, 92vw);
  padding: 12px;
  pointer-events: none;
  background: light-dark(#f4f7fa, #15202d);
  color: light-dark(#225b83, #dce9f5);
  border: 1px solid light-dark(#c7d4e1, #3b4d64);
  border-radius: 8px;
  box-shadow: 0 10px 25px #03101b99;
  font-size: 12px;
}
.preview-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
}
.preview-title b {
  overflow-wrap: anywhere;
  font-size: 13px;
  font-weight: 650;
}
.preview-details {
  display: grid;
  grid-template-columns: 65px minmax(0, 1fr);
  gap: 5px 8px;
  align-items: baseline;
}
.preview-details span {
  color: var(--soft);
}
.preview-details strong {
  font-weight: 500;
  overflow-wrap: anywhere;
}
.preview-flags {
  border-top: 1px solid var(--line);
  margin-top: 8px;
  padding-top: 7px;
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  color: var(--mint);
}
</style>
