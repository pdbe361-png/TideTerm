<script setup lang="ts">
import { uiText } from '../i18n'
import { computed, ref } from 'vue'
import { useSessions } from '../sessions/store'
import { endpoint } from './store'
const props = defineProps<{ scope?: string[] }>()
const selected = defineModel<string[]>({ required: true })
const s = useSessions(),
  q = ref('')
const shown = computed(() =>
  s.profiles.filter(
    (p) =>
      (!props.scope || props.scope.includes(p.id)) &&
      [p.name, p.group, p.host, p.user]
        .join(' ')
        .toLowerCase()
        .includes(q.value.trim().toLowerCase()),
  ),
)
function add() {
  selected.value = [...new Set([...selected.value, ...shown.value.map((p) => p.id)])]
}
</script>
<template>
  <div class="op-row">
    <input
      class="grow"
      v-model="q"
      :placeholder="uiText('筛选名称、分组、主机或用户')"
      :aria-label="uiText('筛选服务器')"
    />
    <button @click="add">{{ uiText('选中结果') }}</button>
    <button @click="selected = []">{{ uiText('清空') }}</button>
    <span class="counter">{{ uiText('已选') }} {{ selected.length }}</span>
  </div>
  <div class="server-grid op-list">
    <label class="server-choice" v-for="p in shown" :key="p.id">
      <input
        type="checkbox"
        v-model="selected"
        :aria-label="uiText('选择 ') + p.name"
        :value="p.id"
      />
      <span class="min-w-0">
        <b class="truncate block">{{ p.name }}</b>
        <small class="truncate block">{{ endpoint(p) }}</small>
      </span>
      <small class="truncate">{{ p.group || uiText('未分组') }}</small>
    </label>
    <div v-if="!shown.length" class="hint">{{ uiText('没有匹配的已保存会话。') }}</div>
  </div>
</template>
