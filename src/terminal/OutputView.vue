<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Braces, Copy, Pause, Play, X } from 'lucide-vue-next'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { copyText } from '../stability/clipboard'
import OutputViewRow from './OutputViewRow.vue'
import {
  copyFormatted,
  groupOutput,
  filteredGroups,
  matchedOutput,
  indexOutput,
  type OutputMode,
  type ViewRow,
  type OutputIndex,
  type LogLevel,
} from './outputViewModel'

const props = defineProps<{
  rows: ViewRow[]
  limited: boolean
  following: boolean
  selection: boolean
  numbers: boolean
  timestamps: boolean
  initialFold?: string
}>()
const emit = defineEmits<{ close: []; follow: [value: boolean]; notify: [value: string] }>()
const mode = ref<OutputMode>('log')
const modes: { value: OutputMode; label: string }[] = [
  { value: 'log', label: '简洁日志' },
  { value: 'json', label: 'JSON 缩进' },
  { value: 'raw', label: '原始文本' },
]
const view = ref<HTMLElement>(),
  closeButton = ref<HTMLButtonElement>()
const collapsed = ref(new Set<string>(props.initialFold ? [props.initialFold] : []))
const filteredCollapsed = ref(new Set<string>())
const query = ref('')
const level = ref<LogLevel | 'all'>('all')
const levels: { value: LogLevel | 'all'; label: string }[] = [
  { value: 'all', label: '全部级别' },
  { value: 'debug', label: '调试' },
  { value: 'info', label: '信息' },
  { value: 'warn', label: '警告' },
  { value: 'error', label: '错误' },
  { value: 'success', label: '成功' },
  { value: 'other', label: '其他' },
]
const filtering = computed(() => !!query.value.trim() || level.value !== 'all')
const indices = new WeakMap<ViewRow, OutputIndex>()
function indexed(row: ViewRow) {
  let entry = indices.get(row)
  if (!entry) {
    entry = indexOutput(row.text)
    indices.set(row, entry)
  }
  return entry
}
const matches = computed(() => matchedOutput(props.rows, query.value, level.value, indexed))
const originalGroups = computed(() => groupOutput(props.rows))
const groups = computed(() =>
  filtering.value ? filteredGroups(originalGroups.value, matches.value) : originalGroups.value,
)
const commands = computed(() => groups.value.filter((group) => group.command))
const folds = computed(() => (filtering.value ? filteredCollapsed.value : collapsed.value))
const jumpNumber = ref<string | number>('')
const located = ref<number>()
const jumpMessage = ref('')
const saving = ref(false)
const native = isTauri()

