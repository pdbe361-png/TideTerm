<script setup lang="ts">
import { profileBlocked } from '../ipc'
import { computed, reactive, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText, uiMessage } from '../i18n'
import { endpoint, message, useOps } from './store'
import { useSessions, uid } from '../sessions/store'
import type { Profile } from '../ipc'
import {
  addTargets,
  eligibleConnections,
  filterTargets,
  maxBatchTargets,
  profileTags,
  type BatchCatalog,
  type Filters,
  type TargetSet,
} from './batchModel'

const props = defineProps<{
  items: BatchCatalog[]
  busy: boolean
  choices: Record<string, string>
}>()
const selected = defineModel<string[]>({ required: true })
const emit = defineEmits<{
  reload: []
  connect: []
  choice: [profile: string, connection: string]
}>()
const sessions = useSessions(),
  ops = useOps()
const filters = reactive<Filters>({ project: '', group: '', environment: '', tag: '', query: '' })
const targetSets = computed(() =>
  props.items.filter((item): item is BatchCatalog<TargetSet> => item.detail.kind === 'targets'),
)
const savedId = ref(''),
  savedName = ref(''),
  status = ref(''),
  error = ref(''),
  saving = ref(false)
const tags = computed(() => [...new Set(sessions.profiles.flatMap(profileTags))].sort())
const groups = computed(() =>
  [...new Set(sessions.profiles.map((p) => p.group).filter(Boolean))].sort(),
)
const members = computed(() =>
  filters.project
    ? (ops.projects.find((p) => p.id === filters.project)?.detail.members ?? [])
    : undefined,
)
const shown = computed(() => filterTargets(sessions.profiles, filters, members.value))
const chosen = computed(() =>
  selected.value.flatMap((id) => sessions.profiles.find((p) => p.id === id) ?? []),
)
const missing = computed(() => selected.value.length - chosen.value.length)
const waiting = computed(() =>
  chosen.value.filter((p) => !eligibleConnections(p, sessions.tabs).length),
)
const toggle = (id: string, checked: boolean) => {
  error.value = ''
  if (!checked) {
    selected.value = selected.value.filter((value) => value !== id)
    return
  }
  const next = addTargets(selected.value, [id])
  if (next) selected.value = next
  else error.value = '单次最多选择 100 个目标。'
}
function selectResults() {
  const next = addTargets(
    selected.value,
    shown.value.map((p) => p.id),
  )
  if (next) {
    selected.value = next
    error.value = ''
  } else error.value = '单次最多选择 100 个目标。'
}
function load() {
  const item = targetSets.value.find((v) => v.id === savedId.value)
  if (item) {
    selected.value = [...item.detail.members]
    savedName.value = item.name
  } else savedName.value = ''
  error.value = ''
  status.value = ''
}
async function save(asNew = false) {
  if (saving.value || props.busy || !selected.value.length || !savedName.value.trim()) return
  saving.value = true
  error.value = ''
  status.value = ''
  const prior = asNew ? undefined : targetSets.value.find((v) => v.id === savedId.value)
  try {
    const result = await invoke<BatchCatalog<TargetSet>>('batch_catalog_put', {
      item: {
        id: prior?.id ?? uid(),
        rev: prior?.rev ?? 0,
        name: savedName.value.trim(),
        detail: { kind: 'targets', members: [...selected.value] },
      },
    })
    savedId.value = result.id
    emit('reload')
    status.value = '目标集已保存'
  } catch (e) {
    error.value = message(e)
  } finally {
    saving.value = false
  }
}
async function remove() {
  const prior = targetSets.value.find((v) => v.id === savedId.value)
  if (!prior || saving.value || props.busy) return
  saving.value = true
  error.value = ''
  try {
    await invoke('batch_catalog_delete', { id: prior.id, rev: prior.rev })
    savedId.value = ''
    savedName.value = ''
    emit('reload')
    status.value = '目标集已删除'
  } catch (e) {
    error.value = message(e)
  } finally {
    saving.value = false
  }
}
function connecting(p: Profile) {
  return sessions.tabs.some(
    (t) =>
      t.target.type === 'ssh' &&
      t.target.profile.id === p.id &&
      !t.target.readOnly &&
      !t.dormant &&
      t.phase !== 'offline',
  )
}
function connect() {
  for (const p of waiting.value) {
    if (!profileBlocked(p) && p.user && !(p.auth === 'key' && !p.keyPath) && !connecting(p))
      sessions.open({ type: 'ssh', profile: p }, p.name)
  }
  emit('connect')
}
</script>

