<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { History, Star, X, Copy, Trash2, PenLine } from 'lucide-vue-next'
import { useSessions } from '../sessions/store'
import { useOps } from '../ops/store'
import {
  historyPolicies,
  journal,
  journals,
  keyFor,
  retainJournals,
  type RecordItem,
} from './journal'
import { confidential } from './privacy'
import { copyText } from '../stability/clipboard'
import { tabAddress } from '../sessions/navigation'
import DockSelect from '../workspace/DockSelect.vue'
import type { DockSide } from '../workspace/model'
const props = defineProps<{ docked?: boolean }>()
const emit = defineEmits<{ close: []; fill: [value: string]; dock: [side: DockSide] }>()
const sessions = useSessions(),
  ops = useOps()
const box = ref<HTMLElement>()
const original = sessions.active!
const token = original.connectionId
const active = keyFor(original.target)
const allMatches = '__matched_history__'
type HistoryRow = RecordItem & { owner: string; label: string }
const scope = ref(active),
  project = ref(''),
  group = ref<string | null>(null),
  category = ref(''),
  text = ref(''),
  savedOnly = ref(false),
  frequency = ref(false),
  archive = ref(false)
const editing = ref<HistoryRow>(),
  preview = ref(''),
  error = ref(''),
  busy = ref(false),
  confirm = ref('')
