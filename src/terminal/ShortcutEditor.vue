<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  actions,
  names,
  defaultsForKeys,
  classicKeys,
  binding,
  label,
  type KeyMap,
  type Action,
} from './shortcuts'
const keys = defineModel<KeyMap>({ required: true })
const listening = ref<Action>()
const message = ref('')
const preset = computed(() => {
  if (names.every((name) => keys.value[name] === defaultsForKeys[name])) return 'default'
  if (names.every((name) => keys.value[name] === classicKeys[name])) return 'classic'
  return 'custom'
})
function applyPreset(event: Event) {
  const value = (event.target as HTMLSelectElement).value
  if (value === 'default') restore()
  if (value === 'classic') {
    keys.value = { ...classicKeys }
    cancel()
  }
}
function capture(e: KeyboardEvent, name: Action) {
  if (listening.value !== name || e.isComposing) return
  if (e.key === 'Tab' && !e.ctrlKey) return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'Escape') {
    listening.value = undefined
    message.value = ''
    return
  }
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return
  const code = binding(e)
  if (!code) {
    message.value =
      '支持 Ctrl+Shift 加字母或数字、Alt+O/R、Ctrl/Shift+Insert，保留 Ctrl+D 和标签切换键。'
    return
  }
  const other = names.find((n) => n !== name && keys.value[n] === code)
  if (other) {
    message.value = label(code) + ' 已用于“' + actions[other] + '”，请先解除原绑定。'
    return
  }
  keys.value = { ...keys.value, [name]: code }
  message.value = ''
  listening.value = undefined
}
function restore() {
  keys.value = { ...defaultsForKeys }
  cancel()
}
function start(name: Action) {
  message.value = ''
  listening.value = name
}
function cancel() {
  message.value = ''
  listening.value = undefined
}
</script>
<template>
  <div class="heading">
    <b>应用快捷键</b>
    <button @click="restore">还原快捷键</button>
  </div>
  <label class="key-preset">
    快捷键方案
    <select aria-label="快捷键方案" :value="preset" @change="applyPreset">
      <option value="default">TideTerm 默认</option>
      <option value="classic">经典终端快捷键</option>
      <option value="custom" disabled>自定义</option>
    </select>
  </label>
  <p>
    经典终端快捷键方案包含 Alt+O 搜索标签、Alt+R 历史管理与 Insert
    组合键复制粘贴。未另行绑定时，Ctrl+Shift+C/V 也可以使用。点击按键可再自定义。
  </p>
  <div v-for="name in names" :key="name" class="binding">
    <span>{{ actions[name] }}</span>
    <button
      class="key"
      :class="{ listening: listening === name }"
      :aria-label="'录制' + actions[name]"
      @click="start(name)"
      @keydown="capture($event, name)"
      @blur="cancel"
    >
      {{ listening === name ? '请按组合键' : label(keys[name]) }}
    </button>
    <button
      :disabled="!keys[name]"
      :aria-label="'解除' + actions[name]"
      @click="keys = { ...keys, [name]: '' }"
    >
      解除
    </button>
  </div>
  <div v-if="message" role="alert">{{ message }}</div>
  <p v-else>Ctrl+Tab 和 Ctrl+Shift+Tab 切换标签。Ctrl+D 等终端按键保持透传。</p>
</template>
<style scoped>
.heading,
.binding {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}
.key-preset {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 10px;
}
.key-preset select {
  background: light-dark(#0d141d, #f4f7fa);
  color: light-dark(#bfd4f5, #225b83);
  border: 1px solid light-dark(#344255, #c7d4e1);
  border-radius: 6px;
  padding: 5px 9px;
}
.heading b {
  font-size: 15px;
}
.heading button,
.binding button:last-child {
  color: var(--mint);
  font-size: 12px;
}
p,
[role='alert'] {
  font-size: 12px;
  color: var(--soft);
  margin: 10px 0 14px;
  line-height: 1.6;
}
[role='alert'] {
  color: light-dark(#ffbf88, #835915);
}
.binding {
  height: 42px;
  border-bottom: 1px solid var(--line);
}
.binding span {
  flex: 1;
}
.key {
  font:
    13px Consolas,
    'Microsoft Yahei UI',
    monospace;
  color: light-dark(#bfd4f5, #225b83);
  min-width: 142px;
  padding: 5px;
  background: light-dark(#0d141d, #f4f7fa);
  border-radius: 6px;
  border: 1px solid light-dark(#344255, #c7d4e1);
}
.key:hover,
.key.listening {
  border-color: var(--mint);
  color: var(--mint);
}
</style>