<template>
  <section class="batch-targets" :aria-label="uiText('批量目标')">
    <div class="op-row batch-wrap">
      <select
        :aria-label="uiText('已保存目标集')"
        v-model="savedId"
        @change="load"
        :disabled="busy"
      >
        <option value="">{{ uiText('新建目标集') }}</option>
        <option v-for="item in targetSets" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select>
      <input
        v-model="savedName"
        :aria-label="uiText('目标集名称')"
        :placeholder="uiText('目标集名称')"
        maxlength="80"
        class="grow"
        :disabled="busy"
      />
      <button
        :disabled="busy || saving || !selected.length || !savedName.trim() || !!missing"
        @click="save()"
      >
        {{ uiText('保存目标集') }}
      </button>
      <button
        v-if="savedId"
        :disabled="busy || saving || !selected.length || !savedName.trim() || !!missing"
        @click="save(true)"
      >
        {{ uiText('另存为目标集') }}
      </button>
      <button v-if="savedId" :disabled="busy || saving" @click="remove">
        {{ uiText('删除目标集') }}
      </button>
    </div>
    <p v-if="status" role="status">{{ uiText(status) }}</p>
    <p v-if="error" role="alert">{{ uiMessage(error) }}</p>
    <div class="op-row batch-wrap">
      <select v-model="filters.project" :aria-label="uiText('限定项目')" :disabled="busy">
        <option value="">{{ uiText('所有项目') }}</option>
        <option v-for="p in ops.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <select v-model="filters.group" :aria-label="uiText('限定分组')" :disabled="busy">
        <option value="">{{ uiText('全部分组') }}</option>
        <option value="@ungrouped">{{ uiText('未分组') }}</option>
        <option v-for="group in groups" :key="group">{{ group }}</option>
      </select>
      <select v-model="filters.environment" :aria-label="uiText('限定环境')" :disabled="busy">
        <option value="">{{ uiText('全部环境') }}</option>
        <option value="@none">{{ uiText('未标记') }}</option>
        <option v-for="env in ['生产', '测试', '开发']" :key="env" :value="env">
          {{ uiText(env) }}
        </option>
      </select>
      <select v-model="filters.tag" :aria-label="uiText('限定标签')" :disabled="busy">
        <option value="">{{ uiText('全部标签') }}</option>
        <option v-for="tag in tags" :key="tag">{{ tag }}</option>
      </select>
      <input
        v-model="filters.query"
        class="grow"
        :aria-label="uiText('筛选批量目标')"
        :placeholder="uiText('筛选名称、主机或标签')"
        :disabled="busy"
      />
      <button :disabled="busy || !shown.length" @click="selectResults">
        {{ uiText('选中结果') }}
      </button>
      <button :disabled="busy || !selected.length" @click="selected = []">
        {{ uiText('清空') }}
      </button>
    </div>
    <div class="op-row">
      <span class="counter">
        {{ uiText('已选') }} {{ selected.length }} / {{ maxBatchTargets }}
      </span>
      <small>{{ uiText('可执行连接') }} {{ chosen.length - waiting.length }}</small>
      <small v-if="missing" class="warning">{{ uiText('已删除的目标') }} {{ missing }}</small>
      <span class="grow"></span>
      <button :disabled="busy || !waiting.length" @click="connect">
        {{ uiText('连接未就绪目标') }}
      </button>
    </div>
    <div class="target-list" role="list">
      <div v-for="p in shown" :key="p.id" class="target-row" role="listitem" :data-target-id="p.id">
        <label>
          <input
            type="checkbox"
            :checked="selected.includes(p.id)"
            :aria-label="uiText('选择 ') + p.name"
            :disabled="busy"
            @change="toggle(p.id, ($event.target as HTMLInputElement).checked)"
          />
          <span class="min-w-0">
            <b>{{ p.name }}</b>
            <small>{{ endpoint(p) }} · {{ p.group || uiText('未分组') }}</small>
          </span>
        </label>
        <span v-if="!eligibleConnections(p, sessions.tabs).length" class="target-indicator">
          {{ uiText('待认证或只读') }}
        </span>
        <select
          v-else-if="eligibleConnections(p, sessions.tabs).length > 1"
          :aria-label="uiText('选择执行连接') + ' ' + p.name"
          :value="choices[p.id] ?? eligibleConnections(p, sessions.tabs)[0].connectionId"
          @change="emit('choice', p.id, ($event.target as HTMLSelectElement).value)"
          :disabled="busy"
        >
          <option
            v-for="tab in eligibleConnections(p, sessions.tabs)"
            :key="tab.connectionId"
            :value="tab.connectionId"
          >
            {{ tab.name }} · {{ sessions.tabs.indexOf(tab) + 1 }}
          </option>
        </select>
        <span v-else class="target-indicator ready">{{ uiText('已认证') }}</span>
      </div>
      <p v-if="!shown.length">{{ uiText('没有匹配的已保存会话。') }}</p>
    </div>
  </section>
</template>

<style scoped>
.batch-targets {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.batch-wrap {
  flex-wrap: wrap;
}
.batch-wrap input,
.batch-wrap select {
  max-width: 100%;
  min-height: 32px;
}
.target-list {
  max-height: 268px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 7px;
}
.target-row {
  display: flex;
  gap: 10px;
  align-items: center;
  justify-content: space-between;
  padding: 9px 12px;
  border-bottom: 1px solid var(--line);
}
.target-row:last-child {
  border-bottom: 0;
}
.target-row label {
  min-width: 0;
  display: flex;
  gap: 10px;
  align-items: center;
}
.target-row label span {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
}
.target-row b,
.target-row small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.target-indicator {
  white-space: nowrap;
  color: var(--soft);
  font-size: 12px;
}
.target-indicator.ready {
  color: var(--mint);
}
.warning {
  color: #e29165;
}
</style>
