<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import {
  deployError,
  resultReason,
  rollbackCandidates,
  type HistorySummary,
  type Snapshot,
} from './deployModel'
import DeploymentResults from './DeploymentResults.vue'

defineProps<{ allowRollback?: boolean }>()
const emit = defineEmits<{ rollback: [snapshot: Snapshot] }>()

const rows = ref<HistorySummary[]>([])
const query = ref('')
const filter = ref('all')
const detail = ref<Snapshot>()
const includeOutput = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const visible = computed(() =>
  rows.value.filter((item) => {
    const counts = item.counts
    const match =
      filter.value === 'all' ||
      (filter.value === 'success' && counts.succeeded === item.targetCount) ||
      (filter.value === 'failed' && counts.failed > 0) ||
      (filter.value === 'unknown' && counts.unknown > 0) ||
      (filter.value === 'incomplete' && (!item.endedAt || counts.incomplete > 0))
    return (
      match &&
      [
        item.name,
        item.release,
        ...item.targets.map((t) => [t.name, t.endpoint, t.group, t.environment].join(' ')),
      ]
        .join(' ')
        .toLowerCase()
        .includes(query.value.trim().toLowerCase())
    )
  }),
)
async function refresh() {
  busy.value = true
  error.value = ''
  try {
    rows.value = await invoke<HistorySummary[]>('deploy_history_list')
    if (detail.value)
      detail.value = await invoke<Snapshot>('deploy_history_read', { run: detail.value.header.run })
  } catch (reason) {
    error.value = deployError(reason)
  } finally {
    busy.value = false
  }
}
async function show(run: string) {
  busy.value = true
  error.value = notice.value = ''
  try {
    detail.value = await invoke<Snapshot>('deploy_history_read', { run })
  } catch (reason) {
    error.value = deployError(reason)
  } finally {
    busy.value = false
  }
}
async function report(format: 'csv' | 'json') {
  if (!detail.value || busy.value) return
  busy.value = true
  error.value = notice.value = ''
  try {
    if (
      await invoke<boolean>('deploy_history_export', {
        run: detail.value.header.run,
        format,
        includeOutput: includeOutput.value,
      })
    ) {
      notice.value = '部署报告已导出。'
    }
  } catch (reason) {
    error.value = deployError(reason)
  } finally {
    busy.value = false
  }
}
onMounted(refresh)
</script>
<template>
  <div class="deploy-history" :aria-label="uiText('部署历史')">
    <p v-if="error" role="alert">{{ uiText(error) }}</p>
    <p v-if="notice" role="status">{{ uiText(notice) }}</p>
    <template v-if="detail">
      <div class="op-row wrap">
        <button :disabled="busy" @click="detail = undefined">{{ uiText('返回历史') }}</button>
        <button :disabled="busy" @click="refresh">{{ uiText('刷新历史') }}</button>
        <span class="grow"></span>
        <button
          v-if="rollbackCandidates(detail).length"
          :disabled="busy || !allowRollback"
          @click="emit('rollback', detail)"
        >
          {{ uiText('发起回滚') }}
        </button>
        <label>
          <input type="checkbox" v-model="includeOutput" :disabled="busy" />
          {{ uiText('导出已保存的脱敏输出') }}
        </label>
        <button :disabled="busy" @click="report('csv')">{{ uiText('导出 CSV') }}</button>
        <button :disabled="busy" @click="report('json')">{{ uiText('导出 JSON') }}</button>
      </div>
      <DeploymentResults :snapshot="detail" />
    </template>
    <template v-else>
      <div class="op-row wrap">
        <input
          class="grow"
          v-model="query"
          :aria-label="uiText('筛选部署历史')"
          :placeholder="uiText('按部署模板、版本或目标搜索')"
        />
        <select v-model="filter" :aria-label="uiText('历史结果筛选')">
          <option value="all">{{ uiText('全部结果') }}</option>
          <option value="success">{{ uiText('全部成功') }}</option>
          <option value="failed">{{ uiText('包含失败') }}</option>
          <option value="unknown">{{ uiText('远端状态未知') }}</option>
          <option value="incomplete">{{ uiText('未完成记录') }}</option>
        </select>
        <button :disabled="busy" @click="refresh">{{ uiText('刷新历史') }}</button>
      </div>
      <small>{{ uiText('最近 30 天，最多 100 条部署记录，本机加密保存。') }}</small>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>{{ uiText('部署模板') }}</th>
              <th>{{ uiText('发布版本标识') }}</th>
              <th>{{ uiText('开始时间') }}</th>
              <th>{{ uiText('目标') }}</th>
              <th>{{ uiText('成功/失败/未知') }}</th>
              <th>{{ uiText('详情') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in visible" :key="item.run">
              <td>
                <b>{{ item.name }} · R{{ item.rev }}</b>
                <small v-if="item.parent">{{ uiText('回滚记录') }}</small>
                <small v-if="item.stopReason">{{ uiText(resultReason(item.stopReason)) }}</small>
                <small v-else-if="!item.endedAt">{{ uiText('未结束') }}</small>
              </td>
              <td>{{ item.release }}</td>
              <td>{{ new Date(item.startedAt).toLocaleString() }}</td>
              <td>{{ item.targetCount }}</td>
              <td>
                {{ item.counts.succeeded }} / {{ item.counts.failed }} / {{ item.counts.unknown }}
              </td>
              <td>
                <button :disabled="busy" @click="show(item.run)">
                  {{ uiText('查看部署记录') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="!visible.length" class="empty-rows">{{ uiText('暂无匹配的部署历史。') }}</p>
      </div>
    </template>
  </div>
</template>
<style scoped>
.deploy-history {
  display: grid;
  gap: 10px;
  min-width: 0;
}
.deploy-history td small {
  display: block;
  margin-top: 3px;
}
.deploy-history .table-scroll {
  overflow: auto;
}
.deploy-history table {
  width: 100%;
}
</style>
