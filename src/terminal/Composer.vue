<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { displayHintHelp } from './catalog'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { hints, usage, track } from './journal'
import { suggest } from './catalog'
import { ListPlus, History, Bookmark, ListChecks, Send, X, ChevronRight } from 'lucide-vue-next'
import { useSessions, type Tab } from '../sessions/store'

const s = useSessions()
const props = defineProps<{
  dispatch: (ids: string[], text: string, run: boolean) => boolean
  libraryOpen?: boolean
}>()
const emit = defineEmits<{ close: []; notify: [message: string]; snippets: [] }>()
const input = ref<HTMLTextAreaElement>()
const value = ref('')
const multiline = ref(false)
const drafts = new Map<string, { text: string; multiline: boolean; run: boolean }>()
const lineCount = computed(() => value.value.split('\n').length)
function expand() {
  multiline.value = !multiline.value
  focus()
}
function insert(text: string) {
  value.value = text
  focus()
}
const choice = ref(0),
  hideHints = ref(false)
const suggestions = computed(() => {
  const q = value.value.toLowerCase()
  if (
    !q ||
    multiline.value ||
    hideHints.value ||
    q.includes('\n') ||
    selecting.value ||
    records.value ||
    props.libraryOpen ||
    pending.value
  )
    return []
  return suggest(value.value, s.active ? hints(s.active) : [], s.active ? usage(s.active) : '')
})
watch(
  value,
  () => {
    choice.value = 0
    hideHints.value = false
  },
  { flush: 'sync' },
)
function fillHint(v: string) {
  insert(v)
  hideHints.value = true
}
function complete(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return
  if (
    e.key === 'Enter' &&
    !e.shiftKey &&
    !e.altKey &&
    !e.metaKey &&
    (e.ctrlKey || !multiline.value)
  ) {
    e.preventDefault()
    if (!e.repeat) submit()
    return
  }
  if (e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || !suggestions.value.length) return
  const n = suggestions.value.length
  if (!['ArrowUp', 'ArrowDown', 'Tab', 'Escape'].includes(e.key)) return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'Tab') fillHint(suggestions.value[choice.value % n].text)
  else if (e.key === 'Escape') hideHints.value = true
  else choice.value = (choice.value + (e.key === 'ArrowUp' ? -1 : 1) + n) % n
}
function pickHistory(cmd: string) {
  insert(cmd)
  historyView()
}
function toggleSelecting() {
  selecting.value = !selecting.value
  records.value = false
}
const records = ref(false),
  query = ref('')
const matches = computed(() =>
  (s.active?.history || []).filter((c) => c.toLowerCase().includes(query.value.toLowerCase())),
)
function historyView() {
  records.value = !records.value
  selecting.value = false
  query.value = ''
}
function clearHistory() {
  if (s.active) s.active.history = []
}
const selecting = ref(false)
const checked = ref<string[]>([])
const cancelButton = ref<HTMLButtonElement>()
const pending = ref<{ targets: string[]; text: string; run: boolean }>()
const run = ref(true)
const online = computed(() =>
  s.tabs.filter(
    (t) => t.phase === 'online' && !t.masked && !(t.target.type === 'ssh' && t.target.readOnly),
  ),
)
const targets = computed(() =>
  online.value.filter((t) => t === s.active || checked.value.includes(t.connectionId)),
)
const label = (t: Tab) =>
  '#' +
  (s.tabs.indexOf(t) + 1) +
  ' ' +
  t.name +
  (t.target.type === 'ssh'
    ? ' · ' +
      (t.target.profile.meta?.env ? '【' + t.target.profile.meta.env + '】 ' : '') +
      t.target.profile.user +
      '@' +
      t.target.profile.host +
      ':' +
      t.target.profile.port
    : '')