const profiles = computed(() =>
  sessions.profiles.filter(
    (p) =>
      (group.value === null ||
        p.group === group.value ||
        (!!group.value && p.group.startsWith(group.value + '/'))) &&
      (!project.value ||
        ops.projects.find((i) => i.id === project.value)?.detail.members.includes(p.id)),
  ),
)
const batchScopes = computed(() =>
  profiles.value.map((profile) => keyFor({ type: 'ssh', profile })),
)
const policySnapshot = ref<Record<string, boolean>>({})
const policyBusy = ref(false)
const policyError = ref('')
const matchedEnabled = computed(
  () =>
    batchScopes.value.filter((key) => journals[key]?.enabled ?? policySnapshot.value[key]).length,
)
const policiesKnown = computed(() =>
  batchScopes.value.every((key) => journals[key] || Object.hasOwn(policySnapshot.value, key)),
)
let policySequence = 0
const targets = computed(() => {
  const options = new Map<string, string>()
  if (group.value === null && !project.value)
    options.set(
      active,
      original.target.type === 'ssh' ? original.name + ' · ' + tabAddress(original) : original.name,
    )
  for (const p of profiles.value)
    options.set(
      keyFor({ type: 'ssh', profile: p }),
      p.name + ' · ' + p.user + '@' + p.host + ':' + p.port,
    )
  const labels = new Map<string, number>()
  for (const label of options.values()) labels.set(label, (labels.get(label) || 0) + 1)
  for (const p of profiles.value) {
    const key = keyFor({ type: 'ssh', profile: p })
    const label = options.get(key)!
    if (labels.get(label)! > 1) options.set(key, label + ' · ' + p.id.slice(0, 8))
  }
  return options
})
const groups = computed(() => {
  const paths = new Set<string>()
  for (const { group } of sessions.profiles) {
    const parts = group.split('/')
    for (let n = 1; n <= parts.length; n++) {
      const path = parts.slice(0, n).join('/')
      if (path) paths.add(path)
    }
  }
  return [...paths].sort((a, b) => a.localeCompare(b))
})
const aggregate = computed(() => scope.value === allMatches)
watch(
  () => (aggregate.value ? [...targets.value.keys()] : scope.value ? [scope.value] : []),
  (keys, _, onCleanup) => onCleanup(retainJournals(keys)),
  { immediate: true, flush: 'sync' },
)
const data = computed(() => journals[scope.value])
const entries = computed<HistoryRow[]>(() => {
  const keys = aggregate.value ? [...targets.value.keys()] : [scope.value]
  return keys.flatMap((owner) =>
    (journals[owner]?.entries ?? []).map((item) => ({
      ...item,
      owner,
      label: targets.value.get(owner) || '',
    })),
  )
})
const categories = computed(() =>
  Array.from(new Set(entries.value.map((r) => r.category).filter(Boolean))),
)
const matching = computed(() => {
  const rows = entries.value.filter(
    (i) =>
      (!savedOnly.value || i.star) &&
      (!category.value || i.category === category.value) &&
      [i.text, i.category, i.help, i.label]
        .join(' ')
        .toLowerCase()
        .includes(text.value.trim().toLowerCase()),
  )
  return rows.sort((a, b) => (frequency.value ? b.count - a.count : 0) || b.last - a.last)
})
const page = ref(1)
const pageSize = 100
const pageCount = computed(() => Math.max(1, Math.ceil(matching.value.length / pageSize)))
const visibleRows = computed(() =>
  matching.value.slice((page.value - 1) * pageSize, page.value * pageSize),
)
watch([scope, text, category, savedOnly, frequency], () => {
  page.value = 1
})
watch(pageCount, (n) => {
  page.value = Math.min(page.value, n)
})
let closed = false
onBeforeUnmount(() => {
  closed = true
  window.removeEventListener('focus', refreshPoliciesOnFocus)
})
async function updatePolicies(enabled?: boolean) {
  const keys = [...batchScopes.value]
  const sequence = ++policySequence
  policyBusy.value = true
  policyError.value = ''
  try {
    const rows = await historyPolicies(keys, enabled)
    if (closed || sequence !== policySequence) return
    policySnapshot.value = Object.fromEntries(rows.map(({ scope, enabled }) => [scope, enabled]))
  } catch (reason) {
    if (closed || sequence !== policySequence) return
    policyError.value =
      reason === 'stale'
        ? '会话资料已变化，请重新核对目标后重试。'
        : '无法更新匹配会话的历史开关，请重试。'
  } finally {
    if (sequence === policySequence) policyBusy.value = false
  }
}
watch(batchScopes, () => void updatePolicies(), { immediate: true })
function refreshPoliciesOnFocus() {
  if (!busy.value && !policyBusy.value) void updatePolicies()
}
function toggleArchive() {
  reset()
  archive.value = !archive.value
}
function reset() {
  editing.value = undefined
  confirm.value = ''
  preview.value = ''
  error.value = ''
}
watch([group, project], () => {
  category.value = ''
  page.value = 1
  const keys = [...targets.value.keys()]
  scope.value = archive.value || keys.length < 2 ? keys[0] || '' : allMatches
  if (aggregate.value) void update('read')
})
watch(scope, () => {
  reset()
  if (aggregate.value) archive.value = false
  category.value = ''
  void update('read')
})
watch(
  () => sessions.active?.connectionId,
  () => {
    if (!props.docked) emit('close')
  },
)
onMounted(() => {
  if (box.value instanceof HTMLDialogElement) box.value.showModal()
  window.addEventListener('focus', refreshPoliciesOnFocus)
  void update('read')
})
async function update(op: string, extra: Record<string, unknown> = {}, owner = scope.value) {
  if (!owner || busy.value) return
  busy.value = true
  try {
    if (op === 'read' && owner === allMatches) {
      const keys = [...targets.value.keys()]
      let failed = 0
      for (let i = 0; i < keys.length && !closed; i += 4) {
        const results = await Promise.allSettled(keys.slice(i, i + 4).map((key) => journal(key)))
        failed += results.filter((result) => result.status === 'rejected').length
      }
      reset()
      if (failed) error.value = '有 ' + failed + ' 个目标的历史读取失败，请检查存储状态。'
      return
    }
    if (owner === allMatches) return
    const result = await journal(owner, op, extra)
    if (batchScopes.value.includes(owner)) {
      policySnapshot.value = { ...policySnapshot.value, [owner]: result.enabled }
    }
    for (const t of sessions.tabs) {
      if (op !== 'clearAll' && owner !== keyFor(t.target)) continue
      if (op === 'clear' || op === 'clearAll') {
        t.history = []
        t.recentCommands = []
      } else if (op === 'remove') {
        t.history = t.history.filter((c) => c !== extra.command)
        t.recentCommands = t.recentCommands?.filter((c) => c !== extra.command)
      }
    }
    reset()
  } catch {
    error.value = '无法读取或更新历史。请检查 Windows 账户和存储状态，原数据已保留。'
  } finally {
    busy.value = false
  }
}
function save(i: HistoryRow, star = i.star) {
  if (confidential(i.category + ' ' + i.help)) {
    error.value = '备注或分类疑似含有敏感信息'
    return
  }
  void update(
    'edit',
    { command: i.text, category: i.category.trim(), note: i.help.trim(), star },
    i.owner,
  )
}
function fill(i: HistoryRow) {
  if (i.owner === active && sessions.active?.connectionId === token) emit('fill', i.text)
}
async function copy(i: RecordItem) {
  try {
    await copyText(i.text)
  } catch {
    error.value = '无法写入剪贴板'
  }
}
const archiveNotice = ref('')
async function indexArchive(id: number) {
  busy.value = true
  archiveNotice.value = ''
  try {
    await invoke('log_import_archive', { scope: scope.value, id, name: '输出归档 #' + id })
    archiveNotice.value = '已保存到实时日志中心'
  } catch {
    error.value = '归档读取失败'
  } finally {
    busy.value = false
  }
}
async function read(id: number) {
  busy.value = true
  try {
    preview.value = await invoke('archived_output', { scope: scope.value, id })
  } catch {
    error.value = '归档读取失败'
  } finally {
    busy.value = false
  }
}
const retention = ref(0)
function changePeriod(e: Event) {
  const field = e.target as HTMLSelectElement
  retention.value = Number(field.value)
  if (!data.value) return
  field.value = String(data.value.days)
  confirm.value = 'retention'
}
function close() {
  if (preview.value || editing.value || confirm.value) reset()
  else emit('close')
}
</script>
<template>
  <component
    :is="docked ? 'section' : 'dialog'"
    ref="box"
    class="journal"
    :class="{ docked }"
    :aria-label="uiText('命令历史管理')"
    @cancel.prevent="close"
    @keydown.esc.stop="docked && close()"
  >
    <header>
      <History :size="18" />
      <b>{{ uiText('命令历史') }}</b>
      <button
        class="ghost"
        :disabled="aggregate || busy || policyBusy || !scope"
        @click="toggleArchive"
      >
        {{ archive ? uiText('返回命令') : uiText('输出归档') }}
      </button>
      <span class="grow" />
      <DockSelect v-if="!docked" panel="history" side="dialog" @change="emit('dock', $event)" />
      <button :aria-label="uiText('关闭历史管理')" class="icon" @click="emit('close')">
        <X />
      </button>
    </header>
    <div class="filters">
      <select :aria-label="uiText('历史项目')" v-model="project" :disabled="busy || policyBusy">
        <option value="">{{ uiText('全部项目') }}</option>
        <option v-for="p in ops.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <select :aria-label="uiText('历史分组')" v-model="group" :disabled="busy || policyBusy">
        <option :value="null">{{ uiText('全部分组') }}</option>
        <option value="">{{ uiText('未分组') }}</option>
        <option v-for="g in groups" :key="g">{{ g }}</option>
      </select>
      <select :aria-label="uiText('历史服务器')" v-model="scope" :disabled="busy || policyBusy">
        <option v-if="!archive && targets.size > 1" :value="allMatches">
          {{ uiText('全部匹配目标（') }}{{ targets.size }}）
        </option>
        <option v-for="[id, label] in targets" :key="id" :value="id">{{ label }}</option>
      </select>
    </div>
    <div v-if="!archive && batchScopes.length > 1" class="history-policies">
      <div class="policy-actions">
        <div class="grow">
          <strong>{{ uiText('匹配会话的命令历史') }}</strong>
          <p v-if="policiesKnown" class="policy-count" role="status">
            {{ uiText('已开启') }}
            <b>{{ matchedEnabled }} / {{ batchScopes.length }}</b>
          </p>
          <p v-else-if="policyBusy" class="policy-count" role="status">
            {{ uiText('正在核对会话历史开关…') }}
          </p>
          <p v-else class="policy-count" role="status">{{ uiText('开关状态暂不可用') }}</p>
        </div>
        <button
          class="ghost"
          :disabled="busy || policyBusy || (policiesKnown && matchedEnabled === batchScopes.length)"
          @click="updatePolicies(true)"
        >
          {{ uiText('开启全部匹配会话') }}
        </button>
        <button
          class="ghost"
          :disabled="busy || policyBusy || (policiesKnown && matchedEnabled === 0)"
          @click="updatePolicies(false)"
        >
          {{ uiText('关闭全部匹配会话') }}
        </button>
      </div>
      <p>
        {{
          uiText('按上方项目和分组筛选已保存 SSH 会话，批量设置无需建立连接。关闭后保留已有历史。')
        }}
      </p>
      <p v-if="policyError" role="alert">{{ uiMessage(policyError) }}</p>
    </div>
    <template v-if="!scope">
      <p>{{ uiText('没有匹配的会话') }}</p>
    </template>
    <template v-else-if="data || aggregate">
      <div v-if="archive && data">
        <p>{{ uiText('手动保存的命令输出，按目标最多保留 20 份。旧归档会被替换。') }}</p>
        <p v-if="archiveNotice" role="status">{{ uiText(archiveNotice) }}</p>
        <pre v-if="preview">{{ preview }}</pre>
        <button v-if="preview" @click="reset">{{ uiText('返回列表') }}</button>
        <div v-else class="results">
          <div class="row" v-for="item in data.archives" :key="item.id">
            <button class="grow truncate" @click="read(item.id)">{{ item.text }}</button>
            <small>{{ new Date(item.last).toLocaleString() }}</small>
            <button :disabled="busy" @click="indexArchive(item.id)">
              {{ uiText('索引到日志中心') }}
            </button>
            <button @click="update('forget', { id: item.id })">{{ uiText('移除归档') }}</button>
          </div>
          <p v-if="!data.archives.length">{{ uiText('暂无输出归档') }}</p>
        </div>
      </div>
      <template v-else>
        <div class="enable" v-if="data">
          <label class="flex items-center gap-2">
            <input
              type="checkbox"
              :checked="data.enabled"
              :disabled="busy || policyBusy"
              @change="update(data.enabled ? 'disable' : 'enable')"
            />
            {{ uiText('在此目标保存命令历史') }}
          </label>
          <select
            :aria-label="uiText('历史保留期限')"
            :value="data.days"
            :disabled="busy || policyBusy"
            @change="changePeriod"
          >
            <option :value="0">{{ uiText('不按天过期') }}</option>
            <option v-for="days in [7, 30, 90]" :key="days" :value="days">
              {{ uiText('保留') }} {{ days }} {{ uiText('天') }}
            </option>
          </select>
        </div>
        <p v-if="data">
          {{
            uiText(
              '开启后符合条件的单行命令会由 Windows 当前用户加密保存，每目标最多 500 条。请勿输入凭据。关闭后保留旧记录，仅收藏项参与提示。',
            )
          }}
        </p>
        <p v-else>
          {{ uiText('已匹配') }} {{ targets.size }}
          {{ uiText('个目标。仅当前连接的命令可直接填入命令栏。') }}
        </p>
        <p v-if="aggregate && busy">{{ uiText('正在读取匹配目标的历史…') }}</p>
        <div class="filterbar">
          <input :placeholder="uiText('搜索命令、备注或分类')" v-model="text" class="grow" />
          <select v-model="category" :aria-label="uiText('历史分类')">
            <option value="">{{ uiText('全部分类') }}</option>
            <option v-for="c in categories" :key="c">{{ c }}</option>
          </select>
          <button :class="{ on: savedOnly }" @click="savedOnly = !savedOnly">
            {{ uiText('仅收藏') }}
          </button>
          <button @click="frequency = !frequency">
            {{ frequency ? uiText('按最近排序') : uiText('按频率排序') }}
          </button>
        </div>
        <div class="results" v-if="!editing">
          <div class="row" v-for="i in visibleRows" :key="JSON.stringify([i.owner, i.text])">
            <button
              class="icon"
              :aria-label="i.star ? uiText('取消收藏命令') : uiText('收藏命令')"
              :class="{ star: i.star }"
              :disabled="busy"
              @click="save(i, !i.star)"
            >
              <Star />
            </button>
            <div class="grow min-w-0">
              <code :title="i.text" class="truncate block">{{ i.text }}</code>
              <small v-if="aggregate" class="origin truncate block" :title="i.label">
                {{ i.label }}
              </small>
              <small>{{ [i.category, i.help].filter(Boolean).join(' · ') }}</small>
            </div>
            <small>
              {{ i.count }} {{ uiText('次') }}
              <br />
              {{ new Date(i.last).toLocaleString() }}
            </small>
            <button
              class="icon"
              :aria-label="uiText('备注分类')"
              :disabled="busy"
              @click="editing = { ...i }"
            >
              <PenLine />
            </button>
            <button class="icon" :aria-label="uiText('复制历史')" @click="copy(i)"><Copy /></button>
            <button
              :title="uiText('仅填入当前连接的命令栏')"
              :disabled="i.owner !== active || busy"
              @click="fill(i)"
            >
              {{ uiText('填入') }}
            </button>
            <button
              class="icon"
              :aria-label="uiText('删除历史')"
              :disabled="busy"
              @click="update('remove', { command: i.text }, i.owner)"
            >
              <Trash2 />
            </button>
          </div>
          <p v-if="!matching.length && !busy">
            {{
              uiText('暂无匹配的历史。打开记录后，在命令栏发送命令，或在已识别提示符的终端中输入。')
            }}
          </p>
        </div>
        <div v-if="!editing && pageCount > 1" class="pages">
          <button :disabled="page === 1" @click="page--">{{ uiText('上一页') }}</button>
          <span>{{ page }} / {{ pageCount }}</span>
          <button :disabled="page === pageCount" @click="page++">{{ uiText('下一页') }}</button>
        </div>
        <form v-if="editing" @submit.prevent="save(editing)">
          <code>{{ editing.text }}</code>
          <label>
            {{ uiText('分类') }}
            <input v-model="editing.category" maxlength="40" />
          </label>
          <label>
            {{ uiText('备注') }}
            <input v-model="editing.help" maxlength="160" />
          </label>
          <button type="button" class="ghost" @click="reset">{{ uiText('取消') }}</button>
          <button class="primary">{{ uiText('保存备注') }}</button>
        </form>
      </template>
      <div class="foot">
        <span v-if="error" role="alert">{{ uiMessage(error) }}</span>
        <span v-else>
          {{ archive ? data?.archives.length : matching.length }} {{ uiText('条') }}
        </span>
        <span class="grow" />
        <template v-if="confirm === 'retention'">
          <b>
            {{
              retention
                ? uiText('立即清除超过 ') +
                  retention +
                  uiText(' 天的非收藏历史，后续按此期限清理？')
                : uiText('关闭自动过期？')
            }}
          </b>
          <button @click="reset">{{ uiText('取消') }}</button>
          <button @click="update('retention', { days: retention })">
            {{ uiText('确认期限') }}
          </button>
        </template>
        <template v-else-if="confirm">
          <b v-if="confirm === 'clearAll'">
            {{ uiText('清空全部目标历史、收藏和输出归档？无法撤销。') }}
          </b>
          <b v-else>
            {{ uiText('清空当前目标的')
            }}{{ confirm === 'purge' ? uiText('输出归档') : uiText('历史记录') }}？
          </b>
          <button @click="reset">{{ uiText('取消') }}</button>
          <button @click="update(confirm)">{{ uiText('确认清空') }}</button>
        </template>
        <template v-else-if="data">
          <button :disabled="busy" @click="confirm = 'clearAll'">
            {{ uiText('清理全部目标') }}
          </button>
          <button :disabled="busy" @click="confirm = archive ? 'purge' : 'clear'">
            {{ archive ? uiText('清空归档') : uiText('清空当前目标历史') }}
          </button>
        </template>
      </div>
    </template>
    <p v-else>{{ uiMessage(error) || uiText('读取中…') }}</p>
  </component>
