<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { Braces, Copy, Pause, Play, X } from 'lucide-vue-next'
import { uiText } from '../i18n'
import { copyText } from '../stability/clipboard'
import OutputViewRow from './OutputViewRow.vue'
import { copyFormatted, groupOutput, type OutputMode, type ViewRow } from './outputViewModel'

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
const groups = computed(() => groupOutput(props.rows))
const commands = computed(() => groups.value.filter((group) => group.command))

function toggle(key: string) {
  const next = new Set(collapsed.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  collapsed.value = next
}
function all(folded: boolean) {
  collapsed.value = new Set(folded ? commands.value.map(({ head }) => head.key) : [])
}
async function copy(raw: boolean) {
  try {
    await copyText(
      raw ? props.rows.map(({ text }) => text).join('\n') : copyFormatted(props.rows, mode.value),
    )
    emit('notify', '已复制到剪贴板')
  } catch {
    emit('notify', '无法写入剪贴板')
  }
}
async function scrollLatest() {
  if (!props.following) return
  await nextTick()
  if (view.value) view.value.scrollTop = view.value.scrollHeight
}
watch(
  () => props.rows,
  () => {
    const available = new Set(commands.value.map(({ head }) => head.key))
    if ([...collapsed.value].some((key) => !available.has(key)))
      collapsed.value = new Set([...collapsed.value].filter((key) => available.has(key)))
    void scrollLatest()
  },
)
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
      <button :disabled="!collapsed.size" @click="all(false)">{{ uiText('全部展开') }}</button>
      <button :disabled="!rows.length" @click="copy(true)">
        <Copy :size="13" />
        {{ uiText('复制原文') }}
      </button>
      <button :disabled="!rows.length" @click="copy(false)">{{ uiText('复制当前格式') }}</button>
    </div>
    <div ref="view" class="output-view-scroll" tabindex="0">
      <div v-if="!rows.length" class="output-view-empty">
        {{ uiText('当前没有可阅读的普通终端输出。') }}
      </div>
      <template v-for="group in groups" :key="group.head.key">
        <OutputViewRow
          :row="group.head"
          :mode="mode"
          :timestamps="timestamps"
          :numbers="numbers"
          :count="group.command ? group.body.length : undefined"
          :folded="collapsed.has(group.head.key)"
          @toggle="toggle(group.head.key)"
        />
        <template v-if="!collapsed.has(group.head.key)">
          <OutputViewRow
            v-for="row in group.body"
            :key="row.key"
            :row="row"
            :mode="mode"
            :numbers="numbers"
            :timestamps="timestamps"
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
.output-view-tools {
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