const focus = () => nextTick(() => input.value?.focus())
function reset() {
  checked.value = []
  selecting.value = false
  pending.value = undefined
}
watch(
  () => s.active?.connectionId,
  (id, previous) => {
    if (previous && online.value.some((t) => t.connectionId === previous)) {
      if (value.value || multiline.value)
        drafts.set(previous, { text: value.value, multiline: multiline.value, run: run.value })
      else drafts.delete(previous)
    }
    const draft = id ? drafts.get(id) : undefined
    reset()
    records.value = false
    query.value = ''
    value.value = draft?.text ?? ''
    multiline.value = draft?.multiline ?? false
    run.value = draft?.run ?? true
  },
)
watch(
  () => online.value.map((t) => t.connectionId).join(','),
  () => {
    const live = new Set(online.value.map((t) => t.connectionId))
    for (const id of drafts.keys()) if (!live.has(id)) drafts.delete(id)
    if (s.active && !live.has(s.active.connectionId)) {
      value.value = ''
      multiline.value = false
    }
    if (pending.value || checked.value.length) {
      reset()
      emit('notify', '连接状态已变化，请重新选择目标')
    }
  },
)
function dismiss() {
  pending.value = undefined
  focus()
}
function preview(text: string) {
  insert(text)
  submit(true)
}
function submit(forcePreview = false) {
  if (pending.value || props.libraryOpen) return
  if (!value.value.trim() || !s.active || s.active.phase !== 'online') return
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value.value)) {
    emit('notify', '命令包含不可见的控制字符')
    return
  }
  const ids = targets.value.map((t) => t.connectionId)
  pending.value = { targets: ids, text: value.value, run: run.value }
  if (
    !forcePreview &&
    !targets.value.some((t) => t.target.type === 'ssh' && t.target.profile.meta?.env === '生产') &&
    !multiline.value &&
    ids.length === 1 &&
    !/[\r\n\t]/.test(value.value)
  )
    confirm()
  else void nextTick(() => cancelButton.value?.focus())
}
function confirm() {
  const req = pending.value
  pending.value = undefined
  if (
    !req ||
    !s.active ||
    !req.targets.includes(s.active.connectionId) ||
    !props.dispatch(req.targets, req.text, req.run)
  ) {
    reset()
    emit('notify', '目标已变化，请重新选择')
    return
  }
  track(s.active, req.text, (message) => emit('notify', message), true)
  drafts.delete(s.active.connectionId)
  value.value = ''
  reset()
  focus()
}
defineExpose({
  insert: (text: string) => {
    reset()
    records.value = false
    insert(text)
  },
  previewSnippet: (text: string) => {
    reset()
    records.value = false
    preview(text)
  },
  draft: value,
})
onMounted(focus)
</script>
<template>
  <section
    class="composer"
    @keydown.esc.stop="pending ? (pending = undefined) : selecting ? reset() : emit('close')"
  >
    <div v-if="records && s.active" class="cmd-targets">
      <div class="flex items-center gap-3 flex-wrap mb-1">
        <label>
          <input
            type="checkbox"
            v-model="s.active.record"
            @change="!s.active.record && clearHistory()"
          />
          {{ uiText('记录本标签的命令栏输入') }}
        </label>
        <input class="grow" v-model="query" :placeholder="uiText('搜索本标签的命令')" />
        <button @click="clearHistory">{{ uiText('清空历史') }}</button>
      </div>
      <p class="muted">
        {{ uiText('仅保留最近 100 条，关闭标签或停用记录时清空。请勿在命令栏输入口令。') }}
      </p>
      <button class="record" v-for="cmd in matches" :key="cmd" @click="pickHistory(cmd)">
        {{ cmd }}
      </button>
    </div>
    <div v-if="selecting" class="cmd-targets">
      <div class="flex justify-between">
        <b>{{ uiText('同步输入 · 仅此一次') }}</b>
        <button class="muted" @click="reset">{{ uiText('只发当前') }}</button>
      </div>
      <label v-for="t in online" :key="t.connectionId">
        <input v-if="t === s.active" type="checkbox" checked disabled />
        <input v-else type="checkbox" v-model="checked" :value="t.connectionId" />
        <span class="truncate" :title="label(t)">{{ label(t) }}</span>
      </label>
    </div>
    <div class="flex items-center gap-2 cmd-row">
      <button
        class="cmd-tool"
        :class="{ on: selecting || checked.length }"
        :aria-label="uiText('同步输入')"
        :title="uiText('选择同步输入目标')"
        @click="toggleSelecting"
      >
        <ListChecks :size="16" />
        {{ checked.length ? targets.length + uiText(' 个目标') : uiText('当前') }}
      </button>
      <button
        class="cmd-tool"
        :title="uiText('快捷命令')"
        :aria-label="uiText('快捷命令')"
        @click="emit('snippets')"
      >
        <Bookmark :size="15" />
        {{ uiText('快捷命令') }}
      </button>
      <button
        class="cmd-tool"
        :class="{ on: records }"
        :title="uiText('历史搜索')"
        :aria-label="uiText('历史搜索')"
        @click="historyView"
      >
        <History :size="15" />
        {{ uiText('历史') }}{{ s.active?.record ? uiText(' · 开') : '' }}
      </button>
      <button
        class="cmd-tool"
        :class="{ on: multiline }"
        :aria-label="uiText('多行编辑')"
        :aria-pressed="multiline"
        :title="uiText('多行编辑，Ctrl+Enter 预览发送')"
        @click="expand"
      >
        <ListPlus :size="15" />
        {{ uiText('多行') }}
      </button>
      <span v-if="checked.length" class="text-amber-300 truncate grow">
        {{ targets.map(label).join('、') }}
      </span>
      <span v-else class="muted truncate grow">{{ s.active && label(s.active) }}</span>
      <label class="shrink-0">
        <input v-model="run" type="checkbox" />
        {{ uiText('追加回车') }}
      </label>
      <button class="icon" :aria-label="uiText('关闭命令栏')" @click="emit('close')"><X /></button>
    </div>
    <div v-if="suggestions.length" class="suggestions">
      <button
        v-for="(v, i) in suggestions"
        :key="v.text"
        :class="['record', { on: choice === i }]"
        @click="fillHint(v.text)"
      >
        {{ v.text }}
        <small class="muted">{{ uiMessage(v.source) }} · {{ displayHintHelp(v) }}</small>
      </button>
      <small class="muted">{{ uiText('↑ ↓ 选择 Tab 补全 Esc 收起') }}</small>
    </div>
    <div class="flex items-center gap-2 cmd-line">
      <ChevronRight :size="16" color="#65dfbc" />
      <textarea
        ref="input"
        :key="s.active?.connectionId"
        :rows="multiline ? 5 : Math.min(4, lineCount)"
        :disabled="s.active?.phase !== 'online'"
        maxlength="8192"
        :aria-label="uiText('命令输入')"
        v-model="value"
        :placeholder="
          multiline
            ? uiText('输入或粘贴多行命令，Ctrl+Enter 预览')
            : uiText('输入命令，Tab 补全，Shift+Enter 换行')
        "
        @keydown="complete"
        spellcheck="false"
      ></textarea>
      <button
        class="primary"
        :disabled="!value.trim() || s.active?.phase !== 'online'"
        @click="submit()"
      >
        <Send :size="14" />
        {{ checked.length ? uiText('预览同步') : multiline ? uiText('预览发送') : uiText('发送') }}
      </button>
    </div>
    <div v-if="multiline" class="editor-hint">
      <span>{{ uiText('Enter 换行 Ctrl+Enter 预览 Ctrl+Z 撤销') }}</span>
      <span>{{ uiText('草稿仅在本连接和命令栏开启时保留') }}</span>
      <span>{{ lineCount }} {{ uiText('行 ·') }} {{ value.length }} / 8192</span>
    </div>

    <div
      v-if="pending"
      role="dialog"
      aria-modal="true"
      :aria-label="uiText('确认发送')"
      class="veil"
      @keydown.esc.stop="dismiss"
    >
      <div class="panel">
        <h2>{{ uiText('确认发送到') }} {{ pending.targets.length }} {{ uiText('个终端') }}</h2>
        <div class="detail">
          <div v-for="t in targets" :key="t.connectionId" class="endpoint">{{ label(t) }}</div>
        </div>
        <pre class="detail">{{ pending.text }}</pre>
        <p>
          {{ pending.run ? uiText('末尾追加回车。') : ''
          }}{{ uiText('请核对目标和内容，换行可能直接执行命令。') }}
        </p>
        <div class="actions">
          <button ref="cancelButton" class="ghost" @click="dismiss">{{ uiText('取消') }}</button>
          <button class="primary" @click="confirm">{{ uiText('确认发送') }}</button>
        </div>
      </div>
    </div>
  </section>
