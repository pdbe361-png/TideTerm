<script setup lang="ts">
import { onMounted, onBeforeUnmount, computed, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { useSessions } from '../sessions/store'
import { useOps } from './store'
import { copyText } from '../stability/clipboard'
import { displayJson, jsonRanges } from '../terminal/jsonOutput'
import { ArrowDownToLine, Bookmark, Play, Square, RefreshCw } from 'lucide-vue-next'
type Kind =
  | { kind: 'terminal' | 'snapshot' | 'archive' }
  | { kind: 'file'; path: string; fromStart: boolean }
  | { kind: 'docker' | 'systemd'; object: string }
type Source = {
  id: string
  profileId: string
  name: string
  kind: Kind
  connectionId: string
  created: number
  active: boolean
  controllable: boolean
  status: string
  bytes: number
  dropped: number
  watermark: number
}
type Cursor = { at: number; id: number }
type Row = {
  id: number
  sourceId: string
  at: number
  received: number
  level: string
  text: string
  sourceTime?: string
  marked: boolean
  command?: string
}
type Page = { rows: Row[]; next?: Cursor; scanned: number }
type Policy = { days: number; totalMib: number; sourceMib: number; newSessions: boolean }
type PolicyInfo = { settings: Policy; enabled: string[] }
const emit = defineEmits<{ analyze: [text: string] }>()
const s = useSessions(),
  ops = useOps()
const tabs = computed(() => s.tabs.filter((t) => !t.masked && !t.dormant && t.phase === 'online'))
const tab = ref(s.active?.connectionId ?? ''),
  kind = ref<'terminal' | 'file' | 'docker' | 'systemd'>('terminal'),
  object = ref(''),
  fromStart = ref(false)
const sources = ref<Source[]>([]),
  selected = ref<string[]>([]),
  project = ref(''),
  group = ref(''),
  rows = ref<Row[]>([])
const level = ref(''),
  phrase = ref(''),
  regex = ref(false),
  marked = ref(false),
  repeats = ref(false),
  ascending = ref(false)
const from = ref(''),
  to = ref(''),
  following = ref(true),
  policy = ref<PolicyInfo>(),
  policyGroup = ref(''),
  err = ref(''),
  notice = ref(''),
  busy = ref(false),
  running = ref(false)
const next = ref<Cursor>(),
  cursor = ref<Cursor>(),
  previous = ref<(Cursor | undefined)[]>([]),
  scanned = ref(0)
const expanded = ref<number[]>([]),
  selectedRows = ref<number[]>([]),
  foldStacks = ref(false),
  openStacks = ref<number[]>([]),
  removeConfirm = ref('')
const displayed = computed(() => {
  const ordered = ascending.value ? rows.value : [...rows.value].reverse()
  const groups: { row: Row; stack: Row[] }[] = []
  for (const row of ordered) {
    const last = groups.at(-1)
    const continuation =
      /^(?:\s+at\s|\s+File\s|\s+\.\.\.\s|\s*Caused by:|\s*During handling)/i.test(row.text)
    if (
      last &&
      continuation &&
      last.row.sourceId === row.sourceId &&
      (last.row.level === 'error' ||
        /exception|traceback/i.test(last.row.text) ||
        last.stack.length) &&
      Math.abs(row.at - last.row.at) < 10000
    ) {
      last.stack.push(row)
    } else groups.push({ row, stack: [] })
  }
  return (ascending.value ? groups : groups.reverse()).flatMap((g) =>
    foldStacks.value && g.stack.length && !openStacks.value.includes(g.row.id)
      ? [{ row: g.row, hidden: g.stack.length }]
      : [{ row: g.row, hidden: 0 }, ...g.stack.map((row) => ({ row, hidden: 0 }))],
  )
})
const groups = computed(() => [...new Set(s.profiles.map((p) => p.group))].sort())
const profiles = computed(() =>
  s.profiles.filter(
    (p) =>
      (!project.value ||
        ops.projects.find((i) => i.id === project.value)?.detail.members.includes(p.id)) &&
      (!group.value || p.group === (group.value === 'ungrouped' ? '' : group.value)),
  ),
)
const visibleSources = computed(() =>
  sources.value.filter(
    (src) => (!project.value && !group.value) || profiles.value.some((p) => p.id === src.profileId),
  ),
)
const scoped = computed(() =>
  visibleSources.value
    .filter((src) => !selected.value.length || selected.value.includes(src.id))
    .map((src) => src.id),
)
const activeTab = computed(() => tabs.value.find((t) => t.connectionId === tab.value))
const profileChoices = computed(() =>
  s.profiles.filter(
    (p) =>
      !policyGroup.value ||
      p.group === (policyGroup.value === 'ungrouped' ? '' : policyGroup.value),
  ),
)
const policyCount = computed(
  () => profileChoices.value.filter((p) => policy.value?.enabled.includes(p.id)).length,
)
const labels = {
  terminal: '终端实时输出',
  file: '远程日志文件',
  docker: 'Docker 日志',
  systemd: 'Systemd 日志',
  snapshot: '终端快照',
  archive: '历史归档',
}
const statusLabel: Record<string, string> = {
  running: '采集中',
  otherWindow: '其他窗口采集中',
  stopped: '已停止',
  interrupted: '已中断',
  storage: '存储失败',
  sftp: '文件读取失败',
  network: '连接异常',
  remoteLog: '远端日志命令失败',
  invalid: '无效日志文件',
}
const severity: Record<string, string> = {
  error: '错误',
  warn: '警告',
  info: '信息',
  success: '成功',
  debug: '调试',
  other: '其他',
}
let timer: ReturnType<typeof setInterval> | undefined,
  debounce: ReturnType<typeof setTimeout> | undefined
let generation = 0,
  disposed = false,
  refreshing = false
function error(e: unknown) {
  err.value =
    e === 'regex'
      ? '正则表达式无效或过于复杂'
      : e === 'large'
        ? '导出范围过大，请缩小筛选范围'
        : e === 'exists'
          ? '文件已存在，请选择不同的文件名'
          : e === 'busy'
            ? '任务已达上限或正在停止'
            : e === 'invalid'
              ? '请检查日志来源、日期范围或设置'
              : '日志中心操作失败，请重试'
}
function filter() {
  return {
    sources: scoped.value,
    level: level.value,
    query: phrase.value,
    regex: regex.value,
    marked: marked.value,
    repeats: repeats.value,
    ascending: ascending.value,
    from: from.value ? new Date(from.value).getTime() : null,
    to: to.value ? new Date(to.value).getTime() : null,
    cursor: cursor.value ?? null,
  }
}
let sourceRevision = ''
async function fetchSources() {
  const data = await invoke<Source[]>('log_sources')
  if (disposed || !data) return false
  const latest = data
    .map((v) => [v.id, v.status, v.bytes, v.dropped, v.watermark].join(':'))
    .join('|')
  const changed = sourceRevision !== latest
  sourceRevision = latest
  sources.value = data
  return changed
}
async function query() {
  const token = ++generation,
    criteria = filter()
  if (!criteria.sources.length) {
    rows.value = []
    next.value = undefined
    scanned.value = 0
    running.value = false
    return
  }
  running.value = true
  try {
    const result = await invoke<Page>('log_query', { filter: criteria })
    if (token !== generation || disposed || !result) return
    rows.value = result.rows
    next.value = result.next
    scanned.value = result.scanned
    err.value = ''
    selectedRows.value = selectedRows.value.filter((id) => rows.value.some((r) => r.id === id))
  } catch (e) {
    if (token === generation && !disposed) error(e)
  } finally {
    if (token === generation) running.value = false
  }
}
async function refresh(force = true) {
  if (refreshing) return
  refreshing = true
  try {
    const changed = await fetchSources()
    if (changed || force) await query()
  } catch (e) {
    if (!disposed) error(e)
  } finally {
    refreshing = false
  }
}
function reset() {
  cursor.value = undefined
  previous.value = []
  generation++
  running.value = false
  clearTimeout(debounce)
  debounce = setTimeout(() => void query(), 200)
}
watch(
  [selected, project, group, level, phrase, regex, marked, repeats, ascending, from, to],
  reset,
  { deep: true },
)
watch(project, () => {
  selected.value = []
})
watch(group, () => {
  selected.value = []
})
function page(forward: boolean) {
  if (forward && next.value) {
    previous.value.push(cursor.value)
    cursor.value = next.value
  } else if (!forward && previous.value.length) cursor.value = previous.value.pop()
  void query()
}
async function action(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  err.value = ''
  notice.value = ''
  try {
    await fn()
  } catch (e) {
    if (!disposed) error(e)
  } finally {
    busy.value = false
  }
}
function start() {
  void action(async () => {
    const target = activeTab.value
    if (!target) return
    const type =
      kind.value === 'terminal'
        ? { kind: 'terminal' }
        : kind.value === 'file'
          ? { kind: 'file', path: object.value, fromStart: fromStart.value }
          : { kind: kind.value, object: object.value }
    const id = await invoke<string>('log_start', {
      id: { tabId: target.tabId, connectionId: target.connectionId },
      kind: type,
      automatic: false,
    })
    await fetchSources()
    if (id) {
      project.value = ''
      group.value = ''
      await Promise.resolve()
      selected.value = [id]
      reset()
      await query()
    }
  })
}
function stop(source: string) {
  void action(async () => {
    await invoke('log_stop', { source })
    await refresh()
  })
}
function remove(source: string) {
  if (removeConfirm.value !== source) {
    removeConfirm.value = source
    return
  }
  removeConfirm.value = ''
  void action(async () => {
    await invoke('log_remove', { source })
    selected.value = selected.value.filter((id) => id !== source)
    await refresh()
  })
}
function toggle(id: string) {
  selected.value = selected.value.includes(id)
    ? selected.value.filter((x) => x !== id)
    : [...selected.value, id]
}
function savePolicy(enabled?: boolean) {
  void action(async () => {
    if (!policy.value) return
    const ids = enabled === undefined ? [] : profileChoices.value.map((p) => p.id)
    policy.value = await invoke('log_policy_save', {
      settings: policy.value.settings,
      ids,
      enabled: enabled ?? false,
    })
    notice.value = '日志记录策略已保存'
  })
}
function exportLog(json: boolean) {
  void action(async () => {
    if (!scoped.value.length) return
    const count = await invoke<number>('log_export', { filter: filter(), json })
    if (count) notice.value = uiText('已导出日志') + ' · ' + count
  })
}
function display(row: Row) {
  return displayJson(row.text, jsonRanges(row.text), expanded.value.includes(row.id))
    .map((p) => p.text)
    .join('')
}
function toggleStack(id: number) {
  openStacks.value = openStacks.value.includes(id)
    ? openStacks.value.filter((n) => n !== id)
    : [...openStacks.value, id]
}
function toggleRow(id: number) {
  expanded.value = expanded.value.includes(id)
    ? expanded.value.filter((i) => i !== id)
    : [...expanded.value, id]
}
function bookmark(row: Row) {
  void action(async () => {
    await invoke('log_bookmark', { id: row.id, marked: !row.marked })
    await query()
  })
}
function analyze() {
  const text = rows.value
    .filter((r) => selectedRows.value.includes(r.id))
    .map((r) => r.text)
    .join('\n')
    .slice(0, 32768)
  if (text) emit('analyze', text)
}
function label(src: Source) {
  const k = src.kind
  return (
    uiText(labels[k.kind]) +
    (k.kind === 'file'
      ? ' · ' + k.path
      : k.kind === 'docker' || k.kind === 'systemd'
        ? ' · ' + k.object
        : '')
  )
}
const name = (id: string) => sources.value.find((src) => src.id === id)?.name ?? id
function time(value: number) {
  const d = new Date(value)
  return Number.isFinite(d.getTime()) ? d.toLocaleString() : '—'
}
onMounted(async () => {
  try {
    policy.value = await invoke<PolicyInfo>('log_policy')
    await refresh()
  } catch (e) {
    if (!disposed) error(e)
  }
  if (disposed) return
  timer = setInterval(() => {
    if (following.value && !cursor.value && !running.value && !busy.value) void refresh(false)
  }, 1500)
})
onBeforeUnmount(() => {
  disposed = true
  generation++
  clearInterval(timer)
  clearTimeout(debounce)
})
</script>
<template>
  <div class="op-row live-log-tools">
    <select v-model="tab" :aria-label="uiText('日志连接')">
      <option value="">{{ uiText('请选择终端') }}</option>
      <option v-for="t in tabs" :key="t.connectionId" :value="t.connectionId">{{ t.name }}</option>
    </select>
    <select v-model="kind" :aria-label="uiText('日志来源')">
      <option value="terminal">{{ uiText(labels.terminal) }}</option>
      <option v-if="activeTab?.target.type === 'ssh'" value="file">
        {{ uiText(labels.file) }}
      </option>
      <option v-if="activeTab?.target.type === 'ssh'" value="docker">
        {{ uiText(labels.docker) }}
      </option>
      <option v-if="activeTab?.target.type === 'ssh'" value="systemd">
        {{ uiText(labels.systemd) }}
      </option>
    </select>
    <input
      v-if="kind !== 'terminal'"
      v-model="object"
      class="grow"
      :aria-label="uiText('远程日志源')"
      :placeholder="
        kind === 'file' ? '/var/log/app.log' : kind === 'docker' ? 'container' : 'service.service'
      "
    />

    <label v-if="kind === 'file'" class="check">
      <input type="checkbox" v-model="fromStart" />
      {{ uiText('从文件开头读取') }}
    </label>
    <button
      class="primary"
      :disabled="busy || !activeTab || (kind !== 'terminal' && !object.trim())"
      @click="start"
    >
      <Play :size="15" />
      {{ uiText('开始采集') }}
    </button>
  </div>
  <details class="live-log-card">
    <summary>{{ uiText('自动记录与归档保留策略') }}</summary>
    <p>
      {{ uiText('开启后会保存符合条件的远端输出，已识别的敏感行会遮蔽。采集任务可独立停止。') }}
    </p>
    <template v-if="policy">
      <div class="op-row live-log-tools">
        <select v-model="policyGroup" :aria-label="uiText('记录策略分组')">
          <option value="">{{ uiText('全部分组') }}</option>
          <option v-for="g in groups" :key="g" :value="g || 'ungrouped'">
            {{ g || uiText('未分组') }}
          </option>
        </select>
        <small>{{ policyCount }} / {{ profileChoices.length }}</small>
        <button :disabled="busy" @click="savePolicy(true)">{{ uiText('批量启用记录') }}</button>
        <button :disabled="busy" @click="savePolicy(false)">{{ uiText('批量关闭记录') }}</button>
        <label class="check">
          <input type="checkbox" v-model="policy.settings.newSessions" />
          {{ uiText('新会话默认记录') }}
        </label>
      </div>
      <div class="op-row live-log-tools">
        <label class="field">
          {{ uiText('保留天数') }}
          <input type="number" min="1" max="90" v-model.number="policy.settings.days" />
        </label>
        <label class="field">
          {{ uiText('总容量 MiB') }}
          <input type="number" min="16" max="5120" v-model.number="policy.settings.totalMib" />
        </label>
        <label class="field">
          {{ uiText('每来源 MiB') }}
          <input
            type="number"
            min="1"
            :max="policy.settings.totalMib"
            v-model.number="policy.settings.sourceMib"
          />
        </label>
        <button :disabled="busy" @click="savePolicy()">{{ uiText('保存策略') }}</button>
      </div>
    </template>
  </details>
  <div class="op-row live-log-tools">
    <select v-model="project" :aria-label="uiText('日志项目')">
      <option value="">{{ uiText('全部项目') }}</option>
      <option v-for="p in ops.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
    </select>
    <select v-model="group" :aria-label="uiText('日志分组')">
      <option value="">{{ uiText('全部分组') }}</option>
      <option v-for="g in groups" :key="g" :value="g || 'ungrouped'">
        {{ g || uiText('未分组') }}
      </option>
    </select>
    <button @click="selected = []">{{ uiText('全部来源') }}</button>
    <span class="grow"></span>
    <label class="check">
      <input type="checkbox" v-model="following" />
      {{ uiText('实时跟随') }}
    </label>
    <button :disabled="running" @click="refresh()">
      <RefreshCw :size="14" />
      {{ uiText('刷新') }}
    </button>
  </div>
  <div class="live-source-list">
    <p v-if="!visibleSources.length" class="hint">
      {{ uiText('暂无日志来源。选择已连接的终端或导入日志快照。') }}
    </p>
    <div v-for="src in visibleSources" :key="src.id" class="live-source" :data-source-id="src.id">
      <label class="check grow">
        <input type="checkbox" :checked="selected.includes(src.id)" @change="toggle(src.id)" />
        <span>
          <b>{{ src.name }}</b>
          <small>{{ label(src) }} · {{ time(src.created) }}</small>
        </span>
      </label>
      <small :class="{ mint: src.active }">
        {{ uiText(statusLabel[src.status] || src.status) }} · {{ Math.ceil(src.bytes / 1024) }} KiB
        <span v-if="src.dropped">· {{ src.dropped }} B {{ uiText('丢弃') }}</span>
      </small>
      <button v-if="src.active && src.controllable" :disabled="busy" @click="stop(src.id)">
        <Square :size="13" />
        {{ uiText('停止') }}
      </button>
      <template v-else-if="!src.active">
        <button v-if="removeConfirm === src.id" @click="removeConfirm = ''">
          {{ uiText('取消') }}
        </button>
        <button :disabled="busy" @click="remove(src.id)">
          {{ uiText(removeConfirm === src.id ? '确认删除日志来源' : '移除来源') }}
        </button>
      </template>
    </div>
  </div>
  <div class="op-row live-log-tools">
    <input
      v-model="phrase"
      class="grow"
      :aria-label="uiText('搜索实时日志')"
      :placeholder="uiText('搜索实时日志')"
    />
    <select v-model="level" :aria-label="uiText('日志级别')">
      <option value="">{{ uiText('全部级别') }}</option>
      <option v-for="(l, key) in severity" :value="key" :key="key">{{ uiText(l) }}</option>
    </select>
    <label class="check">
      <input type="checkbox" v-model="regex" />
      {{ uiText('正则') }}
    </label>
    <label class="check">
      <input type="checkbox" v-model="marked" />
      {{ uiText('仅书签') }}
    </label>
    <label class="check">
      <input type="checkbox" v-model="repeats" />
      {{ uiText('仅看重复内容') }}
    </label>
    <label class="check">
      <input type="checkbox" v-model="ascending" />
      {{ uiText('按时间升序') }}
    </label>
    <label class="check">
      <input type="checkbox" v-model="foldStacks" />
      {{ uiText('折叠堆栈') }}
    </label>
  </div>
  <div class="op-row live-log-tools">
    <label>
      {{ uiText('开始时间') }}
      <input type="datetime-local" v-model="from" />
    </label>
    <label>
      {{ uiText('结束时间') }}
      <input type="datetime-local" v-model="to" />
    </label>
    <span class="grow"></span>
    <button :disabled="!scoped.length || busy" @click="exportLog(false)">
      <ArrowDownToLine :size="14" />
      {{ uiText('导出文本') }}
    </button>
    <button :disabled="!scoped.length || busy" @click="exportLog(true)">
      {{ uiText('导出 JSONL') }}
    </button>
  </div>
  <p v-if="err" role="alert">{{ uiText(err) }}</p>
  <p v-if="notice" role="status">{{ notice }}</p>
  <div class="live-rows">
    <p v-if="!rows.length" class="hint">
      {{ uiText('没有符合条件的日志。') }}
      <span v-if="next">{{ uiText('可继续查看下一页。') }}</span>
    </p>
    <div v-for="{ row, hidden } in displayed" :key="row.id" class="live-row">
      <input
        type="checkbox"
        v-model="selectedRows"
        :value="row.id"
        :aria-label="uiText('选择日志行')"
      />
      <small :title="row.sourceTime">
        {{ time(row.at) }}
        <br />
        {{ name(row.sourceId) }}
      </small>
      <small :data-level="row.level">{{ uiText(severity[row.level] || row.level) }}</small>
      <div>
        <small v-if="row.command" :title="row.command">
          {{ uiText('关联命令') }} · {{ row.command }}
        </small>
        <code @dblclick="toggleRow(row.id)">{{ display(row) }}</code>
        <button v-if="hidden" @click="toggleStack(row.id)">
          {{ uiText('展开堆栈') }} · {{ hidden }}
        </button>
      </div>
      <button
        class="icon"
        :class="{ mint: row.marked }"
        :title="uiText('日志书签')"
        :aria-label="uiText('日志书签')"
        @click="bookmark(row)"
      >
        <Bookmark :size="15" :fill="row.marked ? 'currentColor' : 'none'" />
      </button>
      <button @click="toggleRow(row.id)" :title="uiText('展开日志')">↕</button>
    </div>
  </div>
  <div class="op-row">
    <small class="grow">{{ rows.length }} {{ uiText('条 · 已扫描') }} {{ scanned }}</small>
    <button
      :disabled="!selectedRows.length"
      @click="
        copyText(
          rows
            .filter((r) => selectedRows.includes(r.id))
            .map((r) => r.text)
            .join('\n'),
        )
      "
    >
      {{ uiText('复制选中') }}
    </button>
    <button :disabled="!selectedRows.length" @click="analyze">
      {{ uiText('AI 分析选中日志') }}
    </button>
    <button :disabled="!previous.length || running" @click="page(false)">
      {{ uiText('上一页') }}
    </button>
    <button :disabled="!next || running" @click="page(true)">{{ uiText('下一页') }}</button>
  </div>
</template>
<style scoped>
.op-row,
.live-source {
  flex-wrap: wrap;
}
.live-log-tools {
  flex-wrap: wrap;
}
.live-log-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 10px 12px;
}
.live-log-card summary {
  cursor: pointer;
}
.live-log-card .op-row {
  margin: 8px 0;
}
.live-log-card .field input {
  max-width: 120px;
}
.live-source-list {
  border: 1px solid var(--line);
  border-radius: 7px;
  max-height: 204px;
  overflow: auto;
  flex: none;
}
.live-source {
  display: flex;
  align-items: center;
  gap: 10px;
  border-bottom: 1px solid var(--line);
  padding: 6px 10px;
}
.live-source:last-child {
  border-bottom: 0;
}
.live-source span {
  display: grid;
  gap: 2px;
  overflow-wrap: anywhere;
}
.live-rows {
  flex: 1 0 220px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
  user-select: text;
}
.live-row {
  display: grid;
  grid-template-columns: 18px minmax(112px, 148px) 44px minmax(0, 1fr) 28px 28px;
  align-items: start;
  gap: 7px;
  padding: 7px 8px;
  border-bottom: 1px solid var(--line);
}
.live-row code {
  font:
    13px/1.5 Consolas,
    monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.live-row small {
  overflow-wrap: anywhere;
}
[data-level='error'] {
  color: #ff9393;
}
[data-level='warn'] {
  color: #ffcb6b;
}
[data-level='success'],
.mint {
  color: var(--mint);
}
</style>
