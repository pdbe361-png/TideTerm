<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { message } from './store'
import { useSessions } from '../sessions/store'
import {
  batchError,
  defaultSchedule,
  defaultTemplate,
  eligibleConnections,
  type BatchCatalog,
  type Binding,
  type Review,
  type Run,
  type TemplateSet,
} from './batchModel'
import BatchTargets from './BatchTargets.vue'
import BatchTemplateEditor from './BatchTemplateEditor.vue'
import BatchResults from './BatchResults.vue'
import BatchHistory from './BatchHistory.vue'
import { batchSelection } from './batchSelection'

const emit = defineEmits<{ close: [] }>()
const { selected, choices } = batchSelection
const sessions = useSessions()
const items = ref<BatchCatalog[]>([]),
  error = ref('')
const template = ref(defaultTemplate()),
  templateId = ref(''),
  name = ref(''),
  values = ref<Record<string, string>>({}),
  overrides = ref<Record<string, Record<string, string>>>({}),
  schedule = ref(defaultSchedule()),
  review = ref<Review>(),
  run = ref<Run>(),
  busy = ref(false),
  showResults = ref(false),
  showHistory = ref(false),
  keepOutput = ref(false)
const retry = ref<{ run: string; checkedUnknown: boolean }>()
const active = computed(() => !!run.value && !run.value.endedAt)
const chosen = computed(() =>
  selected.value.flatMap((id) => sessions.profiles.find((p) => p.id === id) ?? []),
)
const bindings = computed<Binding[]>(() =>
  chosen.value.flatMap((profile) => {
    const online = eligibleConnections(profile, sessions.tabs)
    const tab = online.find((t) => t.connectionId === choices[profile.id]) ?? online[0]
    return tab
      ? [{ profileId: profile.id, id: { tabId: tab.tabId, connectionId: tab.connectionId } }]
      : []
  }),
)
const canPreview = computed(
  () =>
    !busy.value &&
    !active.value &&
    !!template.value.body.trim() &&
    !!name.value.trim() &&
    !!selected.value.length &&
    bindings.value.length === selected.value.length &&
    schedule.value.concurrency <= schedule.value.batchSize,
)
let timer: ReturnType<typeof setTimeout> | undefined,
  disposed = false,
  polling = false
