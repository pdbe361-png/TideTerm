<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { batchError, type Run } from './batchModel'
import BatchResults from './BatchResults.vue'
type Summary = {
  run: string
  name: string
  startedAt: number
  endedAt: number | null
  targetCount: number
  targets: string[]
  succeeded: number
  failed: number
  unknown: number
  notRun: number
  hasOutput: boolean
  interrupted: boolean
}
const emit = defineEmits<{ retry: [run: Run, unknown: boolean] }>()
const rows = ref<Summary[]>([]),
  query = ref(''),
  filter = ref('all'),
  picked = ref<string[]>([]),
  detail = ref<Run>(),
  error = ref(''),
  notice = ref(''),
  busy = ref(false),
  includeOutput = ref(false)
const visible = computed(() =>
  rows.value.filter((r) => {
    const match =
      filter.value === 'all' ||
      (filter.value === 'success' && r.succeeded === r.targetCount) ||
      (filter.value === 'failed' && r.failed > 0) ||
      (filter.value === 'unknown' && r.unknown > 0) ||
      (filter.value === 'incomplete' && (!r.endedAt || r.interrupted))
    return (
      match &&
      [r.name, ...r.targets].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())
    )
  }),
)
async function refresh() {
  try {
    rows.value = await invoke<Summary[]>('batch_history_list')
    picked.value = picked.value.filter((id) => rows.value.some((r) => r.run === id))
    error.value = ''
  } catch (e) {
    error.value = batchError(e)
  }
}
async function show(run: string) {
  try {
    detail.value = await invoke<Run>('batch_history_read', { run })
    error.value = ''
  } catch (e) {
    error.value = batchError(e)
  }
}
async function exportRows(format: 'csv' | 'json') {
  if (busy.value || !picked.value.length) return
  busy.value = true
  error.value = notice.value = ''
  try {
    if (
      await invoke<boolean>('batch_history_export', {
        runs: picked.value,
        format,
        includeOutput: includeOutput.value,
      })
    )
      notice.value = '历史结果已导出'
  } catch (e) {
    error.value = batchError(e)
  } finally {
    busy.value = false
  }
}
onMounted(refresh)
</script>
<template>
  <section class="batch-history" :aria-label="uiText('批量任务历史')">
    <p v-if="error" role="alert">{{ uiText(error) }}</p>
    <p v-if="notice" role="status">{{ uiText(notice) }}</p>
    <template v-if="detail">
      <div class="op-row">
        <button @click="detail = undefined">{{ uiText('返回历史') }}</button>
        <small>{{ uiText('历史结果') }} · {{ new Date(detail.startedAt).toLocaleString() }}</small>
      </div>
      <BatchResults
        :run="detail"
        archived
        @retry="(unknown) => detail && emit('retry', detail, unknown)"
      />
    </template>
    <template v-else>
      <div class="op-row wrap">
        <input
          v-model="query"
          class="grow"
          :aria-label="uiText('筛选历史任务')"
          :placeholder="uiText('按任务或目标搜索')"
        />
        <select v-model="filter" :aria-label="uiText('历史结果筛选')">
          <option value="all">{{ uiText('全部结果') }}</option>
          <option value="success">{{ uiText('全部成功') }}</option>
          <option value="failed">{{ uiText('包含失败') }}</option>
          <option value="unknown">{{ uiText('远端状态未知') }}</option>
          <option value="incomplete">{{ uiText('未完成记录') }}</option>
        </select>
        <button @click="refresh">{{ uiText('刷新历史') }}</button>
      </div>
      <div class="op-row wrap">
        <small class="grow">{{ uiText('最近 30 天，最多 100 条任务。') }}</small>
        <label>
          <input v-model="includeOutput" type="checkbox" />
          {{ uiText('导出已保存的脱敏输出') }}
        </label>
        <button :disabled="busy || !picked.length" @click="exportRows('csv')">
          {{ uiText('导出 CSV') }}
        </button>
        <button :disabled="busy || !picked.length" @click="exportRows('json')">
          {{ uiText('导出 JSON') }}
        </button>
      </div>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ uiText('选择') }}</th>
              <th>{{ uiText('任务名称') }}</th>
              <th>{{ uiText('开始时间') }}</th>
              <th>{{ uiText('目标') }}</th>
              <th>{{ uiText('成功/失败/未知') }}</th>
              <th>{{ uiText('详情') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in visible" :key="r.run">
              <td>
                <input
                  v-model="picked"
                  :value="r.run"
                  type="checkbox"
                  :aria-label="uiText('选择历史') + ' ' + r.name"
                  :disabled="picked.length >= 20 && !picked.includes(r.run)"
                />
              </td>
              <td>
                <b>{{ r.name }}</b>
                <small v-if="r.interrupted">{{ uiText('上次执行中断') }}</small>
                <small v-else-if="!r.endedAt">{{ uiText('未结束') }}</small>
              </td>
              <td>{{ new Date(r.startedAt).toLocaleString() }}</td>
              <td>{{ r.targetCount }}</td>
              <td>{{ r.succeeded }} / {{ r.failed }} / {{ r.unknown }}</td>
              <td>
                <button @click="show(r.run)">{{ uiText('查看历史任务') }}</button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="!visible.length" class="empty-rows">{{ uiText('暂无匹配的批量历史。') }}</p>
      </div>
    </template>
  </section>
</template>
<style scoped>
.batch-history {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.wrap {
  flex-wrap: wrap;
}
.table-scroll {
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 6px;
}
table {
  width: 100%;
  border-collapse: collapse;
  text-align: left;
}
th,
td {
  padding: 9px;
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}
td small {
  display: block;
}
.empty-rows {
  text-align: center;
  padding: 20px;
}
</style>
