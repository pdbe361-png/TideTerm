<script setup lang="ts">
import { uiMessage } from '../i18n'
import { nextTick, onMounted, onBeforeUnmount, ref } from 'vue'
export type MenuEntry = { id: string; label: string; disabled?: boolean; danger?: boolean }
const props = defineProps<{
  x: number
  y: number
  label: string
  items: MenuEntry[]
  target?: string
}>()
const emit = defineEmits<{ select: [id: string]; close: [] }>()
const root = ref<HTMLElement>()
const left = ref(0),
  top = ref(0),
  placed = ref(false)
let previous: HTMLElement | null = null
function buttons() {
  return Array.from(root.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
}
function dismiss(restore = false) {
  emit('close')
  if (restore)
    void nextTick(() => {
      const modal = document.querySelector('dialog[open]')
      if (previous?.isConnected && (!modal || modal.contains(previous))) previous.focus()
    })
}
function outside(e: PointerEvent) {
  if (!root.value?.contains(e.target as Node)) dismiss()
}
function key(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    dismiss(true)
    return
  }
  if (e.key === 'Tab') {
    e.preventDefault()
    dismiss(true)
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
  e.preventDefault()
  e.stopPropagation()
  const rows = buttons()
  if (!rows.length) return
  const from = rows.indexOf(document.activeElement as HTMLButtonElement)
  const i =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? rows.length - 1
        : (from + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length
  rows[i].focus()
}
const leave = () => dismiss()
onMounted(async () => {
  previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
  await nextTick()
  if (!root.value) return
  const menu = root.value
  const scale = menu.getBoundingClientRect().width / menu.offsetWidth || 1
  const modal = menu.closest('dialog')?.getBoundingClientRect()
  const minX = Math.max(5, (modal?.left ?? 0) + 5)
  const minY = Math.max(5, (modal?.top ?? 0) + 5)
  const maxX = Math.min(window.innerWidth, modal?.right ?? window.innerWidth) - 5
  const maxY = Math.min(window.innerHeight, modal?.bottom ?? window.innerHeight) - 5
  menu.style.maxHeight = (maxY - minY) / scale + 'px'
  menu.style.maxWidth = Math.min(270, (maxX - minX) / scale) + 'px'
  const bounds = menu.getBoundingClientRect()
  left.value = (Math.max(minX, Math.min(props.x, maxX - bounds.width)) - bounds.left) / scale
  top.value = (Math.max(minY, Math.min(props.y, maxY - bounds.height)) - bounds.top) / scale
  placed.value = true
  await nextTick()
  if (!root.value) return
  buttons()[0]?.focus()
  window.addEventListener('pointerdown', outside, true)
  window.addEventListener('resize', leave)
  window.addEventListener('blur', leave)
})
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', outside, true)
  window.removeEventListener('resize', leave)
  window.removeEventListener('blur', leave)
})
</script>
<template>
  <Teleport :to="target || '#workspace-overlays'">
    <div
      ref="root"
      class="workspace-menu"
      role="menu"
      :aria-label="uiMessage(label)"
      :style="{ left: left + 'px', top: top + 'px', visibility: placed ? 'visible' : 'hidden' }"
      @keydown="key"
      @contextmenu.prevent
    >
      <button
        v-for="item in items"
        :key="item.id"
        type="button"
        role="menuitem"
        :disabled="item.disabled"
        :class="{ danger: item.danger }"
        @click="emit('select', item.id)"
      >
        {{ uiMessage(item.label) }}
      </button>
    </div>
  </Teleport>
</template>
<style scoped>
.workspace-menu {
  position: fixed;
  z-index: 60;
  min-width: 170px;
  max-width: min(270px, 95vw);
  max-height: calc(100vh - 10px);
  overflow: auto;
  padding: 5px;
  border: 1px solid light-dark(#c7d4e1, #41536a);
  border-radius: 7px;
  background: light-dark(#e9f0f6, #18222f);
  box-shadow: 0 10px 30px #0009;
  color: light-dark(#225b83, #d4e2ef);
  font-size: 13px;
}
.workspace-menu button {
  display: flex;
  justify-content: flex-start;
  width: 100%;
  padding: 7px 10px;
  border-radius: 4px;
  text-align: left;
}
.workspace-menu button:hover,
.workspace-menu button:focus-visible {
  background: light-dark(#dce7f1, #2a3e50);
  color: light-dark(#14654d, #a7f1da);
  outline: none;
}
.workspace-menu .danger {
  color: light-dark(#a9323c, #ff9da4);
}
</style>
