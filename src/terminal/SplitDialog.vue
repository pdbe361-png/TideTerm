<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useSessions } from '../sessions/store'
import { tabAddress } from '../sessions/navigation'
import Environment from '../sessions/Environment.vue'
const props = defineProps<{ slots: string[] }>()
const emit = defineEmits<{ apply: [ids: string[]]; cancel: [] }>()
const s = useSessions(),
  dialog = ref<HTMLDialogElement>()
const selected = ref(props.slots.length ? [...props.slots] : [s.activeId])
onMounted(() => dialog.value?.showModal())
</script>
<template>
  <dialog
    ref="dialog"
    class="split-picker"
    aria-label="选择分屏标签"
    @cancel.prevent="emit('cancel')"
  >
    <h2>选择分屏标签</h2>
    <p>按勾选顺序排列 2 至 4 个标签。三窗布局的首项独占左侧。</p>
    <section>
      <label v-for="t in s.tabs" :key="t.tabId">
        <input
          v-model="selected"
          type="checkbox"
          :value="t.tabId"
          :disabled="selected.length === 4 && !selected.includes(t.tabId)"
        />
        <b>{{ selected.includes(t.tabId) ? selected.indexOf(t.tabId) + 1 : '–' }}</b>
        <Environment v-if="t.target.type === 'ssh'" :profile="t.target.profile" />
        <span class="truncate">{{ t.name }} · {{ tabAddress(t) }}</span>
      </label>
    </section>
    <footer>
      <button @click="emit('cancel')">取消</button>
      <button class="primary" :disabled="selected.length < 2" @click="emit('apply', selected)">
        应用分屏
      </button>
    </footer>
  </dialog>
</template>
<style scoped>
dialog {
  margin: auto;
  width: min(500px, 94vw);
  border-radius: 12px;
  padding: 20px;
  background: var(--panel);
  color: light-dark(#e6efff, #225b83);
  border: 1px solid var(--line);
}
dialog::backdrop {
  background: #02081199;
}
p {
  margin: 10px 0;
  color: var(--soft);
  font-size: 13px;
}
section {
  max-height: 48vh;
  overflow: auto;
}
label,
footer {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 9px 4px;
}
label:hover {
  background: light-dark(#1b2b38, #e9f0f6);
}
b {
  color: var(--mint);
}
footer {
  justify-content: end;
  margin-top: 12px;
}
</style>