function setFolds(next: Set<string>) {
  if (filtering.value) filteredCollapsed.value = next
  else collapsed.value = next
}
function toggle(key: string) {
  const next = new Set(folds.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  setFolds(next)
}
function all(folded: boolean) {
  setFolds(new Set(folded ? commands.value.map(({ head }) => head.key) : []))
}
function resetFilter() {
  query.value = ''
  level.value = 'all'
}
function selectedText(raw: boolean) {
  return raw
    ? matches.value.map(({ text }) => text).join('\n')
    : copyFormatted(matches.value, mode.value)
}
async function copy(raw: boolean) {
  try {
    await copyText(selectedText(raw))
    emit('notify', '已复制到剪贴板')
  } catch {
    emit('notify', '无法写入剪贴板')
  }
}
async function save(raw: boolean) {
  if (!native || saving.value || !matches.value.length) return
  saving.value = true
  try {
    if (await invoke<boolean>('export_terminal_output', { text: selectedText(raw), raw }))
      emit('notify', '已保存终端输出')
  } catch (reason) {
    emit(
      'notify',
      String(reason) === 'exists' ? '文件已存在，请选择不同的文件名' : '无法保存终端输出',
    )
  } finally {
    saving.value = false
  }
}
async function jumpToLine() {
  const number = Number(jumpNumber.value)
  const group = groups.value.find(
    (item) =>
      item.head.meta?.number === number || item.body.some((row) => row.meta?.number === number),
  )
  if (!Number.isSafeInteger(number) || number < 1 || !group) {
    jumpMessage.value = '当前输出范围中没有此行'
    return
  }
  jumpMessage.value = ''
  located.value = number
  if (props.following) emit('follow', false)
  const next = new Set(folds.value)
  next.delete(group.head.key)
  setFolds(next)
  await nextTick()
  view.value?.querySelector(`[data-line="${number}"]`)?.scrollIntoView({ block: 'center' })
}
async function scrollLatest() {
  if (!props.following) return
  await nextTick()
  if (view.value) view.value.scrollTop = view.value.scrollHeight
}
watch(
  () => props.rows,
  () => {
    const available = new Set(
      originalGroups.value.filter((group) => group.command).map(({ head }) => head.key),
    )
    if ([...collapsed.value].some((key) => !available.has(key)))
      collapsed.value = new Set([...collapsed.value].filter((key) => available.has(key)))
    if ([...filteredCollapsed.value].some((key) => !available.has(key)))
      filteredCollapsed.value = new Set(
        [...filteredCollapsed.value].filter((key) => available.has(key)),
      )
    void scrollLatest()
  },
)
watch([query, level], () => {
  filteredCollapsed.value = new Set()
  located.value = undefined
  jumpMessage.value = ''
  void scrollLatest()
})
watch(() => [props.following, mode.value], scrollLatest)
onMounted(() => {
  closeButton.value?.focus()
  void scrollLatest()
})
</script>

<template>
  <section
    class="output-view"
    :aria-label="uiText('终端输出视图')"
    @keydown.esc.stop.prevent="emit('close')"
  >
    <header class="output-view-header">
      <Braces :size="17" />
      <strong>{{ uiText('终端输出视图') }}</strong>
      <div class="output-modes" role="group" :aria-label="uiText('输出显示方式')">
        <button
          v-for="item in modes"
          :key="item.value"
          :class="{ on: mode === item.value }"
          :aria-pressed="mode === item.value"
          @click="mode = item.value"
        >
          {{ uiText(item.label) }}
        </button>
      </div>
      <span class="grow"></span>
      <button class="ghost compact" @click="emit('follow', !following)">
        <Pause v-if="following" :size="14" />
        <Play v-else :size="14" />
        {{ uiText(following ? '暂停跟随' : '跟随最新') }}
      </button>
      <button
        ref="closeButton"
        class="ghost compact"
        :aria-label="uiText('返回终端')"
        @click="emit('close')"
      >
        <X :size="15" />
        {{ uiText('返回终端') }}
      </button>
    </header>
    <div class="output-view-tools">
      <small>
        {{ uiText(selection ? '终端选区' : '最近输出') }} · {{ rows.length }} {{ uiText('逻辑行') }}
        <span v-if="limited">· {{ uiText('仅显示最近内容') }}</span>
      </small>
      <span class="grow"></span>
      <button :disabled="!commands.length" @click="all(true)">{{ uiText('全部折叠') }}</button>
      <button :disabled="!folds.size" @click="all(false)">{{ uiText('全部展开') }}</button>
      <button :disabled="!matches.length" @click="copy(true)">
        <Copy :size="13" />
        {{ uiText('复制原文') }}
      </button>
      <button :disabled="!matches.length" @click="copy(false)">{{ uiText('复制当前格式') }}</button>
      <button v-if="native" :disabled="!matches.length || saving" @click="save(true)">
        {{ uiText('保存原文') }}
      </button>
      <button v-if="native" :disabled="!matches.length || saving" @click="save(false)">
        {{ uiText('保存当前格式') }}
      </button>
    </div>
    <div class="output-filter">
      <input
        v-model="query"
        :aria-label="uiText('筛选日志内容')"
        :placeholder="uiText('筛选日志内容')"
      />
      <select v-model="level" :aria-label="uiText('筛选日志级别')">
        <option v-for="item in levels" :key="item.value" :value="item.value">
          {{ uiText(item.label) }}
        </option>
      </select>
      <small>{{ uiText('匹配') }} {{ matches.length }} / {{ rows.length }}</small>
      <button v-if="filtering" @click="resetFilter">{{ uiText('清除筛选') }}</button>
      <span class="grow"></span>
      <template v-if="!selection">
        <input
          class="line-jump"
          v-model="jumpNumber"
          type="number"
          min="1"
          :aria-label="uiText('日志行号')"
          :placeholder="uiText('行号')"
          @keydown.enter.stop.prevent="jumpToLine"
        />
        <button @click="jumpToLine">{{ uiText('定位行') }}</button>
      </template>
      <small v-if="jumpMessage" role="status">{{ uiText(jumpMessage) }}</small>
    </div>
    <div ref="view" class="output-view-scroll" tabindex="0">
      <div v-if="!rows.length" class="output-view-empty">
        {{ uiText('当前没有可阅读的普通终端输出。') }}
      </div>
      <div v-else-if="!matches.length" class="output-view-empty">
        {{ uiText('没有符合筛选条件的日志。') }}
      </div>
      <template v-for="group in groups" :key="group.head.key">
        <OutputViewRow
          :row="group.head"
          :mode="mode"
          :timestamps="timestamps"
          :numbers="numbers"
          :count="group.command ? group.body.length : undefined"
          :folded="folds.has(group.head.key)"
          :context="group.context"
          :located="located !== undefined && located === group.head.meta?.number"
          @toggle="toggle(group.head.key)"
        />
        <template v-if="!folds.has(group.head.key)">
          <OutputViewRow
            v-for="row in group.body"
            :key="row.key"
            :row="row"
            :mode="mode"
            :numbers="numbers"
            :timestamps="timestamps"
            :located="located !== undefined && located === row.meta?.number"
          />
        </template>
      </template>
    </div>
  </section>
</template>

<style scoped>
.output-view {
  --output-muted: light-dark(#596b82, #93a3ba);
  --output-key: light-dark(#136379, #75bbff);
  --output-info: light-dark(#1d58ad, #88aaff);
  --output-success: light-dark(#116748, #67e2ba);
  --output-warn: light-dark(#8b5712, #eec484);
  --output-number: light-dark(#804199, #d899ff);
  --output-error: light-dark(#ac3440, #ff8a91);
  position: absolute;
  inset: 0;
  z-index: 9;
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--bg);
  color: light-dark(#233448, #d7dfeb);
  border-top: 1px solid var(--line);
}
.output-view-header,
.output-view-tools,
.output-filter {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 12px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
  user-select: none;
}
.output-view-header > svg {
  color: var(--mint);
}
.output-view-header strong {
  font-size: 13px;
  white-space: nowrap;
}
.output-view-tools {
  gap: 6px;
  padding-block: 5px;
}
.output-filter {
  padding-block: 5px;
  gap: 8px;
  font-size: 12px;
}
.output-filter input,
.output-filter select {
  min-width: 0;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 4px 7px;
  color: inherit;
}
.output-filter input {
  width: min(250px, 45%);
}
.output-filter .line-jump {
  width: 88px;
}
.output-filter button {
  color: var(--mint);
}
.output-filter small {
  color: var(--soft);
}
.output-modes {
  display: flex;
  align-items: center;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 2px;
  gap: 2px;
}
.output-modes button,
.output-view-tools button {
  padding: 4px 8px;
  font-size: 12px;
  border-radius: 4px;
  white-space: nowrap;
}
.output-view-tools button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.output-view-tools button:not(:disabled):hover {
  color: var(--mint);
  background: var(--highlight);
}
.compact {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  font-size: 12px;
  white-space: nowrap;
}
.output-view-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding-block: 6px;
  outline: none;
}
.output-view-empty {
  padding: 24px;
  color: var(--soft);
  text-align: center;
  font-size: 13px;
}
.output-view-tools small {
  color: var(--soft);
}
</style>
