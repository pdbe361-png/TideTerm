<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { displayTabName } from '../sessions/navigation'
import { computed, onMounted, ref } from 'vue'
import { X } from 'lucide-vue-next'
import type { Tab } from '../sessions/store'
import { tabAddress } from '../sessions/navigation'
import { transferLimit, type Transfers, type Transfer } from './queue'
import { fmt } from './browser'
const props = defineProps<{ tabs: Tab[]; queueFor: (t: Tab) => Transfers | undefined }>()
const emit = defineEmits<{ close: []; locate: [tab: Tab] }>()
const box = ref<HTMLDialogElement>(),
  rate = ref(transferLimit.value)
const labels = {
  waiting: '等待中',
  paused: '已暂停',
  running: '传输中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
  conflict: '待确认',
}
const filter = ref('all')
function batches(rows: Transfer[]) {
  const groups = new Map<string, Transfer[]>()
  for (const t of rows) {
    const id = t.job.batch?.group ?? t.key
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(t)
  }
  return [...groups].map(([id, items]) => ({
    id,
    items,
    failed: items.filter((t) => t.status === 'failed').length,
    done: items.filter((t) => t.status === 'done').length,
  }))
}
const all = computed(() => props.tabs.flatMap((t) => t.fileQueue?.rows ?? []))
const totals = computed(() => {
  const rows = all.value
  return {
    batches: new Set(rows.map((t) => t.job.batch?.group ?? t.key)).size,
    relay: new Set(rows.filter((t) => t.job.relay).map((t) => t.job.batch?.group ?? t.key)).size,
    waiting: rows.filter((t) => t.status === 'waiting').length,
    active: rows.filter((t) => t.status === 'running').length,
    issues: rows.filter((t) => ['failed', 'conflict'].includes(t.status)).length,
  }
})
const groups = computed(() =>
  props.tabs
    .filter((t) => t.fileQueue?.rows.length)
    .map((t) => ({
      tab: t,
      q: props.queueFor(t),
      items: t.fileQueue!.rows.filter(
        (r) =>
          filter.value === 'all' ||
          filter.value === r.status ||
          (filter.value === 'relay' && r.job.relay),
      ),
    }))
    .filter((g) => g.items.length)
    .map((g) => ({ ...g, batches: batches(g.items) })),
)
onMounted(() => box.value?.showModal())
function apply() {
  if (Number.isInteger(rate.value) && rate.value >= 0 && rate.value <= 1048576)
    transferLimit.value = rate.value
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
      <label>
        {{ uiText('单任务限速') }}
        <input
          :aria-label="uiText('单任务限速')"
          type="number"
          required
          min="0"
          max="1048576"
          step="1"
          v-model.number="rate"
        />
        KiB/s
      </label>
      <button class="ghost">{{ uiText('应用限速') }}</button>
      <span class="target">{{ transferLimit ? transferLimit + ' KiB/s' : uiText('不限速') }}</span>
    </form>
    <p class="muted">
      {{ uiText('0 表示不限速。对下一次开始或续传的任务生效，关闭窗口后重置。') }}
    </p>
    <div class="overview">
      <b>{{ totals.batches }} {{ uiText('批 · 跨机') }} {{ totals.relay }} {{ uiText('批') }}</b>
      <span>
        {{ uiText('传输中') }} {{ totals.active }} {{ uiText('· 等待') }} {{ totals.waiting }}
        {{ uiText('· 异常') }} {{ totals.issues }}
      </span>
      <select :aria-label="uiText('筛选传输')" v-model="filter" class="p-1 rounded bg-slate-900">
        <option value="all">{{ uiText('全部状态') }}</option>
        <option value="relay">{{ uiText('仅跨服务器') }}</option>
        <option v-for="(name, key) of labels" :key="key" :value="key">{{ uiMessage(name) }}</option>
      </select>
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
            {{ filter === 'all' ? '' : uiText('筛选后 ') }}{{ uiText('完成') }} {{ batch.done }} /
            {{ batch.items.length }}
          </span>
          <button
            v-if="q && batch.failed > 1 && batch.items[0].job.batch"
            @click="q.retryBatch(batch.id)"
          >
            {{ uiText('重试本批失败项') }}
          </button>
        </div>
        <article v-for="t in batch.items" :key="t.key" :data-state="t.status">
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
              {{ t.limit ? uiText(' · 上限 ') + t.limit + ' KiB/s' : '' }}
              {{ ['failed', 'cancelled'].includes(t.status) ? uiMessage(t.error) : '' }}
            </small>
            <progress v-if="t.status === 'running'" :value="t.done" :max="t.total || 1" />
          </div>
          <template v-if="q">
            <button v-if="t.status === 'running' && !t.job.dir" @click="q.cancel(t, true)">
              {{ uiText('暂停') }}
            </button>
            <button
              v-if="t.checkpoint && ['failed', 'cancelled', 'paused'].includes(t.status)"
              @click="q.retry(t, true)"
            >
              {{ uiText('继续') }}
            </button>
            <button v-if="['running', 'waiting', 'paused'].includes(t.status)" @click="q.cancel(t)">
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
.center.panel {
  width: 740px;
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
  width: 105px;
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
