<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { Copy, FilePenLine, RefreshCw, X } from 'lucide-vue-next'
import { uiText } from '../i18n'
import { copyText } from '../stability/clipboard'
import {
  editError,
  editStatus,
  type ExternalEdit,
  type EditConnection,
  type EditComparison,
} from './externalEdits'
import type { ExternalEditor } from './external-editor'
import type { Id } from '../ipc'
import { changeHunks } from './editor'

const props = defineProps<{
  rows: ExternalEdit[]
  editor: ExternalEditor
  finish: (token: string) => Promise<boolean>
  retry: (token: string) => Promise<unknown>
  reopen: (token: string, editor: ExternalEditor) => Promise<unknown>
  connections: EditConnection[]
  rebind: (token: string, id: Id) => Promise<unknown>
  compare: (token: string) => Promise<EditComparison>
  accept: (token: string, comparison: EditComparison) => Promise<unknown>
}>()
const emit = defineEmits<{ close: []; notify: [message: string]; locate: [row: ExternalEdit] }>()
const box = ref<HTMLDialogElement>()
const busy = ref(''),
  error = ref('')
const targets = reactive<Record<string, string>>({})
const comparison = ref<{ row: ExternalEdit; data: EditComparison }>()
const hunk = ref(0)
const page = ref(0)
const changes = computed(() =>
  comparison.value ? changeHunks(comparison.value.data.remote, comparison.value.data.local) : [],
)
const diff = computed(() => changes.value[hunk.value])
const pages = computed(() =>
  diff.value
    ? Math.max(1, Math.ceil(Math.max(diff.value.removed.length, diff.value.added.length) / 120))
    : 1,
)
function compareLines(lines: string[]) {
  return lines
    .slice(page.value * 120, (page.value + 1) * 120)
    .map((line) => (line.length > 4096 ? line.slice(0, 4096) + ' …' : line))
    .join('\n')
}
function changeHunk(delta: number) {
  hunk.value = Math.max(0, Math.min(changes.value.length - 1, hunk.value + delta))
  page.value = 0
}
const matching = (row: ExternalEdit) =>
  props.connections.filter((connection) => connection.label === row.label)
const selected = (row: ExternalEdit) =>
  matching(row).find((connection) => connection.id.connectionId === targets[row.token]) ??
  (matching(row).length === 1 ? matching(row)[0] : undefined)
const attention = (row: ExternalEdit) =>
  ['conflict', 'error', 'localError', 'offline'].includes(row.status)
