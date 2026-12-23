<script setup lang="ts">
import { uiText } from '../i18n'
import { onMounted, ref } from 'vue'
import { Copy, ClipboardPaste, TextSelect, Eraser, Search, Sparkles } from 'lucide-vue-next'
const props = defineProps<{ x: number; y: number; selected: boolean; online: boolean }>()
const emit = defineEmits<{
  close: []
  copy: []
  paste: []
  select: []
  clear: []
  search: []
  analyze: []
}>()
const box = ref<HTMLDialogElement>()
onMounted(() => {
  const d = box.value!
  d.showModal()
  d.style.left = Math.max(6, Math.min(props.x, window.innerWidth - d.offsetWidth - 8)) + 'px'
  d.style.top = Math.max(6, Math.min(props.y, window.innerHeight - d.offsetHeight - 8)) + 'px'
})
</script>
<template>
  <dialog
    ref="box"
    :aria-label="uiText('终端右键菜单')"
    @click.self="emit('close')"
    @contextmenu.prevent="emit('close')"
    @cancel.prevent="emit('close')"
  >
    <button :disabled="!selected" @click="emit('copy')">
      <Copy />
      {{ uiText('复制选区') }}
    </button>
    <button :disabled="!online" @click="emit('paste')">
      <ClipboardPaste />
      {{ uiText('粘贴') }}
    </button>
    <button @click="emit('select')">
      <TextSelect />
      {{ uiText('全选终端') }}
    </button>
    <button @click="emit('search')">
      <Search />
      {{ uiText('查找内容') }}
    </button>
    <button :disabled="!selected" @click="emit('analyze')">
      <Sparkles />
      {{ uiText('AI 分析选区') }}
    </button>
    <hr />
    <button @click="emit('clear')">
      <Eraser />
      {{ uiText('清屏') }}
    </button>
  </dialog>
</template>
<style scoped>
dialog {
  position: fixed;
  margin: 0;
  padding: 5px;
  width: 185px;
  background: light-dark(#e9f0f6, #18212e);
  color: light-dark(#225b83, #dce6f5);
  border-radius: 10px;
  border: 1px solid light-dark(#c7d4e1, #3a495b);
  box-shadow: 0 12px 34px #0007;
  font-size: 13px;
}
dialog::backdrop {
  background: transparent;
}
button {
  width: 100%;
  padding: 8px 12px;
  justify-content: flex-start;
  border-radius: 6px;
  gap: 11px;
}
button:not(:disabled):hover {
  background: light-dark(#e9f0f6, #243844);
  color: var(--mint);
}
button :deep(svg) {
  width: 15px;
  height: 15px;
}
hr {
  border-color: light-dark(#c7d4e1, #354256);
  margin: 4px;
}
</style>
