<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { computed, ref, watch } from 'vue'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ListOrdered,
  ChevronDown,
  ChevronUp,
} from 'lucide-vue-next'
import { fmt } from './browser'
import type { Transfers } from './queue'
const emit = defineEmits<{ copy: [path: string]; reveal: [path: string] }>()
const props = defineProps<{ q: Transfers }>()
const expanded = ref(true)
const labels = {
  waiting: '等待中',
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
    <div v-if="q.current" class="current">
      <div class="flex justify-between items-center">
        <span>{{ fmt(q.current.done) }} / {{ fmt(q.current.total) }}</span>
        <span class="grow"></span>
        <button v-if="!q.current.job.dir" class="mr-3" @click="q.cancel(q.current, true)">
          {{ uiText('暂停传输') }}
        </button>
        <button @click="q.cancel(q.current)">{{ uiText('取消传输') }}</button>
      </div>
      <progress :value="q.current.done" :max="q.current.total || 1" />
    </div>
    <div v-if="expanded" ref="list" class="task-list">
      <div
        v-for="t in q.rows"
        :key="t.key"
        class="task"
        :class="{ now: t === q.current }"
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
        <small :title="uiMessage(t.error)">{{ uiMessage(labels[t.status]) }}</small>
        <template v-if="t.status === 'done' && t.job.upload">
          <button @click="emit('copy', t.job.remote)" :aria-label="uiText('复制上传路径')">
            {{ uiText('复制路径') }}
          </button>
          <button @click="emit('reveal', t.job.remote)" :aria-label="uiText('打开上传目录')">
            {{ uiText('所在目录') }}
          </button>
        </template>
        <button v-if="t.status === 'waiting'" @click="q.cancel(t)">{{ uiText('取消排队') }}</button>
        <button
          v-if="t.checkpoint && ['paused', 'failed', 'cancelled'].includes(t.status)"
          @click="q.retry(t, true)"
          :title="uiText('核对已传内容后继续')"
        >
          {{ uiText('续传') }}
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
      </div>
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