const failed = computed(() => props.rows.filter(attention).length)
const query = ref('')
const filter = ref<'all' | 'attention' | 'dirty' | 'synced'>('all')
const filteredRows = computed(() => {
  const needle = query.value.trim().toLowerCase()
  const rank = (row: ExternalEdit) => (attention(row) ? 0 : row.dirty ? 1 : 2)
  return props.rows
    .filter(
      (row) =>
        filter.value === 'all' ||
        (filter.value === 'attention' && attention(row)) ||
        (filter.value === 'dirty' && row.dirty) ||
        (filter.value === 'synced' && row.status === 'synced'),
    )
    .filter(
      (row) =>
        !needle ||
        [row.label, row.path, ...matching(row).map((connection) => connection.name)].some((value) =>
          value.toLowerCase().includes(needle),
        ),
    )
    .sort((a, b) => rank(a) - rank(b))
})
const name = (row: ExternalEdit) => row.path.slice(row.path.lastIndexOf('/') + 1)
function stamp(value: number) {
  return new Date(value).toLocaleTimeString()
}
async function act(
  row: ExternalEdit,
  action: 'finish' | 'retry' | 'reopen' | 'copy' | 'rebind' | 'compare' | 'accept',
) {
  if (busy.value) return
  busy.value = row.token
  error.value = ''
  try {
    if (action === 'finish') {
      const retained = await props.finish(row.token)
      emit('notify', retained ? '已结束编辑，未回传改动已保留为本机草稿。' : '已结束外部编辑。')
    } else if (action === 'retry') await props.retry(row.token)
    else if (action === 'rebind') {
      const connection = selected(row)
      if (!connection) return
      await props.rebind(row.token, connection.id)
      emit('notify', '已重新绑定外部编辑连接')
    } else if (action === 'compare') {
      const data = await props.compare(row.token)
      comparison.value = { row, data }
      hunk.value = 0
      page.value = 0
    } else if (action === 'accept' && comparison.value?.row.token === row.token) {
      await props.accept(row.token, comparison.value.data)
      comparison.value = undefined
      emit('notify', '已核对版本并同步本地修改')
    } else if (action === 'reopen') await props.reopen(row.token, props.editor)
    else {
      await copyText(row.localPath)
      emit('notify', '路径已复制')
    }
  } catch (reason) {
    error.value = editError(reason)
  } finally {
    busy.value = ''
  }
}
onMounted(() => box.value?.showModal())
</script>
<template>
  <dialog
    ref="box"
    class="panel file-modal external-edit-center"
    :aria-label="uiText('外部编辑')"
    @cancel.prevent="emit('close')"
  >
    <header class="flex items-center gap-2">
      <FilePenLine :size="19" class="center-icon" />
      <h2 class="grow">{{ uiText('外部编辑') }}</h2>
      <button class="icon" :aria-label="uiText('关闭外部编辑')" @click="emit('close')">
        <X />
      </button>
    </header>
    <div class="edit-summary">
      <span>
        {{ uiText('正在监听') }}
        <b>{{ rows.length }}</b>
      </span>
      <span v-if="failed" class="warning">
        {{ uiText('待处理') }}
        <b>{{ failed }}</b>
      </span>
    </div>
    <p class="muted">
      {{
        uiText(
          '在本地编辑器保存文件，TideTerm 会自动核对远程版本并回传。完成后可结束编辑；未同步的改动将保留为本机草稿。',
        )
      }}
    </p>
    <p v-if="error" role="alert" class="warning">{{ error }}</p>
    <p v-if="!rows.length" class="empty">
      {{ uiText('暂无外部编辑文件。双击远程文本文件开始编辑。') }}
    </p>
    <section v-else-if="comparison" class="edit-compare">
      <div class="flex items-center gap-2">
        <strong class="grow truncate">{{ comparison.row.path }}</strong>
        <button class="ghost" :disabled="!!busy" @click="comparison = undefined">
          {{ uiText('返回') }}
        </button>
      </div>
      <p v-if="diff" class="muted">
        {{ uiText('远程起始行') }} {{ diff.beforeLine }} · {{ uiText('本地起始行') }}
        {{ diff.afterLine }} · {{ uiText('原文行数') }} {{ diff.removed.length }} ·
        {{ uiText('新内容行数') }}
        {{ diff.added.length }}
      </p>
      <p v-else class="muted">{{ uiText('两个版本内容一致。') }}</p>
      <div v-if="diff" class="edit-actions diff-hunks">
        <button class="ghost" :disabled="hunk === 0" @click="changeHunk(-1)">
          {{ uiText('上一处差异') }}
        </button>
        <span>{{ uiText('差异') }} {{ hunk + 1 }} / {{ changes.length }}</span>
        <button class="ghost" :disabled="hunk + 1 >= changes.length" @click="changeHunk(1)">
          {{ uiText('下一处差异') }}
        </button>
      </div>
      <div class="compare-columns">
        <div>
          <header>
            {{ uiText('远程版本') }}
            <button
              @click="
                copyText(comparison.data.remote).catch(() => (error = uiText('无法复制路径')))
              "
            >
              {{ uiText('复制全文') }}
            </button>
          </header>
          <pre v-if="diff" class="text-rose-300">{{ compareLines(diff.removed) }}</pre>
        </div>
        <div>
          <header>
            {{ uiText('本地版本') }}
            <button
              @click="copyText(comparison.data.local).catch(() => (error = uiText('无法复制路径')))"
            >
              {{ uiText('复制全文') }}
            </button>
          </header>
          <pre v-if="diff" class="text-emerald-300">{{ compareLines(diff.added) }}</pre>
        </div>
      </div>
      <p v-if="diff" class="muted">
        {{ uiText('每页最多 120 行，超长行预览截断，可复制完整内容。') }}
      </p>
      <div class="edit-actions">
        <template v-if="diff">
          <button class="ghost" :disabled="page === 0" @click="page--">
            {{ uiText('上一页') }}
          </button>
          <span>{{ page + 1 }} / {{ pages }}</span>
          <button class="ghost" :disabled="page + 1 >= pages" @click="page++">
            {{ uiText('下一页') }}
          </button>
        </template>
        <button class="primary" :disabled="!!busy" @click="act(comparison.row, 'accept')">
          {{ uiText(!diff ? '确认远端版本' : '确认使用本地版本') }}
        </button>
      </div>
    </section>
    <template v-else>
      <div class="edit-filters">
        <input
          v-model="query"
          :aria-label="uiText('搜索外部编辑文件')"
          :placeholder="uiText('文件名、路径或会话')"
        />
        <select v-model="filter" :aria-label="uiText('筛选编辑状态')">
          <option value="all">{{ uiText('全部状态') }}</option>
          <option value="attention">{{ uiText('待处理') }}</option>
          <option value="dirty">{{ uiText('未回传改动') }}</option>
          <option value="synced">{{ uiText('已同步') }}</option>
        </select>
        <small>{{ filteredRows.length }} / {{ rows.length }}</small>
      </div>
      <p v-if="!filteredRows.length" class="empty">{{ uiText('没有符合筛选条件的编辑文件。') }}</p>
      <div v-else class="edit-list">
        <article
          v-for="row in filteredRows"
          :key="row.token"
          :data-edit-token="row.token"
          class="external-edit-row"
        >
          <div class="flex items-center gap-2">
            <strong class="grow truncate" :title="row.path">{{ name(row) }}</strong>
            <span :data-edit-status="row.status" class="edit-status" :class="row.status">
              {{ editStatus(row) }}
            </span>
          </div>
          <div class="muted edit-path" :title="row.label + ' ' + row.path">
            {{ row.label }} · {{ row.path }}
          </div>
          <div class="local-copy">
            <code :title="row.localPath">{{ row.localPath }}</code>
            <button
              class="icon tiny"
              :aria-label="uiText('复制本地副本路径') + ' ' + name(row)"
              @click="act(row, 'copy')"
            >
              <Copy />
            </button>
          </div>
          <small v-if="row.savedAt" class="muted">
            {{ uiText('最后同步') }} {{ stamp(row.savedAt) }}
          </small>
          <small v-if="row.reason" class="warning">{{ editError(row.reason) }}</small>
          <div class="edit-actions">
            <button class="ghost" :disabled="!!busy" @click="emit('locate', row)">
              {{ uiText('定位编辑会话') }}
            </button>
            <template v-if="row.status === 'offline' && matching(row).length">
              <select
                v-if="matching(row).length > 1"
                :aria-label="uiText('选择恢复连接')"
                v-model="targets[row.token]"
              >
                <option value="">{{ uiText('选择恢复连接') }}</option>
                <option
                  v-for="connection in matching(row)"
                  :key="connection.id.connectionId"
                  :value="connection.id.connectionId"
                >
                  {{ connection.name }}
                </option>
              </select>
              <button
                class="ghost"
                :disabled="!!busy || !selected(row)"
                @click="act(row, 'rebind')"
              >
                {{ uiText('恢复编辑连接') }}
              </button>
            </template>
            <button
              v-if="['conflict', 'error'].includes(row.status)"
              class="ghost"
              :disabled="!!busy"
              @click="act(row, 'compare')"
            >
              {{ uiText('对比远程版本') }}
            </button>
            <button class="ghost" :disabled="!!busy" @click="act(row, 'reopen')">
              {{ uiText('重新打开编辑器') }}
            </button>
            <button
              v-if="['conflict', 'error', 'localError'].includes(row.status)"
              class="ghost"
              :disabled="!!busy"
              @click="act(row, 'retry')"
            >
              <RefreshCw :size="13" />
              {{ uiText('重新核对并同步') }}
            </button>
            <button
              class="ghost"
              :disabled="!!busy || row.status === 'syncing'"
              @click="act(row, 'finish')"
            >
              {{ row.dirty ? uiText('结束并保留草稿') : uiText('结束编辑') }}
            </button>
          </div>
        </article>
      </div>
    </template>
  </dialog>
