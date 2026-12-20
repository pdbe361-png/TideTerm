<script setup lang="ts">
import { uiText, uiMessage, uiAction } from '../i18n'
import { displayTabName } from './navigation'
import { ref, computed, onMounted } from 'vue'
import { useSessions, type Tab } from './store'
import { tabAddress, tabStatus } from './navigation'
import {
  adjacentTab,
  bulkCloseLabels,
  candidates,
  closePlan,
  orderTab,
  type CloseScope,
} from './tabs'
import Environment from './Environment.vue'
function saved(t: Tab) {
  const target = t.target
  return target.type === 'ssh' && s.profiles.some((p) => p.id === target.profile.id)
}
const props = defineProps<{
  tab: Tab
  scope?: CloseScope
  editorConnection?: string | readonly string[]
}>()
const emit = defineEmits<{ dismiss: []; detach: [tab: Tab]; closeMany: [tabs: Tab[]] }>()
const s = useSessions(),
  dialog = ref<HTMLDialogElement>()
const name = ref(props.tab.name),
  color = ref(props.tab.color || ''),
  pinned = ref(!!props.tab.pinned)
const colors = ['', '#66dfbc', '#7cb5ff', '#caa2ff', '#f5bf64', '#ff8995']
const labels = ['默认', '薄荷', '蓝色', '紫色', '橙色', '红色']
const scope = ref<CloseScope>(props.scope ?? 'other')
const targets = computed(() =>
  candidates(s.tabs, props.tab.tabId, scope.value, props.editorConnection),
)
const others = computed(() => candidates(s.tabs, props.tab.tabId, 'other', props.editorConnection))
const leftTab = computed(() => adjacentTab(s.tabs, props.tab.tabId, -1))
const rightTab = computed(() => adjacentTab(s.tabs, props.tab.tabId, 1))
function moveTab(step: -1 | 1) {
  const neighbor = adjacentTab(s.tabs, props.tab.tabId, step)
  if (neighbor) orderTab(s.tabs, props.tab.tabId, neighbor.tabId)
}
const plan = ref<ReturnType<typeof closePlan> | undefined>(
  props.scope ? closePlan(s.tabs, props.tab.tabId, props.scope, props.editorConnection) : undefined,
)
const changed = computed(
  () =>
    JSON.stringify(plan.value) !==
    JSON.stringify(closePlan(s.tabs, props.tab.tabId, scope.value, props.editorConnection)),
)
onMounted(() => dialog.value?.showModal())
function save() {
  if (!name.value.trim()) return
  Object.assign(props.tab, { name: name.value.trim(), color: color.value, pinned: pinned.value })
  s.tabs.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
  emit('dismiss')
}
function reviewOthers() {
  scope.value = 'other'
  plan.value = closePlan(s.tabs, props.tab.tabId, scope.value, props.editorConnection)
}
function confirmClose() {
  if (!plan.value?.length || changed.value) return
  const list = targets.value.slice()
  emit('closeMany', list)
  emit('dismiss')
}
function cancelPlan() {
  if (props.scope) emit('dismiss')
  else plan.value = undefined
}
</script>
<template>
  <dialog
    ref="dialog"
    class="tab-actions"
    :aria-label="uiText('标签管理')"
    @cancel.prevent="emit('dismiss')"
  >
    <header>
      <h2>{{ plan ? uiAction('确认', bulkCloseLabels[scope]) : uiText('标签管理') }}</h2>
      <button @click="emit('dismiss')" :aria-label="uiText('关闭标签管理')">✕</button>
    </header>
    <p v-if="!plan || ['other', 'left', 'right'].includes(scope)">
      {{ plan && ['other', 'left', 'right'].includes(scope) ? uiText('保留 · ') : ''
      }}{{ displayTabName(tab) }}
      <Environment v-if="tab.target.type === 'ssh'" :profile="tab.target.profile" />
      · {{ uiMessage(tabAddress(tab)) }}
    </p>
    <template v-if="!plan">
      <label>
        {{ uiText('临时名称') }}
        <input v-model="name" autofocus maxlength="72" @keydown.enter="save" />
      </label>
      <div class="swatches">
        <span>{{ uiText('颜色') }}</span>
        <button
          v-for="(c, i) in colors"
          :key="c"
          :aria-label="uiMessage(labels[i])"
          :title="uiMessage(labels[i])"
          :aria-pressed="color === c"
          :style="{ background: c || 'var(--line)' }"
          @click="color = c"
        >
          {{ color === c ? '✓' : '' }}
        </button>
      </div>
      <label>
        <input v-model="pinned" type="checkbox" />
        {{ uiText('固定到左侧') }}
      </label>
      <div class="tab-order-actions">
        <span>{{ uiText('标签顺序') }}</span>
        <button class="ghost" :disabled="!leftTab" @click="moveTab(-1)">
          {{ uiText('左移一位') }}
        </button>
        <button class="ghost" :disabled="!rightTab" @click="moveTab(1)">
          {{ uiText('右移一位') }}
        </button>
      </div>
      <p>
        {{
          uiText(
            '按住标签标题拖动即可排序，或聚焦标签后按 Alt+Shift+← / →。固定区和普通区分别排序，临时名称和颜色仅在本窗口有效。',
          )
        }}
      </p>
      <button class="window-action" @click="emit('detach', tab)">
        {{ saved(tab) ? uiText('在独立窗口打开离线副本') : uiText('新建独立窗口') }} ↗
      </button>
      <footer>
        <button :disabled="!others.length" @click="reviewOthers">
          {{ uiText('关闭其他标签') }}
        </button>
        <button class="primary" :disabled="!name.trim()" @click="save">
          {{ uiText('应用更改') }}
        </button>
      </footer>
    </template>
    <template v-else>
      <p>
        {{
          uiText(
            '固定、受保护、正在连接或有文件编辑、传输等活动任务的标签会保留。请核对是否有未保存的工作，关闭会断开下列连接。',
          )
        }}
      </p>
      <ul>
        <li v-for="t in targets" :key="t.tabId">
          <Environment v-if="t.target.type === 'ssh'" :profile="t.target.profile" />
          {{ displayTabName(t) }} · {{ uiMessage(tabAddress(t)) }} · {{ uiMessage(tabStatus(t)) }}
        </li>
      </ul>
      <p v-if="changed || !plan.length" role="alert">
        {{ uiText('可关闭的标签已变化，请重新核对。') }}
      </p>
      <footer>
        <button @click="cancelPlan">{{ props.scope ? uiText('取消') : uiText('返回') }}</button>
        <button class="primary" :disabled="changed || !plan.length" @click="confirmClose">
          {{ uiText('确认关闭') }} {{ plan.length }} {{ uiText('项') }}
        </button>
      </footer>
    </template>
  </dialog>
