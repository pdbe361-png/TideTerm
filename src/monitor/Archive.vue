<script setup lang="ts">
import { computed, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { useOps, endpoint, message } from '../ops/store'
import { useSessions } from '../sessions/store'
import Chart from './Chart.vue'
import { formatPercent, type Alert, type Point, type Metric } from './model'

type Policy = { enabled: boolean; days: number; budgetMib: number }
type Settings = { policy: Policy; bytes: number; records: number }
type ArchivedAlert = {
  profileId: string
  alert: Omit<Alert, 'host'> & { id: string }
  acknowledged: boolean
}
type History = {
  points: { profileId: string; point: Point }[]
  alerts: ArchivedAlert[]
  limited: boolean
}
const sessions = useSessions(),
  ops = useOps()
const open = ref(false),
  busy = ref(false),
  error = ref('')
const policy = ref<Policy>(),
  usage = ref<Settings>()
const history = ref<History>({ points: [], alerts: [], limited: false })
const project = ref(''),
  group = ref(''),
  profile = ref(''),
  hours = ref(24),
  metric = ref<Metric>('cpu')
const unconfirmed = ref(false),
  chartProfile = ref('')
const groups = computed(() =>
  [...new Set(sessions.profiles.map((item) => item.group).filter(Boolean))].sort(),
)
const matched = computed(() =>
  sessions.profiles.filter(
    (item) =>
      (!project.value ||
        ops.projects.find((p) => p.id === project.value)?.detail.members.includes(item.id)) &&
      (!group.value || (group.value === '@none' ? !item.group : item.group === group.value)),
  ),
)
const profiles = computed(() =>
  profile.value ? matched.value.filter((p) => p.id === profile.value) : matched.value,
)
const emptyFilter = computed(
  () => !!(project.value || group.value || profile.value) && !profiles.value.length,
)
const profileIds = computed(() =>
  project.value || group.value || profile.value ? profiles.value.map((p) => p.id) : [],
)
const label = (id: string) => sessions.profiles.find((p) => p.id === id)?.name ?? id
const rankings = computed(() => {
  const rows = new Map<string, { id: string; peak: number | null; alerts: number }>()
  for (const row of history.value.points) {
    const item = rows.get(row.profileId) ?? { id: row.profileId, peak: null, alerts: 0 }
    const value = row.point[metric.value]
    if (value !== null) item.peak = Math.max(item.peak ?? value, value)
    rows.set(row.profileId, item)
  }
  for (const row of history.value.alerts) {
    const item = rows.get(row.profileId) ?? { id: row.profileId, peak: null, alerts: 0 }
    item.alerts++
    rows.set(row.profileId, item)
  }
  return [...rows.values()].sort((a, b) => (b.peak ?? -1) - (a.peak ?? -1) || b.alerts - a.alerts)
})
const chartPoints = computed(() =>
  history.value.points
    .filter((row) => row.profileId === chartProfile.value)
    .map((row) => row.point),
)
const shownAlerts = computed(() =>
  history.value.alerts.filter((row) => !unconfirmed.value || !row.acknowledged),
)
const metrics = [
  { key: 'cpu', label: 'CPU 使用率', color: 'var(--mint)' },
  { key: 'memory', label: '内存使用率', color: '#80b5f2' },
  { key: 'disk', label: '磁盘分区使用率', color: '#cca961' },
] as const
const alertNames: Record<Alert['kind'], string> = {
  cpu: 'CPU 使用率',
  memory: '内存使用率',
  swap: 'Swap 使用率',
  disk: '磁盘分区使用率',
  latency: 'SSH 心跳延迟',
  load: '1 分钟负载',
  diskIo: '磁盘总 I/O 速率',
  network: '网络总速率',
  disconnect: 'SSH 连接断开',
  service: '服务停止或退出',
  container: '容器停止或退出',
}
function query() {
  const to = Date.now()
  return { profiles: profileIds.value, from: to - hours.value * 3600000, to }
}
async function refresh(save?: Policy) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const settings = await invoke<Settings>('monitor_archive_settings', { save: save ?? null })
    usage.value = settings
    policy.value = { ...settings.policy }
    history.value = emptyFilter.value
      ? { points: [], alerts: [], limited: false }
      : await invoke<History>('monitor_archive_query', query())
    if (!rankings.value.some((row) => row.id === chartProfile.value))
      chartProfile.value = rankings.value[0]?.id ?? ''
  } catch (reason) {
    error.value = message(reason)
  } finally {
    busy.value = false
  }
}
function toggle(event: Event) {
  open.value = (event.currentTarget as HTMLDetailsElement).open
  if (open.value) void refresh()
}
function changeScope() {
  profile.value = ''
  void refresh()
}
async function acknowledge(row: ArchivedAlert) {
  try {
    await invoke('monitor_archive_ack', { id: row.alert.id })
    row.acknowledged = true
  } catch (reason) {
    error.value = message(reason)
  }
}
async function exportHistory(format: 'csv' | 'json') {
  if (emptyFilter.value) return
  busy.value = true
  try {
    await invoke('monitor_archive_export', { ...query(), format })
  } catch (reason) {
    error.value = message(reason)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <details class="monitor-archive" @toggle="toggle">
    <summary>{{ uiText('监控历史') }}</summary>
    <div v-if="open" class="archive-body">
      <p v-if="error" role="alert">{{ uiText(error) }}</p>
      <div v-if="policy && usage" class="archive-policy">
        <label>
          <input type="checkbox" v-model="policy.enabled" />
          {{ uiText('保存监控历史') }}
        </label>
        <label>
          {{ uiText('保留期限') }}
          <select v-model.number="policy.days">
            <option v-for="n in [1, 7, 14, 30]" :key="n" :value="n">
              {{ n }} {{ uiText('天') }}
            </option>
          </select>
        </label>
        <label>
          {{ uiText('磁盘预算') }}
          <select v-model.number="policy.budgetMib">
            <option v-for="n in [8, 16, 32, 64]" :key="n" :value="n">{{ n }} MiB</option>
          </select>
        </label>
        <button :disabled="busy" @click="refresh(policy)">{{ uiText('保存历史设置') }}</button>
        <small>
          {{ usage.records }} {{ uiText('条') }} · {{ (usage.bytes / 1048576).toFixed(2) }} /
          {{ usage.policy.budgetMib }} MiB
        </small>
      </div>
      <small>
        {{ uiText('已保存会话每分钟保留一次资源采样，最多查询 5000 个采样点和 500 条告警。') }}
      </small>
      <div class="archive-filters">
        <select
          :aria-label="uiText('监控历史项目')"
          v-model="project"
          :disabled="busy"
          @change="changeScope"
        >
          <option value="">{{ uiText('全部项目') }}</option>
          <option v-for="item in ops.projects" :key="item.id" :value="item.id">
            {{ item.name }}
          </option>
        </select>
        <select
          :aria-label="uiText('监控历史分组')"
          v-model="group"
          :disabled="busy"
          @change="changeScope"
        >
          <option value="">{{ uiText('全部分组') }}</option>
          <option value="@none">{{ uiText('未分组') }}</option>
          <option v-for="item in groups" :key="item">{{ item }}</option>
        </select>
        <select
          :aria-label="uiText('监控历史会话')"
          v-model="profile"
          :disabled="busy"
          @change="refresh()"
        >
          <option value="">{{ uiText('全部会话') }}</option>
          <option v-for="item in matched" :key="item.id" :value="item.id">
            {{ item.name }} · {{ endpoint(item) }}
          </option>
        </select>
        <select
          :aria-label="uiText('历史时间范围')"
          v-model.number="hours"
          :disabled="busy"
          @change="refresh()"
        >
          <option :value="1">1 h</option>
          <option :value="24">24 h</option>
          <option :value="168">7 {{ uiText('天') }}</option>
          <option :value="720">30 {{ uiText('天') }}</option>
        </select>
        <button :disabled="busy" @click="refresh()">{{ uiText('查询监控历史') }}</button>
        <button :disabled="busy || emptyFilter || !rankings.length" @click="exportHistory('csv')">
          {{ uiText('导出 CSV') }}
        </button>
        <button :disabled="busy || emptyFilter || !rankings.length" @click="exportHistory('json')">
          {{ uiText('导出 JSON') }}
        </button>
      </div>
      <p v-if="history.limited" role="status">
        {{ uiText('当前结果已达查询上限，请缩小时间范围或选择会话。') }}
      </p>
      <p v-if="!rankings.length">{{ uiText('暂无符合条件的监控历史。') }}</p>
      <template v-else>
        <div class="op-row archive-filters">
          <h3 class="grow">{{ uiText('历史异常排行') }}</h3>
          <select v-model="metric" :aria-label="uiText('排行指标')">
            <option v-for="item in metrics" :key="item.key" :value="item.key">
              {{ uiText(item.label) }}
            </option>
          </select>
        </div>
        <div class="archive-table">
          <table>
            <thead>
              <tr>
                <th>{{ uiText('会话') }}</th>
                <th>{{ uiText('峰值') }}</th>
                <th>{{ uiText('监控告警') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="row in rankings"
                :key="row.id"
                :class="{ selected: chartProfile === row.id }"
              >
                <td>
                  <button class="text" @click="chartProfile = row.id">{{ label(row.id) }}</button>
                </td>
                <td>{{ formatPercent(row.peak) }}</td>
                <td>{{ row.alerts }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <Chart
          v-if="chartProfile"
          :title="label(chartProfile)"
          :points="chartPoints"
          :series="[...metrics]"
          mode="percent"
        />
      </template>
      <div class="op-row">
        <h3 class="grow">{{ uiText('历史告警') }}</h3>
        <label>
          <input type="checkbox" v-model="unconfirmed" />
          {{ uiText('仅未确认') }}
        </label>
      </div>
      <div class="archive-table" v-if="shownAlerts.length">
        <table>
          <thead>
            <tr>
              <th>{{ uiText('时间') }}</th>
              <th>{{ uiText('会话') }}</th>
              <th>{{ uiText('监控告警') }}</th>
              <th>{{ uiText('操作') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in shownAlerts" :key="row.alert.id">
              <td>{{ new Date(row.alert.time).toLocaleString() }}</td>
              <td>{{ label(row.profileId) }}</td>
              <td>
                {{ uiText(alertNames[row.alert.kind]) }} {{ row.alert.subject }}
                {{ row.alert.value?.toFixed(1) }}
              </td>
              <td>
                <button :disabled="row.acknowledged || busy" @click="acknowledge(row)">
                  {{ uiText(row.acknowledged ? '已确认' : '确认告警') }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <small v-else>{{ uiText('暂无监控告警。') }}</small>
    </div>
  </details>
</template>

<style scoped>
.monitor-archive {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--sub);
  min-width: 0;
}
.monitor-archive summary {
  padding: 12px;
  font-weight: 600;
  cursor: pointer;
}
.archive-body {
  padding: 0 12px 12px;
  display: grid;
  gap: 10px;
  min-width: 0;
}
.archive-policy,
.archive-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.archive-policy label {
  display: flex;
  align-items: center;
  gap: 5px;
}
.archive-filters select {
  max-width: min(100%, 300px);
  min-width: 110px;
}
.archive-table {
  overflow: auto;
  max-height: 220px;
  border: 1px solid var(--line);
  border-radius: 6px;
}
.archive-table table {
  width: 100%;
  border-collapse: collapse;
}
.archive-table td,
.archive-table th {
  padding: 7px 10px;
  text-align: left;
  border-bottom: 1px solid var(--line);
  white-space: nowrap;
}
.archive-table th {
  background: var(--sub);
  position: sticky;
  top: 0;
}
.archive-table tr.selected {
  background: light-dark(#def0e9, #1b3533);
}
.archive-table button.text {
  color: var(--mint);
}
</style>