async function refresh() {
  try {
    items.value = await invoke<BatchCatalog[]>('batch_catalog_list')
    error.value = ''
  } catch (e) {
    error.value = message(e)
  }
}
async function refreshStatus() {
  if (polling || disposed) return
  polling = true
  try {
    run.value = (await invoke<Run | null>('batch_status')) ?? undefined
  } catch (e) {
    error.value = batchError(e)
  } finally {
    polling = false
  }
}
async function poll() {
  await refreshStatus()
  if (!disposed) timer = setTimeout(poll, 800)
}
onMounted(async () => {
  await Promise.all([refresh(), refreshStatus()])
  showResults.value = !!run.value
  void poll()
})
function source() {
  const item = items.value.find(
    (p): p is BatchCatalog<TemplateSet> =>
      p.id === templateId.value && p.detail.kind === 'template',
  )
  return item && JSON.stringify(item.detail.template) === JSON.stringify(template.value)
    ? { id: item.id, rev: item.rev }
    : null
}
function parameterValues(input: Record<string, string>) {
  return Object.fromEntries(
    template.value.parameters
      .filter((p) => Object.hasOwn(input, p.name))
      .map((p) => [p.name, input[p.name]]),
  )
}
async function prepare() {
  if (!canPreview.value) return
  busy.value = true
  error.value = ''
  try {
    review.value = await invoke<Review>('batch_preview', {
      request: {
        name: name.value.trim(),
        template: template.value,
        source: source(),
        targets: bindings.value,
        values: parameterValues(values.value),
        overrides: Object.fromEntries(
          chosen.value
            .filter((p) => overrides.value[p.id])
            .map((p) => [p.id, parameterValues(overrides.value[p.id])]),
        ),
        schedule: schedule.value,
        retry: retry.value ?? null,
        keepOutput: keepOutput.value,
      },
    })
  } catch (e) {
    error.value = batchError(e)
  } finally {
    busy.value = false
  }
}
async function discard() {
  const token = review.value?.token
  review.value = undefined
  if (token) await invoke('batch_discard_preview', { token }).catch(() => {})
}
async function start() {
  const token = review.value?.token
  if (!token || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await invoke('batch_start', { token })
    review.value = undefined
    values.value = {}
    overrides.value = {}
    retry.value = undefined
    showResults.value = true
    showHistory.value = false
    await refreshStatus()
  } catch (e) {
    review.value = undefined
    error.value = batchError(e)
  } finally {
    busy.value = false
  }
}
function retryRows(unknown: boolean, historic?: Run) {
  const current = historic ?? run.value
  if (!current?.endedAt) return
  const rows = current.rows.filter((r) =>
    unknown
      ? r.phase === 'unknown'
      : ['failed', 'notStarted', 'cancelled', 'skipped'].includes(r.phase),
  )
  selected.value = rows.map((r) => r.target.profileId)
  template.value = JSON.parse(JSON.stringify(current.template))
  templateId.value = historic ? '' : (current.source?.id ?? '')
  name.value = current.name
  schedule.value = { ...current.schedule }
  values.value = {}
  overrides.value = {}
  retry.value = { run: current.run, checkedUnknown: unknown }
  showResults.value = false
  showHistory.value = false
  keepOutput.value = !!current.keepOutput
}
function newTask() {
  retry.value = undefined
  showResults.value = false
  showHistory.value = false
}
function openResults() {
  showResults.value = true
  showHistory.value = false
}
function openHistory() {
  showHistory.value = true
  showResults.value = false
}
onBeforeUnmount(() => {
  disposed = true
  clearTimeout(timer)
  void discard()
  values.value = {}
  overrides.value = {}
})
</script>
<template>
  <div class="batch-operations">
    <p v-if="error" role="alert">{{ uiText(error) }}</p>
    <div class="op-row task-switch">
      <button
        :class="{ primary: !showResults && !showHistory }"
        :disabled="active || busy || !!review"
        @click="newTask"
      >
        {{ uiText('配置批量任务') }}
      </button>
      <button
        :class="{ primary: showResults && !showHistory }"
        :disabled="!run || busy || !!review"
        @click="openResults"
      >
        {{ uiText('执行结果') }}
      </button>
      <button :class="{ primary: showHistory }" :disabled="busy || !!review" @click="openHistory">
        {{ uiText('批量任务历史') }}
      </button>
      <span class="grow"></span>
      <small v-if="active">{{ uiText('批量任务在当前窗口后台运行') }}</small>
    </div>
    <BatchHistory v-if="showHistory" @retry="(historic, unknown) => retryRows(unknown, historic)" />
    <BatchResults
      v-else-if="showResults && run"
      :run="run"
      @changed="refreshStatus"
      @retry="retryRows"
    />
    <section v-else-if="review" class="batch-review" :aria-label="uiText('批量任务预览')">
      <h3>
        {{ uiText('批量任务预览') }} · {{ review.name }} · {{ review.targets.length }}
        {{ uiText('个目标') }}
      </h3>
      <p v-if="review.targets.some((row) => row.target.environment === '生产')" class="production">
        {{ uiText('包含生产环境，请核对以下目标和范围。') }}
      </p>
      <p>
        {{ uiText('同时执行') }} {{ review.schedule.concurrency }} · {{ uiText('每批目标') }}
        {{ review.schedule.batchSize }} · {{ uiText('每目标超时') }}
        {{ review.schedule.timeoutSeconds }} s ·
        {{ uiText(review.schedule.stopOnFailure ? '失败后停止排队' : '失败后继续其他目标') }}
      </p>
      <div class="review-targets">
        <details v-for="entry in review.targets" :key="entry.target.profileId">
          <summary>
            <b>{{ entry.target.name }}</b>
            · {{ entry.target.endpoint }} · {{ uiText(entry.target.environment) }}
          </summary>
          <div class="review-meta">
            <small>{{ uiText('认证方式') }} {{ entry.target.authentication }}</small>
            <small>{{ uiText('主机指纹') }} {{ entry.target.fingerprint }}</small>
            <small v-if="entry.target.proxy">{{ uiText('代理') }} · {{ entry.target.proxy }}</small>
            <small v-for="(hop, index) in entry.target.hops ?? []" :key="index">
              {{ uiText('跳板机') }} {{ index + 1 }} ·
              <span v-if="hop.proxy">{{ hop.proxy }} →</span>
              {{ hop.endpoint }} · {{ hop.fingerprint }}
            </small>
            <small v-if="entry.target.jump && !entry.target.hops?.length">
              {{ uiText('跳板机') }} {{ entry.target.jump }} · {{ entry.target.jumpFingerprint }}
            </small>
            <small>{{ uiText('连接代次') }} {{ entry.target.connectionId }}</small>
          </div>
          <pre>{{ entry.script }}</pre>
        </details>
      </div>
      <p>
        {{ uiText('确认后在所列已认证连接的独立执行通道运行。连接断开或超时后需核对远端状态。') }}
      </p>
      <div class="op-actions">
        <span class="grow"></span>
        <button :disabled="busy" @click="discard">{{ uiText('取消预览') }}</button>
        <button class="primary" :disabled="busy" @click="start">
          {{ uiText('确认开始批量任务') }}
        </button>
      </div>
    </section>
    <template v-else>
      <h3>{{ uiText('选择批量目标') }}</h3>
      <BatchTargets
        v-model="selected"
        :choices="choices"
        :items="items"
        :busy="busy"
        @choice="(id, connection) => (choices[id] = connection)"
        @reload="refresh"
        @connect="emit('close')"
      />
      <h3>{{ uiText('任务与参数') }}</h3>
      <BatchTemplateEditor
        v-model:template="template"
        v-model:name="name"
        v-model:template-id="templateId"
        v-model:values="values"
        v-model:overrides="overrides"
        :items="items"
        :targets="chosen"
        :busy="busy"
        @reload="refresh"
      />
      <h3>{{ uiText('调度设置') }}</h3>
      <div class="op-row wrap schedule">
        <label class="field">
          {{ uiText('同时执行上限') }}
          <input
            v-model.number="schedule.concurrency"
            :aria-label="uiText('同时执行上限')"
            type="number"
            min="1"
            max="8"
            :disabled="busy"
          />
        </label>
        <label class="field">
          {{ uiText('每批目标') }}
          <input
            v-model.number="schedule.batchSize"
            :aria-label="uiText('每批目标')"
            type="number"
            min="1"
            max="100"
            :disabled="busy"
          />
        </label>
        <label class="field">
          {{ uiText('每目标超时（秒）') }}
          <input
            v-model.number="schedule.timeoutSeconds"
            :aria-label="uiText('每目标超时（秒）')"
            type="number"
            min="5"
            max="3600"
            :disabled="busy"
          />
        </label>
        <label>
          <input v-model="schedule.stopOnFailure" type="checkbox" :disabled="busy" />
          {{ uiText('失败后停止排队') }}
        </label>
      </div>
      <label class="op-row">
        <input v-model="keepOutput" type="checkbox" :disabled="busy" />
        {{ uiText('保存脱敏输出到任务历史') }}
        <small>{{ uiText('含敏感参数的执行输出不写入历史。') }}</small>
      </label>
      <div class="op-actions">
        <small class="grow">{{ uiText('仅使用上方已认证的可写 SSH 连接。') }}</small>
        <button class="primary" :disabled="!canPreview" @click="prepare">
          {{ uiText('预览批量任务') }}
        </button>
      </div>
    </template>
  </div>
</template>
<style scoped>
.batch-operations {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}
.task-switch {
  border-bottom: 1px solid var(--line);
  padding-bottom: 8px;
}
.wrap {
  flex-wrap: wrap;
}
.schedule input[type='number'] {
  width: 120px;
}
.schedule {
  align-items: flex-end;
}
.schedule > label:last-child {
  display: flex;
  align-items: center;
  padding: 8px;
}
.review-targets {
  max-height: 470px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.review-targets details {
  padding: 9px;
  border: 1px solid var(--line);
  border-radius: 6px;
}
.review-targets summary {
  cursor: pointer;
}
.review-meta {
  display: grid;
  gap: 3px;
  padding: 8px 0;
}
.review-targets pre {
  white-space: pre-wrap;
  overflow: auto;
  max-height: 220px;
}
.production {
  color: #ffab96;
}
.batch-review {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
</style>
