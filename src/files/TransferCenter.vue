<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { displayTabName } from '../sessions/navigation'
import { computed, onMounted, onBeforeUnmount, reactive, ref, toRaw, watch } from 'vue'
import { X } from 'lucide-vue-next'
import type { Tab } from '../sessions/store'
import { tabAddress } from '../sessions/navigation'
import {
  transferPreferences,
  loadTransferPreferences,
  saveTransferPreferences,
  currentSpeed,
  remainingSeconds,
  formatEta,
  isActiveTransfer,
  type Transfers,
  type Transfer,
} from './queue'
import { fmt } from './browser'
const props = defineProps<{ tabs: Tab[]; queueFor: (t: Tab) => Transfers | undefined }>()
const emit = defineEmits<{ close: []; locate: [tab: Tab] }>()
const box = ref<HTMLDialogElement>()
const draft = ref({ ...transferPreferences.value })
const saving = ref(false)
const settingsReady = ref(false)
const settingsMessage = ref('')
const now = ref(Date.now())
const visible = reactive<Record<string, number>>({})
const fields = [
  { key: 'perSession', label: '每会话并发', min: 1, max: 8, rate: false },
  { key: 'window', label: '窗口总并发', min: 1, max: 16, rate: false },
  { key: 'taskRate', label: '单任务限速', min: 0, max: 1048576, rate: true },
  { key: 'totalRate', label: '总量限速', min: 0, max: 1048576, rate: true },
  { key: 'uploadRate', label: '上传限速', min: 0, max: 1048576, rate: true },
  { key: 'downloadRate', label: '下载限速', min: 0, max: 1048576, rate: true },
] as const
const labels = {
  waiting: '等待中',
  queued: '等待名额',
  paused: '已暂停',
  running: '传输中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
  conflict: '待确认',
}
const filter = ref('all')
const query = ref('')
const needle = computed(() => query.value.trim().toLowerCase())
watch([filter, query], () => {
  for (const id of Object.keys(visible)) delete visible[id]
})
const rateText = (rate: number) => fmt(Math.floor(rate)) + '/s'
function batches(rows: Transfer[], sessionMatches: boolean) {
  // Summaries sample once a second. Individual visible rows still update as
  // progress arrives without rescanning every finished item per packet.
  void now.value
  const groups = new Map<string, Transfer[]>()
  for (const t of rows) {
    const raw = toRaw(t)
    const id = raw.job.batch?.group ?? raw.key
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(t)
  }
  return [...groups]
    .map(([id, items]) => {
      const data = items.map((row) => toRaw(row))
      const term = needle.value
      const matches = items.filter((r) => {
        const raw = toRaw(r)
        const statusMatches =
          filter.value === 'all' ||
          filter.value === raw.status ||
          (filter.value === 'relay' && raw.job.relay)
        if (!statusMatches) return false
        if (!term || sessionMatches) return true
        const job = raw.job
        return [job.local, job.remote, job.relay?.dest, job.relay?.label].some((value) =>
          value?.toLowerCase().includes(term),
        )
      })
      const page = matches.slice(0, visible[id] || 100)
      const keys = new Set(page.map((row) => row.key))
      return {
        id,
        items,
        matches,
        page: [
          ...page,
          ...matches.filter((row) => !keys.has(row.key) && isActiveTransfer(toRaw(row))),
        ],
        failed: data.filter((t) => t.status === 'failed').length,
        done: data.filter((t) => t.status === 'done').length,
        active: data.some(isActiveTransfer),
        waiting: data.some((t) => t.status === 'waiting'),
        prioritized: items
          .filter((row) => toRaw(row).status === 'waiting')
          .every((row) => !!row.priority),
        paused: data.some((t) => t.status === 'paused'),
        cancelable: data.some((t) =>
          ['waiting', 'queued', 'running', 'paused', 'conflict'].includes(t.status),
        ),
        bytes: data.reduce((sum, t) => sum + t.done, 0),
        size: data.reduce((sum, t) => sum + t.total, 0),
      }
    })
    .filter((batch) => batch.matches.length)
}
const all = computed(() => props.tabs.flatMap((t) => t.fileQueue?.rows ?? []))
const totals = computed(() => {
  void now.value
  const rows = all.value.map((row) => toRaw(row))
  return {
    batches: new Set(rows.map((t) => t.job.batch?.group ?? t.key)).size,
    relay: new Set(rows.filter((t) => t.job.relay).map((t) => t.job.batch?.group ?? t.key)).size,
    waiting: rows.filter((t) => t.status === 'waiting').length,
    queued: rows.filter((t) => t.status === 'queued').length,
    active: rows.filter((t) => t.status === 'running').length,
    issues: rows.filter((t) => ['failed', 'conflict'].includes(t.status)).length,
  }
})
const speeds = computed(() => {
  let upload = 0,
    download = 0
  for (const tab of props.tabs)
    for (const row of props.queueFor(tab)?.active ?? []) {
      const rate = currentSpeed(row, now.value)
      if (row.job.upload || row.job.relay) upload += rate
      if (!row.job.upload || row.job.relay) download += rate
    }
  return { upload, download, total: upload + download }
})
const groups = computed(() =>
  props.tabs
    .filter((t) => t.fileQueue?.rows.length)
    .map((t) => ({
      tab: t,
      q: props.queueFor(t),
      items: t.fileQueue!.rows,
    }))
    .map((g) => ({
      ...g,
      batches: batches(
        g.items,
        [displayTabName(g.tab), tabAddress(g.tab)].some((value) =>
          value.toLowerCase().includes(needle.value),
        ),
      ),
    }))
    .filter((g) => g.batches.length),
)
let ticker: ReturnType<typeof setInterval> | undefined
onMounted(async () => {
  box.value?.showModal()
  ticker = setInterval(() => {
    now.value = Date.now()
  }, 1000)
  await loadTransferPreferences()
  draft.value = { ...transferPreferences.value }
  settingsReady.value = true
})
onBeforeUnmount(() => clearInterval(ticker))
async function apply() {
  if (
    saving.value ||
    fields.some(
      ({ key, min, max }) =>
        !Number.isInteger(draft.value[key]) || draft.value[key] < min || draft.value[key] > max,
    )
  )
    return
  saving.value = true
  settingsMessage.value = ''
  try {
    await saveTransferPreferences({ ...draft.value })
    settingsMessage.value = '传输设置已保存'
  } catch {
    settingsMessage.value = '无法保存传输设置'
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <dialog
    ref="box"
    class="panel file-modal center"
    :aria-label="uiText('传输中心')"
    @cancel.prevent="emit('close')"
  >
    <header>
      <h2>{{ uiText('传输中心 · 当前窗口') }}</h2>
      <button class="icon" :aria-label="uiText('关闭传输中心')" @click="emit('close')">
        <X />
      </button>
    </header>
    <form @submit.prevent="apply">
      <label v-for="field in fields" :key="field.key">
        {{ uiText(field.label) }}
        <input
          :aria-label="uiText(field.label)"
          type="number"
          required
          :disabled="!settingsReady || saving"
          :min="field.min"
          :max="field.max"
          step="1"
          v-model.number="draft[field.key]"
        />
        <span v-if="field.rate">KiB/s</span>
      </label>
      <label class="transfer-option">
        <input type="checkbox" v-model="draft.adaptive" />
        {{ uiText('根据传输反馈自动调整并发') }}
      </label>
      <label class="transfer-option">
        <input type="checkbox" v-model="draft.autoResume" />
        {{ uiText('重连后自动恢复中断队列') }}
      </label>
      <button class="primary" :disabled="!settingsReady || saving" :title="uiText('保存传输设置')">
        {{ uiText('应用限速') }}
      </button>
      <span role="status" v-if="settingsMessage">{{ uiText(settingsMessage) }}</span>
      <span class="target">
        {{
          transferPreferences.taskRate ? transferPreferences.taskRate + ' KiB/s' : uiText('不限速')
        }}
      </span>
    </form>
    <p class="muted">
      {{
        uiText('0 表示不限速。配置会记住，调整并发不会终止正在运行的任务；单任务限速对新任务生效。')
      }}
    </p>
    <div class="overview">
      <b>{{ totals.batches }} {{ uiText('批 · 跨机') }} {{ totals.relay }} {{ uiText('批') }}</b>
      <span>
        {{ uiText('传输中') }} {{ totals.active }} / {{ transferPreferences.window }} ·
        {{ uiText('等待名额') }} {{ totals.queued }} {{ uiText('· 等待') }} {{ totals.waiting }}
        {{ uiText('· 异常') }} {{ totals.issues }}
      </span>
      <select :aria-label="uiText('筛选传输')" v-model="filter" class="p-1 rounded bg-slate-900">
        <option value="all">{{ uiText('全部状态') }}</option>
        <option value="relay">{{ uiText('仅跨服务器') }}</option>
        <option v-for="(name, key) of labels" :key="key" :value="key">{{ uiMessage(name) }}</option>
      </select>
      <input
        class="task-search"
        v-model="query"
        :aria-label="uiText('搜索传输任务')"
        :placeholder="uiText('文件名、路径或会话')"
      />
    </div>
    <div class="speed-overview" aria-live="off">
      <span>
        {{ uiText('总速度') }}
        <b>{{ rateText(speeds.total) }}</b>
      </span>
      <span>
        {{ uiText('上传') }}
        <b>{{ rateText(speeds.upload) }}</b>
      </span>
      <span>
        {{ uiText('下载') }}
        <b>{{ rateText(speeds.download) }}</b>
      </span>
    </div>
    <p v-if="all.length && !groups.length" class="empty">
      {{ uiText('没有符合筛选条件的任务。') }}
    </p>
    <p v-if="!all.length" class="empty">
      {{ uiText('暂无传输任务，请从已连接的 SSH 会话打开远程文件。') }}
    </p>
    <section v-for="{ tab, items, q, batches: list } in groups" :key="tab.tabId">
      <header>
        <b>{{ displayTabName(tab) }} · {{ uiMessage(tabAddress(tab)) }}</b>
        <button v-if="q && (q.pending || q.current || q.state.paused)" @click="q.toggle()">
          {{ q.state.paused ? uiText('恢复排队') : uiText('暂停排队') }}
        </button>
        <button
          v-if="
            q &&
            filter === 'all' &&
            !needle &&
            items.some((t) => ['done', 'failed', 'cancelled'].includes(t.status))
          "
          :title="uiText('清除此会话已结束的任务及其续传记录，保留临时文件')"
          @click="q.clear()"
        >
          {{ uiText('清理已结束') }}
        </button>
        <button @click="emit('locate', tab)">{{ uiText('定位会话') }}</button>
      </header>
      <p v-if="!q" class="muted">
        {{
          tab.phase === 'online'
            ? uiText('定位会话后可继续操作')
            : uiText('连接已关闭，重新连接后可核对记录')
        }}
      </p>
      <div v-for="batch in list" class="batch" :key="batch.id">
        <div class="batch-title">
          <b>
            {{
              batch.items[0].job.relay
                ? uiText('跨机')
                : batch.items[0].job.upload
                  ? uiText('上传')
                  : uiText('下载')
            }}
            ·
            {{ batch.id.slice(0, 6) }}
          </b>
          <span>
            {{ uiText('完成') }} {{ batch.done }} / {{ batch.items.length }} ·
            {{ fmt(batch.bytes) }} / {{ fmt(batch.size) }}
          </span>
          <button v-if="q && (batch.active || batch.waiting)" @click="q.pauseBatch(batch.id)">
            {{ uiText('暂停本批') }}
          </button>
          <button
            v-if="q && batch.waiting"
            :title="uiText('优先调度尚未提交的任务')"
            @click="q.prioritizeBatch(batch.id, !batch.prioritized)"
          >
            {{ uiText(batch.prioritized ? '取消本批优先' : '优先本批') }}
          </button>
          <button v-if="q && batch.paused" @click="q.resumeBatch(batch.id)">
            {{ uiText('继续本批') }}
          </button>
          <button v-if="q && batch.cancelable" @click="q.cancelBatch(batch.id)">
            {{ uiText('取消本批') }}
          </button>
          <button
            v-if="q && batch.failed && batch.items[0].job.batch"
            @click="q.retryBatch(batch.id)"
          >
            {{ uiText('重试本批失败项') }}
          </button>
        </div>
        <article v-for="t in batch.page" :key="t.key" :data-state="t.status">
          <div class="flex-1 min-w-0">
            <p>
              {{ t.job.relay || !t.job.upload ? t.job.remote : t.job.local }} →
              {{
                t.job.relay
                  ? t.job.relay.label + ' ' + t.job.relay.dest
                  : t.job.upload
                    ? t.job.remote
                    : t.job.local
              }}
            </p>
            <small>
              {{ uiMessage(labels[t.status]) }} · {{ fmt(t.done) }} / {{ fmt(t.total) }}
              <span v-if="t.priority">· {{ uiText('优先') }}</span>
              {{ t.limit ? uiText(' · 上限 ') + t.limit + ' KiB/s' : '' }}
              {{ ['failed', 'cancelled', 'paused'].includes(t.status) ? uiMessage(t.error) : '' }}
              <template v-if="t.status === 'running'">
                · {{ rateText(currentSpeed(t, now)) }} · {{ uiText('平均') }}
                {{ rateText(t.average || 0) }}
                <template v-if="remainingSeconds(t, now) !== undefined">
                  · {{ uiText('剩余') }} {{ formatEta(remainingSeconds(t, now)!) }}
                </template>
              </template>
            </small>
            <progress v-if="t.status === 'running'" :value="t.done" :max="t.total || 1" />
          </div>
          <template v-if="q">
            <button v-if="t.status === 'waiting'" @click="q.prioritize(t)">
              {{ uiText(t.priority ? '取消优先' : '优先传输') }}
            </button>
            <button v-if="isActiveTransfer(t) && !t.job.dir" @click="q.cancel(t, true)">
              {{ uiText('暂停') }}
            </button>
            <button
              v-if="
                (t.checkpoint || t.recovery || t.status === 'paused') &&
                ['failed', 'cancelled', 'paused'].includes(t.status)
              "
              @click="q.retry(t, !!(t.checkpoint || t.recovery))"
            >
              {{ uiText('继续') }}
            </button>
            <button
              v-if="['running', 'queued', 'waiting', 'paused'].includes(t.status)"
              @click="q.cancel(t)"
            >
              {{ uiText('取消任务') }}
            </button>
            <button
              v-if="['failed', 'cancelled'].includes(t.status)"
              :title="uiText('从头重试，保留旧临时文件')"
              @click="q.retry(t)"
            >
              {{ uiText('重试') }}
            </button>
            <button v-if="t.status === 'conflict'" @click="emit('locate', tab)">
              {{ uiText('核对冲突') }}
            </button>
          </template>
        </article>
        <button
          v-if="batch.matches.length > (visible[batch.id] || 100)"
          class="more"
          @click="visible[batch.id] = (visible[batch.id] || 100) + 100"
        >
          {{ uiText('显示更多任务') }} ·
          {{ Math.min(visible[batch.id] || 100, batch.matches.length) }}/{{ batch.matches.length }}
        </button>
      </div>
    </section>
  </dialog>
</template>
<style scoped>
.overview,
.batch-title {
  display: flex;
  align-items: center;
  gap: 14px;
  color: light-dark(#33485d, #acbfd0);
  font-size: 12px;
  margin-top: 12px;
}
.batch-title {
  margin: 0;
  padding: 9px 14px;
  background: var(--sub);
  flex-wrap: wrap;
}
.overview {
  flex-wrap: wrap;
}
.overview b {
  color: var(--mint);
  white-space: nowrap;
  min-width: max-content;
}
.center .overview select {
  width: auto;
  min-width: 132px;
  margin-left: auto;
}
.center .task-search {
  width: auto;
  min-width: 160px;
  flex: 1;
}
.center.panel {
  width: min(900px, 92vw);
}
header,
form,
article,
label {
  display: flex;
  gap: 12px;
  align-items: center;
}
h2,
b {
  flex: 1;
  overflow-wrap: anywhere;
}
.center form {
  flex-wrap: wrap;
}
.center form label {
  flex-direction: row;
  align-items: center;
}
.center input[type='number'] {
  width: 82px;
}
.transfer-option {
  flex-basis: 46%;
}
.transfer-option input {
  accent-color: var(--mint);
  width: 14px;
}
.speed-overview {
  display: flex;
  gap: 24px;
  padding: 9px 0 0;
  font-size: 12px;
  color: var(--soft);
}
.speed-overview b {
  color: var(--mint);
  margin-left: 4px;
}
.more {
  padding: 8px 14px;
}
form span.target {
  margin: 0;
}
section {
  margin-top: 16px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
section header {
  background: light-dark(#e9f0f6, #1c2b39);
  border-radius: 8px 8px 0 0;
}
section button {
  color: var(--mint);
  flex-shrink: 0;
}
section header,
section > p,
article {
  padding: 11px 14px;
}
article {
  border-top: 1px solid var(--line);
  overflow-wrap: anywhere;
}
small {
  color: light-dark(#33485d, #9cb3c9);
}
[data-state='failed'] small {
  color: light-dark(#a9323c, #ffb59e);
}
progress {
  display: block;
  width: 100%;
  margin-top: 6px;
  accent-color: var(--mint);
  height: 5px;
}
.empty {
  padding: 50px 8px;
  text-align: center;
  color: light-dark(#33485d, #acc0d5);
}
</style>