</template>
<style scoped>
.editor-hint {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 5px;
  padding: 7px 0 0 20px;
  color: var(--soft);
  font-size: 11px;
}
.composer {
  flex: none;
  background: var(--sub);
  padding: 5px 13px 11px;
  border-top: 1px solid var(--line);
  font-size: 12px;
}
.suggestions {
  max-height: 19vh;
  overflow: auto;
  padding: 4px 6px 6px;
}
.record {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  text-align: left;
  width: 100%;
  padding: 6px;
  font:
    13px Consolas,
    monospace;
}
.record:hover {
  background: var(--highlight);
  color: var(--mint);
}
.cmd-row {
  margin-bottom: 4px;
  min-width: 0;
}
.cmd-tool {
  padding: 6px 8px;
  border-radius: 5px;
  font-size: 12px;
  flex: none;
}
.cmd-tool:hover {
  background: light-dark(#e9f0f6, #253344);
}
.cmd-targets {
  max-height: 20vh;
  overflow: auto;
  padding: 8px 5px;
  border-bottom: 1px solid var(--line);
}
label {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}
.cmd-targets label {
  padding: 5px 2px;
}
input {
  accent-color: var(--mint);
}
.cmd-line textarea {
  flex: 1;
  min-width: 0;
  resize: vertical;
  max-height: 20vh;
  min-height: 34px;
  font:
    14px/1.4 Consolas,
    monospace;
}
.cmd-line textarea:focus {
  border-color: var(--mint);
}
</style>
