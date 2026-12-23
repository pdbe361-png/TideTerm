<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { Clock3, Pencil, Search, Trash2, X } from 'lucide-vue-next'
import { uiLanguage, uiText } from '../i18n'
import {
  scopeFromKey,
  scopeKey,
  type ChatList,
  type ChatSummary,
  type ScopeOption,
} from './aiHistory'

const props = defineProps<{
  scopes: ScopeOption[]
  current: string
  refresh: number
  busy: boolean
}>()
const emit = defineEmits<{
  select: [id: string]
  renamed: [summary: ChatSummary]
  deleted: [id: string]
  cleared: []
  close: []
}>()
const query = ref('')
const filter = ref('all')
const result = ref<ChatList>()
const loading = ref(false)
const changing = ref(false)
const error = ref('')
const renaming = ref('')
const name = ref('')
const deleting = ref('')
const clearing = ref(false)
let ticket = 0
let disposed = false
function scopeName(item: ChatSummary) {
  const key = scopeKey(item.scope)
  return (
    props.scopes.find((option) => option.key === key)?.label ||
    uiText(item.scope.kind === 'session' ? '已移除会话' : '已移除项目')
  )
}
function date(value: number) {
  return new Date(value).toLocaleString(uiLanguage.value, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}
function explain(reason: unknown) {
  error.value =
    reason === 'stale'
      ? '对话在其他窗口已变化，请刷新后重试'
      : reason === 'historyLimit'
        ? '对话历史容量已达上限'
        : '无法读取或修改 AI 对话历史'
}
async function load() {
  const turn = ++ticket
  loading.value = true
  error.value = ''
  try {
    const next = await invoke<ChatList>('ai_history_list', {
      query: query.value,
      scope: filter.value === 'all' ? null : scopeFromKey(filter.value),
    })
    if (!disposed && ticket === turn) result.value = next
  } catch (reason) {
    if (!disposed && ticket === turn) explain(reason)
  } finally {
    if (ticket === turn) loading.value = false
  }
}
function edit(item: ChatSummary) {
  deleting.value = ''
  clearing.value = false
  renaming.value = item.id
  name.value = item.title
}
function askDelete(item: ChatSummary) {
  renaming.value = ''
  clearing.value = false
  deleting.value = item.id
}
async function rename(item: ChatSummary) {
  if (!name.value.trim() || changing.value || props.busy) return
  changing.value = true
  try {
    const updated = await invoke<ChatSummary>('ai_history_rename', {
      id: item.id,
      revision: item.revision,
      name: name.value,
    })
    renaming.value = ''
    emit('renamed', updated)
    await load()
  } catch (reason) {
    explain(reason)
  } finally {
    changing.value = false
  }
}
async function remove(item: ChatSummary) {
  if (changing.value || props.busy) return
  changing.value = true
  try {
    await invoke('ai_history_delete', { id: item.id, revision: item.revision })
    deleting.value = ''
    emit('deleted', item.id)
    await load()
  } catch (reason) {
    explain(reason)
  } finally {
    changing.value = false
  }
}
async function clear() {
  if (!result.value || changing.value || props.busy) return
  changing.value = true
  try {
    await invoke('ai_history_clear', { stamp: result.value.stamp })
    clearing.value = false
    emit('cleared')
    await load()
  } catch (reason) {
    explain(reason)
  } finally {
    changing.value = false
  }
}
function toggleClear() {
  clearing.value = !clearing.value
  renaming.value = deleting.value = ''
}
watch(() => [props.refresh, filter.value], load)
onMounted(load)
onBeforeUnmount(() => {
  disposed = true
  ticket++
})
</script>

<template>
  <section class="ai-history-card" :aria-label="uiText('AI 对话历史')">
    <header class="op-row">
      <Clock3 :size="16" />
      <strong class="grow">{{ uiText('AI 对话历史') }}</strong>
      <small v-if="result">{{ result.total }} / 200</small>
      <button class="icon" :aria-label="uiText('关闭对话历史')" @click="emit('close')">
        <X :size="15" />
      </button>
    </header>
    <form class="history-search" @submit.prevent="load">
      <input
        v-model="query"
        :aria-label="uiText('搜索 AI 对话历史')"
        :placeholder="uiText('搜索标题或内容')"
        maxlength="128"
      />
      <button class="icon" :aria-label="uiText('搜索')" type="submit" :disabled="loading">
        <Search :size="16" />
      </button>
      <select v-model="filter" :aria-label="uiText('历史归属')">
        <option value="all">{{ uiText('全部归属') }}</option>
        <option v-for="option in scopes" :key="option.key" :value="option.key">
          {{ option.label }}
        </option>
      </select>
    </form>
    <div class="history-entries">
      <p v-if="loading && !result" class="hint">{{ uiText('正在读取…') }}</p>
      <p v-else-if="!result?.items.length" class="hint">{{ uiText('暂无匹配的 AI 对话') }}</p>
      <article
        v-for="item in result?.items"
        :key="item.id"
        class="history-entry"
        :class="{ selected: current === item.id }"
      >
        <button class="history-main" :disabled="busy || changing" @click="emit('select', item.id)">
          <strong>{{ item.title }}</strong>
          <small>{{ scopeName(item) }} · {{ date(item.updated) }} · {{ item.model }}</small>
        </button>
        <div class="op-row entry-actions">
          <button
            class="icon"
            :aria-label="uiText('重命名对话')"
            :title="uiText('重命名对话')"
            :disabled="busy || changing"
            @click="edit(item)"
          >
            <Pencil :size="14" />
          </button>
          <button
            class="icon"
            :aria-label="uiText('删除对话')"
            :title="uiText('删除对话')"
            :disabled="busy || changing"
            @click="askDelete(item)"
          >
            <Trash2 :size="14" />
          </button>
        </div>
        <form v-if="renaming === item.id" class="history-confirm" @submit.prevent="rename(item)">
          <input v-model="name" :aria-label="uiText('对话名称')" maxlength="100" />
          <button type="button" @click="renaming = ''">{{ uiText('取消') }}</button>
          <button class="primary" :disabled="!name.trim() || changing || busy">
            {{ uiText('保存名称') }}
          </button>
        </form>
        <div v-if="deleting === item.id" class="history-confirm">
          <span>{{ uiText('删除该对话？') }}</span>
          <button @click="deleting = ''">{{ uiText('取消') }}</button>
          <button class="danger" :disabled="changing || busy" @click="remove(item)">
            {{ uiText('确认删除对话') }}
          </button>
        </div>
      </article>
    </div>
    <p v-if="result?.unavailable" role="alert">
      {{ uiText('部分历史无法解密或读取') }} ({{ result.unavailable }})
    </p>
    <p v-if="error" role="alert">{{ uiText(error) }}</p>
    <footer class="op-row">
      <small class="grow" :title="uiText('最多 200 个对话、单对话 80 条消息、总密文 32 MiB')">
        {{ uiText('本机加密保存') }}
      </small>
      <button :disabled="busy || changing || !result?.total" @click="toggleClear">
        {{ uiText('清空 AI 对话历史') }}
      </button>
    </footer>
    <div v-if="clearing" class="history-confirm">
      <span>{{ uiText('删除全部已保存 AI 对话？') }} ({{ result?.total }})</span>
      <button @click="clearing = false">{{ uiText('取消') }}</button>
      <button class="danger" :disabled="busy || changing" @click="clear">
        {{ uiText('确认清空 AI 历史') }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.ai-history-card {
  min-width: 0;
  padding: 9px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--sub);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.history-search {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}
.history-search input {
  min-width: 90px;
  flex: 1;
}
.history-search select {
  max-width: 100%;
  min-width: 0;
}
.history-entries {
  display: grid;
  gap: 4px;
  max-height: 250px;
  overflow: auto;
}
.history-entry {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 3px;
  min-width: 0;
}
.history-entry.selected {
  border-color: var(--mint);
}
.history-main {
  border: 0;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  text-align: left;
  padding: 6px;
}
.history-main strong,
.history-main small {
  display: block;
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.entry-actions {
  flex: none;
  gap: 2px;
}
.history-confirm {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
  padding: 5px;
}
.history-confirm input {
  flex: 1;
  min-width: 80px;
}
.history-confirm .danger {
  color: light-dark(#9b2533, #ffb9ba);
}
.history-entries .hint {
  padding: 8px;
}
</style>
