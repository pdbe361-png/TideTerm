<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { batchError, phases, reasons, type Run, type ResultOutput } from './batchModel'
const props = defineProps<{ run: Run; archived?: boolean }>()
const emit = defineEmits<{ changed: []; retry: [unknown: boolean] }>()
const selected = ref(''),
  output = ref<ResultOutput>(),
  error = ref(''),
  busy = ref(false),
  indexed = ref(''),
  confirmCancel = ref(false),
  checkedUnknown = ref(false)
const row = computed(() => props.run.rows.find((r) => r.target.profileId === selected.value))
const count = (phase: string) => props.run.rows.filter((row) => row.phase === phase).length
const finished = computed(() => props.run.rows.length - count('pending') - count('running'))
const failed = computed(() =>
  props.run.rows.some((r) => ['failed', 'notStarted', 'cancelled', 'skipped'].includes(r.phase)),
)
const unknown = computed(() => props.run.rows.some((r) => r.phase === 'unknown'))
async function index() {
  if (!row.value || !output.value) return
  try {
    await invoke('log_import_text', {
      id: null,
      profileId: row.value.target.profileId,
      name: '批量任务 · ' + row.value.target.name,
      text: [output.value.stdout, output.value.stderr].filter(Boolean).join('\n'),
    })
    indexed.value = '已保存到实时日志中心'
  } catch {
    indexed.value = '日志中心操作失败，请重试'
  }
}
async function read() {
  indexed.value = ''
  output.value = undefined
  if (!row.value) return
  const run = props.run.run,
    profileId = row.value.target.profileId
  try {
    const next = await invoke<ResultOutput | null>(
      props.archived ? 'batch_history_output' : 'batch_output',
      { run, profileId },
    )
    if (props.run.run === run && selected.value === profileId) output.value = next ?? undefined
  } catch (e) {
    error.value = batchError(e)
  }
}
watch(
  () => [props.run.run, selected.value, row.value?.phase],
  () => {
    void read()
  },
)
watch(
  () => props.run.run,
  () => {
    selected.value = ''
    checkedUnknown.value = false
    confirmCancel.value = false
  },
)
async function control(action: string) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await invoke('batch_control', { run: props.run.run, action })
    emit('changed')
    confirmCancel.value = false
  } catch (e) {
    error.value = batchError(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <section class="batch-results" :aria-label="uiText('批量执行结果')">
    <div class="op-row wrap">
      <strong class="grow">{{ run.name }}</strong>
      <span>
        {{
          run.endedAt
            ? uiText('任务已结束')
            : run.paused
              ? uiText('排队已暂停')
              : uiText('任务进行中')
        }}
      </span>
      <small>{{ finished }} / {{ run.rows.length }}</small>
    </div>
    <progress :value="finished" :max="run.rows.length"></progress>
    <div class="result-counts">
      <span>
        {{ uiText('执行成功') }}
        <b>{{ count('succeeded') }}</b>
      </span>
      <span>
        {{ uiText('执行失败') }}
        <b>{{ count('failed') }}</b>
      </span>
      <span>
        {{ uiText('正在执行') }}
        <b>{{ count('running') }}</b>
      </span>
      <span>
        {{ uiText('等待执行') }}
        <b>{{ count('pending') }}</b>
      </span>
      <span>
        {{ uiText('远端状态未知') }}
        <b>{{ count('unknown') }}</b>
      </span>
    </div>
    <p v-if="run.stopReason" role="status">
      {{ uiText(reasons[run.stopReason] ?? run.stopReason) }}
    </p>
    <p v-if="error" role="alert">{{ uiText(error) }}</p>
    <p v-if="run.historyError" role="alert">
      {{ uiText('批量历史存储异常，已停止等待项。请核对实际执行结果。') }}
    </p>
    <div class="op-row wrap" v-if="!run.endedAt && !archived">
      <button
        v-if="!run.stopReason"
        :disabled="busy"
        @click="control(run.paused ? 'resume' : 'pause')"
      >
        {{ uiText(run.paused ? '恢复排队' : '暂停排队') }}
      </button>
      <button :disabled="busy || !count('pending')" @click="control('cancelPending')">
        {{ uiText('取消等待任务') }}
      </button>
      <button
        :disabled="busy || (!count('running') && !count('pending'))"
        @click="confirmCancel = true"
      >
        {{ uiText('取消全部任务') }}
      </button>
    </div>
    <div v-if="confirmCancel && !run.endedAt" class="confirm-cancel">
      <p>{{ uiText('关闭正在执行的 SSH 通道后，远端程序可能仍在运行。') }}</p>
      <button @click="confirmCancel = false">{{ uiText('取消') }}</button>
      <button class="danger" :disabled="busy" @click="control('cancelAll')">
        {{ uiText('确认取消全部任务') }}
      </button>
    </div>
    <div class="table-scroll">
      <table class="result-table">
        <thead>
          <tr>
            <th>{{ uiText('目标') }}</th>
            <th>{{ uiText('状态') }}</th>
            <th>{{ uiText('耗时') }}</th>
            <th>{{ uiText('退出码') }}</th>
            <th>{{ uiText('详情') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in run.rows" :key="r.target.profileId" :data-phase="r.phase">
            <td>
              <b>{{ r.target.name }}</b>
              <small>{{ r.target.endpoint }}</small>
            </td>
            <td :class="['phase', r.phase]">
              {{ uiText(phases[r.phase]) }}
              <small v-if="r.reason">{{ uiText(reasons[r.reason] ?? r.reason) }}</small>
            </td>
            <td>{{ r.finishedAt ? (r.elapsedMs / 1000).toFixed(2) + ' s' : '—' }}</td>
            <td>{{ r.exitCode ?? '—' }}</td>
            <td>
              <button @click="selected = r.target.profileId">{{ uiText('查看结果') }}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-if="row" class="output-box">
      <div class="op-row">
        <strong class="grow">{{ row.target.name }}</strong>
        <span v-if="row.truncated">{{ uiText('输出已截断') }}</span>
        <button v-if="output?.stdout || output?.stderr" @click="index">
          {{ uiText('索引到日志中心') }}
        </button>
        <button @click="selected = ''">{{ uiText('关闭详情') }}</button>
      </div>
      <p v-if="indexed" role="status">{{ uiText(indexed) }}</p>
      <div class="output-columns">
        <div>
          <h4>{{ uiText('标准输出') }}</h4>
          <pre>{{ output?.stdout || '—' }}</pre>
        </div>
        <div>
          <h4>{{ uiText('标准错误') }}</h4>
          <pre>{{ output?.stderr || '—' }}</pre>
        </div>
      </div>
    </div>
    <div v-if="run.endedAt && (failed || unknown)" class="op-row wrap">
      <button v-if="failed" @click="emit('retry', false)">
        {{ uiText('重试失败及未执行项') }}
      </button>
      <label v-if="unknown">
        <input v-model="checkedUnknown" type="checkbox" />
        {{ uiText('已核查状态未知目标的远端结果') }}
      </label>
      <button v-if="unknown" :disabled="!checkedUnknown" @click="emit('retry', true)">
        {{ uiText('重新预览状态未知项') }}
      </button>
    </div>
  </section>
</template>
<style scoped>
.batch-results {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.wrap {
  flex-wrap: wrap;
}
.batch-results progress {
  width: 100%;
  height: 7px;
  accent-color: var(--mint);
}
.result-counts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.result-counts span {
  border: 1px solid var(--line);
  border-radius: 5px;
  padding: 8px 12px;
}
.table-scroll {
  max-height: 390px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 7px;
}
.result-table {
  border-collapse: collapse;
  width: 100%;
  text-align: left;
}
.result-table th,
.result-table td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
}
.result-table th {
  position: sticky;
  top: 0;
  background: var(--panel);
}
.result-table small {
  display: block;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.phase.succeeded {
  color: var(--mint);
}
.phase.failed,
.phase.unknown {
  color: #f99b91;
}
.phase.running {
  color: #7fbaff;
}
.output-box {
  border: 1px solid var(--line);
  padding: 9px;
  border-radius: 6px;
}
.output-columns {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.output-columns > div {
  min-width: 0;
}
.output-columns pre {
  overflow: auto;
  max-height: 220px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.confirm-cancel {
  padding: 9px;
  border: 1px solid #d18b67;
  border-radius: 6px;
}
.danger {
  color: #ffaaa0;
}
</style>
