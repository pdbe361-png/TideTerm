<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ListOrdered,
  ChevronDown,
  ChevronUp,
} from 'lucide-vue-next'
import { fmt } from './browser'
import {
  currentSpeed,
  remainingSeconds,
  formatEta,
  isActiveTransfer,
  type Transfers,
} from './queue'
const emit = defineEmits<{ copy: [path: string]; reveal: [path: string] }>()
const props = defineProps<{ q: Transfers; active: boolean }>()
const expanded = ref(true)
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
const ended = computed(() =>
  props.q.rows.some((t) => ['done', 'failed', 'cancelled'].includes(t.status)),
)
const list = ref<HTMLDivElement>()
const pageSize = 80
const page = ref(0)
const pages = computed(() => Math.max(1, Math.ceil(props.q.rows.length / pageSize)))
const visibleRows = computed(() => {
  if (!props.active || !expanded.value) return []
  const first = props.q.rows.slice(page.value * pageSize, (page.value + 1) * pageSize)
  const keys = new Set(first.map((row) => row.key))
  return [...first, ...props.q.active.filter((row) => !keys.has(row.key))]
})
watch(pages, (count) => {
  if (page.value >= count) page.value = count - 1
})
function changePage(delta: number) {
  page.value = Math.max(0, Math.min(pages.value - 1, page.value + delta))
  if (list.value) list.value.scrollTop = 0
}
const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | undefined
watch(
  () => props.active && props.q.active.length > 0,
  (active) => {
    clearInterval(ticker)
    if (active) {
      now.value = Date.now()
      ticker = setInterval(() => {
        now.value = Date.now()
      }, 1000)
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => clearInterval(ticker))
const rateText = (rate: number) => fmt(Math.floor(rate)) + '/s'
watch(
  () => props.q.current?.key,
  () => list.value?.querySelector('.now')?.scrollIntoView({ block: 'nearest' }),
  { flush: 'post' },
)
</script>
<template>
  <section v-if="q.rows.length" class="queue" :aria-label="uiText('文件传输队列')">
    <div class="queue-head">
      <button :aria-expanded="expanded" @click="expanded = !expanded">
        <ListOrdered :size="15" />
        {{ uiText('队列') }} {{ q.completed }} / {{ q.rows.length }}
        <component :is="expanded ? ChevronDown : ChevronUp" :size="12" />
      </button>
      <small v-if="q.active.length">
        {{ q.active.filter((t) => t.status === 'running').length }} {{ uiText('传输中') }} ·
        {{ q.active.filter((t) => t.status === 'queued').length }} {{ uiText('等待名额') }}
      </small>
      <span class="grow"></span>
      <button
        v-if="q.pending || q.current || q.state.paused"
        @click="q.toggle"
        :title="q.state.paused ? uiText('继续未开始的任务') : uiText('当前任务完成后暂停')"
      >
        {{ q.state.paused ? uiText('继续队列') : uiText('暂停队列') }}
      </button>
      <button
        v-if="ended"
        :title="uiText('移除已结束任务及其续传记录，保留临时文件')"
        @click="q.clear"
      >
        {{ uiText('清记录') }}
      </button>
    </div>
    <div v-if="active && q.current && q.active.length === 1" class="current">
      <div class="flex justify-between items-center">
        <span>
          {{ fmt(q.current.done) }} / {{ fmt(q.current.total) }}
          <template v-if="q.current.status === 'running'">
            · {{ rateText(currentSpeed(q.current, now)) }}
          </template>
        </span>
        <span class="grow"></span>
        <button v-if="!q.current.job.dir" class="mr-3" @click="q.cancel(q.current, true)">
          {{ uiText('暂停传输') }}
        </button>
        <button @click="q.cancel(q.current)">{{ uiText('取消传输') }}</button>
      </div>
      <progress
        v-if="q.current.status === 'running'"
        :value="q.current.done"
        :max="q.current.total || 1"
      />
    </div>
    <div v-if="expanded && active" ref="list" class="task-list">
      <div
        v-for="t in visibleRows"
        :key="t.key"
        class="task"
        :class="{ now: isActiveTransfer(t) }"
        :data-status="t.status"
      >
        <component :is="t.job.upload ? ArrowUpFromLine : ArrowDownToLine" :size="13" />
        <span
          class="grow truncate"
          :title="
            t.job.relay
              ? t.job.remote + ' → ' + t.job.relay.label + ' ' + t.job.relay.dest
              : t.job.local + ' ↔ ' + t.job.remote
          "
        >
          {{ t.job.remote.split('/').pop() }}{{ t.job.relay ? ' → ' + t.job.relay.label : '' }}
        </span>
        <small :title="uiMessage(t.error)">
          {{ uiMessage(labels[t.status]) }}
          <span v-if="t.priority">· {{ uiText('优先') }}</span>
        </small>
        <template v-if="t.status === 'done' && t.job.upload">
          <button @click="emit('copy', t.job.remote)" :aria-label="uiText('复制上传路径')">
            {{ uiText('复制路径') }}
          </button>
          <button @click="emit('reveal', t.job.remote)" :aria-label="uiText('打开上传目录')">
            {{ uiText('所在目录') }}
          </button>
        </template>
        <button
          v-if="t.status === 'waiting'"
          @click="q.prioritize(t)"
          :title="uiText('优先调度尚未提交的任务')"
        >
          {{ uiText(t.priority ? '取消优先' : '优先传输') }}
        </button>
        <button
          v-if="
            ['waiting', 'queued'].includes(t.status) &&
            (q.active.length !== 1 || t.status === 'waiting')
          "
          @click="q.cancel(t)"
        >
          {{ uiText('取消排队') }}
        </button>
        <button
          v-if="t.status === 'running' && q.active.length > 1 && !t.job.dir"
          @click="q.cancel(t, true)"
        >
          {{ uiText('暂停') }}
        </button>
        <button v-if="t.status === 'running' && q.active.length > 1" @click="q.cancel(t)">
          {{ uiText('取消任务') }}
        </button>
        <button
          v-if="
            (t.checkpoint || t.recovery) && ['paused', 'failed', 'cancelled'].includes(t.status)
          "
          @click="q.retry(t, true)"
          :title="uiText('核对已传内容后继续')"
        >
          {{ uiText('续传') }}
        </button>
        <button v-if="t.status === 'paused' && !t.checkpoint && !t.recovery" @click="q.retry(t)">
          {{ uiText('继续') }}
        </button>
        <button v-if="t.status === 'paused'" @click="q.cancel(t)">{{ uiText('取消') }}</button>
        <button
          v-if="t.status === 'failed' || t.status === 'cancelled'"
          @click="q.retry(t)"
          :title="uiText('从头传输，保留原有临时文件')"
        >
          {{ uiText('重试') }}
        </button>
        <div class="detail-msg" v-if="t.error">
          {{ uiMessage(t.error) }}
          <span v-if="t.part" :title="t.part">· {{ t.part }}</span>
        </div>
        <div v-if="t.status === 'running' && q.active.length > 1" class="task-progress">
          <small>
            {{ fmt(t.done) }} / {{ fmt(t.total) }} · {{ rateText(currentSpeed(t, now)) }}
            <template v-if="remainingSeconds(t, now) !== undefined">
              · {{ uiText('剩余') }} {{ formatEta(remainingSeconds(t, now)!) }}
            </template>
          </small>
          <progress :value="t.done" :max="t.total || 1" />
        </div>
      </div>
    </div>
    <div v-if="expanded && active && pages > 1" class="queue-pages">
      <button :disabled="page === 0" @click="changePage(-1)">{{ uiText('上一页') }}</button>
      <small>{{ page + 1 }} / {{ pages }} · {{ q.rows.length }} {{ uiText('项') }}</small>
      <button :disabled="page + 1 >= pages" @click="changePage(1)">{{ uiText('下一页') }}</button>
    </div>
  </section>
</template>
<style scoped>
.queue {
  border-top: 1px solid var(--line);
  padding-top: 6px;
  font-size: 12px;
  color: light-dark(#33485d, #bbcbdf);
  flex: none;
}
.queue-head,
.task {
  display: flex;
  align-items: center;
  gap: 9px;
}
.queue-head {
  height: 26px;
  color: light-dark(#225b83, #c1dced);
}
button {
  color: var(--mint);
  gap: 4px;
}
.queue-head button:first-child {
  color: inherit;
}
button:hover {
  text-decoration: underline;
}
.task-list {
  overflow: auto;
  max-height: min(17vh, 156px);
  margin-top: 4px;
}
.task {
  padding: 5px;
  gap: 6px;
  flex-wrap: wrap;
}
.task > span {
  flex-basis: 0;
}
.task.now {
  background: light-dark(#e9f0f6, #203337);
  border-radius: 5px;
}
.task small {
  font-size: 11px;
  color: var(--soft);
}
.task[data-status='done'] small {
  color: var(--mint);
}
.task[data-status='failed'] small,
.detail-msg {
  color: light-dark(#835915, #f1b385);
}
.task-progress {
  width: 100%;
  padding-left: 18px;
}
.queue-pages {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 12px;
  padding: 3px;
}
.queue-pages button:disabled {
  color: var(--soft);
}
.detail-msg {
  font-size: 11px;
  width: 100%;
  padding-left: 18px;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
progress {
  width: 100%;
  height: 6px;
  accent-color: var(--mint);
}
.current {
  padding: 3px 4px 1px;
}
</style>