</template>
<style scoped>
.window-action {
  margin-top: 14px;
  color: var(--mint);
}
.tab-order-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
}
.tab-order-actions span {
  flex: 1;
}
.tab-actions {
  margin: auto;
  width: min(460px, calc(94vw / var(--ui-zoom, 1)));
  max-height: calc(94vh / var(--ui-zoom, 1));
  overflow: auto;
  padding: 21px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--panel);
  color: light-dark(#225b83, #e2edf6);
  box-shadow: 0 18px 54px #0008;
}
dialog::backdrop {
  background: #02081199;
}
header,
footer,
label,
.swatches {
  display: flex;
  align-items: center;
  gap: 12px;
}
header,
footer {
  justify-content: space-between;
}
label,
.swatches,
footer,
p {
  margin-top: 16px;
}
p,
li {
  font-size: 13px;
  line-height: 1.6;
  color: var(--soft);
  overflow-wrap: anywhere;
}
ul {
  max-height: calc(34vh / var(--ui-zoom, 1));
  overflow: auto;
  margin: 12px 0;
}
li {
  padding: 5px 0;
  border-bottom: 1px solid var(--line);
}
input:not([type='checkbox']) {
  flex: 1;
  min-width: 0;
}
.swatches button {
  width: 23px;
  height: 23px;
  border-radius: 50%;
  color: #081625;
  font-weight: 800;
}
.swatches button[aria-pressed='true'] {
  outline: 1px solid #fff;
  outline-offset: 3px;
}
.swatches button:first-of-type {
  color: white;
}
</style>