</template>
<style scoped>
.external-edit-center {
  width: min(760px, 94vw);
  max-height: 86vh;
  gap: 10px;
  overflow: hidden;
}
.center-icon {
  color: var(--mint);
}
.edit-summary {
  display: flex;
  align-items: center;
  gap: 18px;
  color: var(--soft);
  font-size: 12px;
}
.edit-summary b {
  color: var(--mint);
  margin-left: 4px;
}
.edit-list {
  overflow: auto;
  min-height: 0;
  display: grid;
  gap: 8px;
}
.edit-filters {
  display: flex;
  align-items: center;
  gap: 8px;
}
.edit-filters input {
  min-width: 0;
  flex: 1;
}
.edit-filters select {
  width: auto;
}
.edit-filters small {
  color: var(--soft);
  white-space: nowrap;
}
.diff-hunks {
  justify-content: center;
  align-items: center;
}
.external-edit-row {
  display: grid;
  gap: 7px;
  padding: 12px;
  border: 1px solid var(--line);
  background: var(--sub);
  border-radius: 7px;
  min-width: 0;
}
.edit-status {
  font-size: 12px;
  color: var(--mint);
  white-space: nowrap;
}
.edit-status.conflict,
.edit-status.error,
.edit-status.localError,
.edit-status.offline,
.warning {
  color: light-dark(#a05b24, #f3c384);
}
.edit-status.pending,
.edit-status.syncing {
  color: light-dark(#225b83, #91bdf5);
}
.edit-path {
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.local-copy {
  display: flex;
  gap: 6px;
  align-items: center;
  color: var(--soft);
  min-width: 0;
}
.local-copy code {
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.edit-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 7px;
}
.edit-compare {
  display: grid;
  gap: 10px;
  min-height: 0;
}
.compare-columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
  min-height: 0;
}
.compare-columns > div {
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 6px;
  overflow: hidden;
}
.compare-columns header {
  display: flex;
  justify-content: space-between;
  background: var(--sub);
  padding: 7px 10px;
  font-size: 12px;
}
.compare-columns header button {
  color: var(--mint);
}
.compare-columns pre {
  overflow: auto;
  padding: 10px;
  min-height: 90px;
  max-height: 35vh;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
}
.empty {
  text-align: center;
  padding: 28px;
  color: var(--soft);
}
</style>
