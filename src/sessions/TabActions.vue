<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useSessions, type Tab } from './store'
import { tabAddress, tabStatus } from './navigation'
import { adjacentTab, candidates, closePlan, orderTab } from './tabs'
import Environment from './Environment.vue'
function saved(t: Tab) {
  const target = t.target
  return target.type === 'ssh' && s.profiles.some((p) => p.id === target.profile.id)
}
const props = defineProps<{ tab: Tab }>()
const emit = defineEmits<{ dismiss: []; detach: [tab: Tab]; closeMany: [tabs: Tab[]] }>()
const s = useSessions(),
  dialog = ref<HTMLDialogElement>()
const name = ref(props.tab.name),
  color = ref(props.tab.color || ''),
  pinned = ref(!!props.tab.pinned)
const colors = ['', '#66dfbc', '#7cb5ff', '#caa2ff', '#f5bf64', '#ff8995']
const labels = ['默认', '薄荷', '蓝色', '紫色', '橙色', '红色']
const others = computed(() => candidates(s.tabs, props.tab.tabId))
const leftTab = computed(() => adjacentTab(s.tabs, props.tab.tabId, -1))
const rightTab = computed(() => adjacentTab(s.tabs, props.tab.tabId, 1))
function moveTab(step: -1 | 1) {
  const neighbor = adjacentTab(s.tabs, props.tab.tabId, step)
  if (neighbor) orderTab(s.tabs, props.tab.tabId, neighbor.tabId)
}
const plan = ref<ReturnType<typeof closePlan>>()
const changed = computed(
  () => JSON.stringify(plan.value) !== JSON.stringify(closePlan(s.tabs, props.tab.tabId)),
)
onMounted(() => dialog.value?.showModal())
function save() {
  if (!name.value.trim()) return
  Object.assign(props.tab, { name: name.value.trim(), color: color.value, pinned: pinned.value })
  s.tabs.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))
  emit('dismiss')
}
function closeOthers() {
  if (!plan.value || changed.value) return
  const list = others.value.slice()
  emit('closeMany', list)
  emit('dismiss')
}
</script>
<template>
  <dialog ref="dialog" class="tab-actions" aria-label="标签管理" @cancel.prevent="emit('dismiss')">
    <header>
      <h2>{{ plan ? '确认关闭其他标签' : '标签管理' }}</h2>
      <button @click="emit('dismiss')" aria-label="关闭标签管理">✕</button>
    </header>
    <p>
      {{ plan ? '保留 · ' : '' }}{{ tab.name }}
      <Environment v-if="tab.target.type === 'ssh'" :profile="tab.target.profile" />
      · {{ tabAddress(tab) }}
    </p>
    <template v-if="!plan">
      <label>
        临时名称
        <input v-model="name" autofocus maxlength="72" @keydown.enter="save" />
      </label>
      <div class="swatches">
        <span>颜色</span>
        <button
          v-for="(c, i) in colors"
          :key="c"
          :aria-label="labels[i]"
          :title="labels[i]"
          :aria-pressed="color === c"
          :style="{ background: c || 'var(--line)' }"
          @click="color = c"
        >
          {{ color === c ? '✓' : '' }}
        </button>
      </div>
      <label>
        <input v-model="pinned" type="checkbox" />
        固定到左侧
      </label>
      <div class="tab-order-actions">
        <span>标签顺序</span>
        <button class="ghost" :disabled="!leftTab" @click="moveTab(-1)">左移一位</button>
        <button class="ghost" :disabled="!rightTab" @click="moveTab(1)">右移一位</button>
      </div>
      <p>
        按住标签标题拖动即可排序，或聚焦标签后按 Alt+Shift+← /
        →。固定区和普通区分别排序，临时名称和颜色仅在本窗口有效。
      </p>
      <button class="window-action" @click="emit('detach', tab)">
        {{ saved(tab) ? '在独立窗口打开离线副本' : '新建独立窗口' }} ↗
      </button>
      <footer>
        <button :disabled="!others.length" @click="plan = closePlan(s.tabs, tab.tabId)">
          关闭其他标签
        </button>
        <button class="primary" :disabled="!name.trim()" @click="save">应用更改</button>
      </footer>
    </template>
    <template v-else>
      <p>固定、受保护及有已知任务的标签会保留。请核对是否有未保存的工作，关闭会断开下列连接。</p>
      <ul>
        <li v-for="t in others" :key="t.tabId">
          <Environment v-if="t.target.type === 'ssh'" :profile="t.target.profile" />
          {{ t.name }} · {{ tabAddress(t) }} · {{ tabStatus(t) }}
        </li>
      </ul>
      <p v-if="changed" role="alert">标签或连接已变化，请返回重新核对。</p>
      <footer>
        <button @click="plan = undefined">返回</button>
        <button class="primary" :disabled="changed" @click="closeOthers">
          确认关闭 {{ plan.length }} 项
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
  width: min(460px, 94vw);
  padding: 21px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--panel);
  color: light-dark(#e2edf6, #225b83);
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
  max-height: 34vh;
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