</template>
<style scoped>
.journal {
  background: var(--panel);
  color: light-dark(#225b83, #dae5f4);
  border: 1px solid light-dark(#c7d4e1, #354557);
  border-radius: 14px;
  width: min(820px, 94vw);
  margin: auto;
  padding: 18px 22px;
  max-height: 90vh;
  font-size: 13px;
  box-shadow: 0 16px 70px #0008;
}
.journal.docked {
  width: 100%;
  height: 100%;
  min-height: 0;
  max-height: none;
  padding: 10px 12px;
  border: 0;
  border-radius: 0;
  box-shadow: none;
  overflow: auto;
}
.journal.docked header {
  gap: 7px;
  flex-wrap: wrap;
  font-size: 13px;
  margin-bottom: 8px;
}
.journal.docked .filters {
  grid-template-columns: 1fr;
  gap: 5px;
}
.journal.docked .filterbar,
.journal.docked .foot,
.journal.docked .enable {
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.journal.docked .filterbar input {
  min-width: 100%;
  max-width: 100%;
}
.journal.docked .row {
  gap: 5px;
  flex-wrap: wrap;
  padding: 6px;
}
.journal.docked .row .grow {
  flex-basis: calc(100% - 57px);
}
.journal.docked .results {
  max-height: none;
  min-height: 65px;
}
.journal.docked p {
  font-size: 11px;
  margin: 4px 0;
}
.journal::backdrop {
  background: #030912af;
}
header,
.filters,
.filterbar,
.row,
.foot,
.enable {
  display: flex;
  align-items: center;
  gap: 12px;
}
header {
  font-size: 16px;
  color: var(--mint);
  margin-bottom: 16px;
}
.filters {
  display: grid;
  grid-template-columns: 1fr 1fr 2.5fr;
}
select,
input:not([type='checkbox']) {
  min-width: 0;
  background: light-dark(#ffffff, #0c121b);
  color: light-dark(#225b83, #d3e1ef);
  border: 1px solid light-dark(#c7d4e1, #334255);
  padding: 7px;
  border-radius: 6px;
}
.enable,
.filterbar,
.foot {
  margin-top: 14px;
}
.history-policies {
  margin-top: 12px;
  padding: 9px 12px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--sub);
}
.policy-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}
.policy-count {
  margin: 3px 0 0;
}
.policy-count b {
  color: var(--mint);
  font-variant-numeric: tabular-nums;
}
.history-policies > p {
  margin-bottom: 0;
}
input {
  accent-color: var(--mint);
}
.results,
pre {
  background: light-dark(#ffffff, #0c121b);
  min-height: 195px;
  max-height: 39vh;
  overflow: auto;
  margin: 12px 0;
  border-radius: 7px;
}
pre {
  white-space: pre-wrap;
  word-break: break-word;
  padding: 12px;
  user-select: text;
}
.row {
  padding: 9px 12px;
  border-bottom: 1px solid light-dark(#c7d4e1, #202b39);
}
small,
p {
  color: var(--soft);
}
p {
  margin: 8px 0;
  font-size: 12px;
  line-height: 1.6;
}
.results p {
  padding: 56px;
  text-align: center;
}
button:hover {
  color: var(--mint);
}
.origin {
  color: var(--mint);
}
.pages {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16px;
}
.star,
[role='alert'] {
  color: light-dark(#835915, #f2bc73);
}
.filterbar button,
.foot button {
  padding: 6px 9px;
  border-radius: 5px;
}
form {
  padding: 20px 4px;
  overflow-wrap: anywhere;
}
form label {
  display: flex;
  gap: 15px;
  align-items: center;
  margin: 12px 0;
}
form input {
  flex: 1;
}
</style>
