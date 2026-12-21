<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Activity, Bell, Pause, Play, Square, Search } from 'lucide-vue-next'
import { uiText } from '../i18n'
import { endpoint } from '../ops/store'
import { useMonitor, type AlertRecord, type Host } from './store'
import HostDetails from './HostDetails.vue'
import Archive from './Archive.vue'
import Presets from './Presets.vue'
import {
  concurrencyChoices,
  cooldownChoices,
  detailChoices,
  intervalChoices,
  formatPercent,
  formatRate,
  MAX_MONITOR_TARGETS,
  thresholdLimits,
  validMonitorSettings,
  type MonitorSettings,
} from './model'

const props = defineProps<{ saveSettings: (settings: MonitorSettings) => Promise<void> }>()
const emit = defineEmits<{ close: [] }>()
const monitor = useMonitor()
const draft = ref({ ...monitor.settings })
const search = ref('')
const targetOpen = ref(!monitor.running)
const settingsOpen = ref(false)
const alertsOpen = ref(monitor.alerts.length > 0)
const saving = ref(false)
const saveError = ref('')
const saveStatus = ref('')
const enqueued = computed(() => monitor.running || monitor.busy)
const chosen = computed(() => new Set(monitor.selected))
const shown = computed(() =>
  monitor.live.filter((tab) => {
    if (tab.target.type !== 'ssh') return false
    return [tab.name, endpoint(tab.target.profile), tab.target.profile.group]
      .join(' ')
      .toLowerCase()
      .includes(search.value.trim().toLowerCase())
  }),
)
const phaseLabels = {
  idle: '未启动',
  starting: '正在启动监控',
  running: '采样中',
  pausing: '正在暂停',
  paused: '已暂停',
  stopping: '正在停止',
  stopped: '已停止',
}
const counts = computed(() => ({
  online: monitor.hosts.filter((h) => h.state === 'online').length,
  errors: monitor.hosts.filter((h) => h.state === 'error' || h.state === 'offline').length,
}))
watch(
  () => monitor.settings,
  (value) => {
    draft.value = { ...value }
  },
)
watch(
  () => monitor.phase,
  (value) => {
    if (value === 'running') targetOpen.value = false
  },
)
onMounted(() => monitor.markRead())

const thresholdFields: { key: keyof typeof thresholdLimits; title: string; unit: string }[] = [
  { key: 'cpuThreshold', title: 'CPU 使用率', unit: '%' },
  { key: 'memoryThreshold', title: '内存使用率', unit: '%' },
  { key: 'swapThreshold', title: 'Swap 使用率', unit: '%' },
  { key: 'diskThreshold', title: '磁盘分区使用率', unit: '%' },
  { key: 'latencyThreshold', title: 'SSH 心跳延迟', unit: 'ms' },
  { key: 'loadThreshold', title: '1 分钟负载', unit: '' },
  { key: 'diskIoThreshold', title: '磁盘总 I/O 速率', unit: 'MiB/s' },
  { key: 'networkThreshold', title: '网络总速率', unit: 'MiB/s' },
]
function toggle(id: string, checked: boolean) {
  monitor.choose(
    checked ? [...monitor.selected, id] : monitor.selected.filter((value) => value !== id),
  )
}
function selectShown() {
  const ids = [...new Set([...monitor.selected, ...shown.value.map((tab) => tab.connectionId)])]
  monitor.choose(ids)
}
async function persist() {
  saveError.value = saveStatus.value = ''
  if (!validMonitorSettings(draft.value)) {
    saveError.value = '监控设置超出允许范围，请检查数值。'
    return false
  }
  saving.value = true
  try {
    const value = { ...draft.value }
    await props.saveSettings(value)
    monitor.configure(value)
    saveStatus.value = '监控设置已保存。'
    return true
  } catch {
    saveError.value = '无法保存监控设置，请重试。'
    return false
  } finally {
    saving.value = false
  }
}
async function start() {
  if (saving.value || !monitor.chosen.length) return
  const unchanged = JSON.stringify(draft.value) === JSON.stringify(monitor.settings)
  if (!unchanged && !(await persist())) return
  await monitor.start({ ...draft.value })
}
function hostStatus(host: Host) {
  if (host.state === 'offline') return '已断开'
  if (monitor.phase === 'paused') return '已暂停'
  if (monitor.phase === 'stopped') return '已停止'
  if (host.state === 'error') return '采样失败'
  return host.state === 'online' ? '已连接' : '等待采样'
}
const time = (at: number) => new Date(at).toLocaleTimeString()
const heartbeat = (value: number | null | undefined) =>
  value == null ? '—' : Math.round(value) + ' ms'
const number = (value: number | null | undefined) => (value == null ? '—' : value.toFixed(2))
const alertNames = {
  cpu: 'CPU 使用率',
  memory: '内存使用率',
  swap: 'Swap 使用率',
  disk: '磁盘分区使用率',
  load: '1 分钟负载',
  latency: 'SSH 心跳延迟',
  diskIo: '磁盘总 I/O 速率',
  network: '网络总速率',
  disconnect: 'SSH 连接断开',
  service: '服务停止或退出',
  container: '容器停止或退出',
}
function alertValue(alert: AlertRecord) {
  if (alert.threshold === undefined || alert.value === undefined) return ''
  const unit =
    alert.kind === 'latency'
      ? 'ms'
      : alert.kind === 'diskIo' || alert.kind === 'network'
        ? 'MiB/s'
        : alert.kind === 'load'
          ? ''
          : '%'
  return (
    alert.value.toFixed(alert.kind === 'latency' ? 0 : 1) +
    (unit ? ' ' + unit : '') +
    ' ≥ ' +
    alert.threshold +
    (unit ? ' ' + unit : '')
  )
}
</script>

<template>
  <div class="monitor-dashboard">
    <div class="monitor-control">
      <div class="monitor-phase">
        <span
          class="phase-dot"
          :class="{ active: monitor.phase === 'running', paused: monitor.phase === 'paused' }"
        />
        <strong role="status">{{ uiText(phaseLabels[monitor.phase]) }}</strong>
        <small>
          {{ uiText('已选') }} {{ monitor.selected.length }} / {{ MAX_MONITOR_TARGETS }}
        </small>
      </div>
      <div class="op-actions">
        <button
          v-if="!monitor.running && !monitor.busy"
          class="primary"
          :disabled="saving || !monitor.chosen.length"
          @click="start"
        >
          <Play :size="15" />
          {{ uiText(monitor.phase === 'paused' ? '恢复监控' : '开始监控') }}
        </button>
        <button
          v-if="monitor.running || monitor.phase === 'pausing'"
          class="ghost"
          :disabled="monitor.busy"
          @click="monitor.stop(true)"
        >
          <Pause :size="15" />
          {{ uiText('暂停监控') }}
        </button>
        <button
          v-if="monitor.running || monitor.phase === 'paused' || monitor.phase === 'stopping'"
          class="ghost"
          :disabled="monitor.busy"
          @click="monitor.stop()"
        >
          <Square :size="14" />
          {{ uiText('停止综合监控') }}
        </button>
      </div>
    </div>
    <p v-if="monitor.error" role="alert" class="monitor-error">{{ uiText(monitor.error) }}</p>
    <p v-if="monitor.archiveError" role="alert" class="monitor-error">
      {{ uiText(monitor.archiveError) }}
    </p>
    <div class="monitor-summary">
      <div>
        <small>{{ uiText('已选择的在线连接') }}</small>
        <b>{{ monitor.chosen.length }}</b>
      </div>
      <div>
        <small>{{ uiText('采样正常') }}</small>
        <b class="good">{{ counts.online }}</b>
      </div>
      <div>
        <small>{{ uiText('失败或断开') }}</small>
        <b :class="{ warning: counts.errors }">{{ counts.errors }}</b>
      </div>
      <div>
        <small>{{ uiText('监控告警') }}</small>
        <b :class="{ warning: monitor.alerts.length }">{{ monitor.alerts.length }}</b>
      </div>
    </div>

    <Presets
      :draft="draft"
      :disabled="enqueued || saving"
      @load="draft = $event"
      @connect="emit('close')"
    />
    <Archive />

    <details
      class="monitor-fold targets"
      :open="targetOpen"
      @toggle="targetOpen = ($event.currentTarget as HTMLDetailsElement).open"
    >
      <summary>
        {{ uiText('选择监控目标') }}
        <small>{{ uiText('已连接 SSH 标签') }} · {{ monitor.live.length }}</small>
      </summary>
      <div class="target-actions">
        <label class="target-search grow">
          <Search :size="15" />
          <input
            v-model="search"
            :aria-label="uiText('筛选监控目标')"
            :placeholder="uiText('筛选名称、分组、主机或用户')"
          />
        </label>
        <button class="ghost" :disabled="enqueued || !shown.length" @click="selectShown">
          {{ uiText('选中结果') }}
        </button>
        <button
          class="ghost"
          :disabled="enqueued || !monitor.selected.length"
          @click="monitor.choose([])"
        >
          {{ uiText('清空') }}
        </button>
      </div>
      <div class="monitor-target-list">
        <label v-for="tab in shown" :key="tab.connectionId" class="monitor-target">
          <input
            type="checkbox"
            :checked="chosen.has(tab.connectionId)"
            :disabled="enqueued"
            :aria-label="uiText('选择监控 ') + tab.name"
            @change="toggle(tab.connectionId, ($event.target as HTMLInputElement).checked)"
          />
          <span class="min-w-0">
            <b>{{ tab.name }}</b>
            <small v-if="tab.target.type === 'ssh'">{{ endpoint(tab.target.profile) }}</small>
          </span>
          <span class="online-dot" />
        </label>
        <p v-if="!shown.length">
          {{
            uiText(
              monitor.live.length
                ? '没有匹配的在线连接。'
                : '请先连接 SSH 主机，再选择要监控的标签。',
            )
          }}
        </p>
      </div>
      <small>
        {{
          uiText(
            '监控复用已连接的 SSH 标签。连接断开后重新选择新的连接，采样目标仅在当前窗口有效。',
          )
        }}
      </small>
    </details>

    <details
      class="monitor-fold"
      :open="settingsOpen"
      @toggle="settingsOpen = ($event.currentTarget as HTMLDetailsElement).open"
    >
      <summary>{{ uiText('采样与告警设置') }}</summary>
      <form class="monitor-settings" @submit.prevent="persist">
        <div class="settings-grid">
          <label class="field">
            {{ uiText('基础采样间隔') }}
            <select v-model.number="draft.interval" :disabled="enqueued || saving">
              <option v-for="v in intervalChoices" :key="v" :value="v">{{ v }} s</option>
            </select>
          </label>
          <label class="field">
            {{ uiText('明细采样间隔') }}
            <select v-model.number="draft.detailInterval" :disabled="enqueued || saving">
              <option v-for="v in detailChoices" :key="v" :value="v">{{ v }} s</option>
            </select>
          </label>
          <label class="field">
            {{ uiText('同时采样上限') }}
            <select v-model.number="draft.concurrency" :disabled="enqueued || saving">
              <option v-for="v in concurrencyChoices" :key="v" :value="v">{{ v }}</option>
            </select>
          </label>
          <label class="field">
            {{ uiText('告警冷却时间') }}
            <select v-model.number="draft.cooldown" :disabled="saving">
              <option v-for="v in cooldownChoices" :key="v" :value="v">{{ v }} s</option>
            </select>
          </label>
        </div>
        <p>{{ uiText('采样完成后等待设定间隔；慢连接和明细查询会延长实际刷新周期。') }}</p>
        <h4>{{ uiText('资源告警阈值') }}</h4>
        <div class="settings-grid thresholds">
          <label v-for="field in thresholdFields" :key="field.key" class="field">
            {{ uiText(field.title) }}
            <span v-if="field.unit">{{ field.unit }}</span>
            <input
              v-model.number="draft[field.key]"
              type="number"
              min="0"
              :max="thresholdLimits[field.key]"
              step="1"
              :aria-label="uiText(field.title)"
              :disabled="saving"
            />
          </label>
        </div>
        <p>{{ uiText('阈值设为 0 可关闭对应告警。服务和容器告警基于相邻有效明细的状态变化。') }}</p>
        <div class="monitor-toggles">
          <label class="check">
            <input v-model="draft.disconnectAlert" type="checkbox" :disabled="saving" />
            {{ uiText('连接断开告警') }}
          </label>
          <label class="check">
            <input v-model="draft.serviceAlert" type="checkbox" :disabled="saving" />
            {{ uiText('服务退出告警') }}
          </label>
          <label class="check">
            <input v-model="draft.containerAlert" type="checkbox" :disabled="saving" />
            {{ uiText('容器退出告警') }}
          </label>
          <label class="check">
            <input v-model="draft.desktopAlert" type="checkbox" :disabled="saving" />
            {{ uiText('Windows 监控通知') }}
          </label>
        </div>
        <div class="op-actions">
          <button class="primary" type="submit" :disabled="saving">
            {{ uiText('保存监控设置') }}
          </button>
          <small v-if="saveStatus" role="status">{{ uiText(saveStatus) }}</small>
        </div>
        <p v-if="saveError" role="alert" class="monitor-error">{{ uiText(saveError) }}</p>
      </form>
    </details>

    <section v-if="monitor.hosts.length" class="monitor-hosts">
      <h3>{{ uiText('主机资源总览') }}</h3>
      <div class="overview-scroll">
        <table class="overview-table">
          <thead>
            <tr>
              <th>{{ uiText('主机') }}</th>
              <th>{{ uiText('状态') }}</th>
              <th>{{ uiText('延迟') }}</th>
              <th>{{ uiText('负载') }}</th>
              <th>CPU</th>
              <th>{{ uiText('内存') }}</th>
              <th>Swap</th>
              <th>{{ uiText('磁盘') }}</th>
              <th>{{ uiText('磁盘 I/O') }}</th>
              <th>{{ uiText('网络') }}</th>
              <th>{{ uiText('采样时间') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="host in monitor.hosts"
              :key="host.id.connectionId"
              class="monitor-host-row"
              :data-state="host.state"
              :class="{ selected: monitor.activeHost === host.id.connectionId }"
            >
              <td>
                <button class="host-link" @click="monitor.activeHost = host.id.connectionId">
                  {{ host.name }}
                </button>
                <small class="host-endpoint" :title="host.address">{{ host.address }}</small>
              </td>
              <td>
                <span
                  :class="{
                    good: host.state === 'online' && monitor.running,
                    warning: host.state === 'error' || host.state === 'offline',
                  }"
                >
                  {{ uiText(hostStatus(host)) }}
                </span>
              </td>
              <td>{{ heartbeat(host.latest?.latency) }}</td>
              <td>{{ number(host.latest?.load) }}</td>
              <td class="cpu-value">{{ formatPercent(host.latest?.cpu) }}</td>
              <td>{{ formatPercent(host.latest?.memory) }}</td>
              <td>{{ formatPercent(host.latest?.swap) }}</td>
              <td>{{ formatPercent(host.latest?.disk) }}</td>
              <td>
                <small>R {{ formatRate(host.latest?.diskRead) }}</small>
                <small>W {{ formatRate(host.latest?.diskWrite) }}</small>
              </td>
              <td>
                <small>↓ {{ formatRate(host.latest?.netReceive) }}</small>
                <small>↑ {{ formatRate(host.latest?.netSend) }}</small>
              </td>
              <td>{{ host.sample ? time(host.sample.atMs) : '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <p v-else class="monitor-empty">
      <Activity :size="18" />
      {{ uiText('选择在线 SSH 标签并启动，查看多主机资源曲线和明细。') }}
    </p>

    <details
      class="monitor-fold monitor-alerts"
      :open="alertsOpen"
      @toggle="alertsOpen = ($event.currentTarget as HTMLDetailsElement).open"
    >
      <summary>
        <Bell :size="15" />
        {{ uiText('监控告警') }}
        <small>{{ monitor.alerts.length }}</small>
      </summary>
      <div class="op-row">
        <small class="grow">{{ uiText('当前窗口记录最近 200 条告警') }}</small>
        <button class="ghost" :disabled="!monitor.alerts.length" @click="monitor.clearAlerts">
          {{ uiText('清除告警记录') }}
        </button>
      </div>
      <div class="monitor-alert-list">
        <div v-for="alert in monitor.alerts" :key="alert.id" class="monitor-alert-row">
          <span class="warning"><Bell :size="13" /></span>
          <div class="grow min-w-0">
            <b>{{ alert.name }} · {{ uiText(alertNames[alert.kind]) }}</b>
            <small v-if="alert.subject || alertValue(alert)">
              {{ alert.subject }} {{ alertValue(alert) }}
            </small>
          </div>
          <small>{{ time(alert.time) }}</small>
        </div>
        <p v-if="!monitor.alerts.length">{{ uiText('暂无监控告警。') }}</p>
      </div>
    </details>

    <HostDetails v-if="monitor.current" :host="monitor.current" :running="monitor.running" />
  </div>
</template>

<style scoped>
.monitor-dashboard {
  --monitor-blue: light-dark(#296fb4, #85baff);
  --monitor-amber: light-dark(#9c641c, #efbf79);
  --monitor-purple: light-dark(#8955a0, #d69be9);
  display: grid;
  gap: 14px;
  min-width: 0;
}
.monitor-control,
.monitor-phase {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}
.monitor-control {
  justify-content: space-between;
}
.monitor-phase strong {
  font-size: 14px;
}
.phase-dot,
.online-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--soft);
  display: inline-block;
  flex: none;
}
.phase-dot.active,
.online-dot {
  background: var(--mint);
}
.phase-dot.paused {
  background: var(--monitor-amber);
}
.monitor-summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.monitor-summary > div {
  border: 1px solid var(--line);
  background: var(--sub);
  padding: 10px 12px;
  border-radius: 8px;
}
.monitor-summary small,
.monitor-summary b {
  display: block;
}
.monitor-summary b {
  font-size: 21px;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
.good {
  color: var(--mint);
}
.warning {
  color: var(--monitor-amber);
}
.monitor-error {
  color: light-dark(#a43b32, #ff9e94) !important;
}
.monitor-fold {
  border: 1px solid var(--line);
  background: var(--sub);
  border-radius: 8px;
  padding: 10px 12px;
  min-width: 0;
}
.monitor-fold summary {
  cursor: pointer;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 8px;
  list-style: none;
}
.monitor-fold summary::before {
  content: '›';
  font-size: 18px;
  line-height: 16px;
  color: var(--soft);
}
.monitor-fold[open] summary::before {
  transform: rotate(90deg);
}
.monitor-fold summary small {
  margin-left: auto;
}
.monitor-fold[open] summary {
  margin-bottom: 9px;
}
.target-actions {
  display: flex;
  gap: 7px;
  align-items: center;
  flex-wrap: wrap;
}
.target-search {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 140px;
}
.target-search input {
  min-width: 100px;
  width: 100%;
}
.monitor-target-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  max-height: 210px;
  overflow: auto;
  margin: 10px 0;
}
.monitor-target {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 7px 10px;
  cursor: pointer;
}
.monitor-target span:nth-child(2) {
  flex: 1;
}
.monitor-target b,
.monitor-target small {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.monitor-target:has(input:checked) {
  border-color: var(--mint);
}
.monitor-settings {
  display: grid;
  gap: 10px;
}
.settings-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
.settings-grid label {
  min-width: 0;
}
.settings-grid input,
.settings-grid select {
  width: 100%;
}
.thresholds label span {
  color: var(--soft);
}
.monitor-toggles {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
.monitor-hosts {
  min-width: 0;
  display: grid;
  gap: 8px;
}
.overview-scroll {
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 8px;
  max-height: 320px;
  max-width: 100%;
}
.overview-table {
  min-width: 100%;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
}
.overview-table th,
.overview-table td {
  text-align: left;
  white-space: nowrap;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
}
.overview-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  color: var(--soft);
  background: var(--sub);
  font-weight: 600;
}
.overview-table tr:last-child td {
  border-bottom: 0;
}
.overview-table tr.selected {
  background: light-dark(#e4f3ee, #16332f);
}
.overview-table td:first-child {
  min-width: 155px;
  max-width: 205px;
}
.overview-table small {
  display: block;
  font-size: 11px;
}
.host-link {
  color: var(--mint);
  font-weight: 650;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-height: 21px !important;
}
.host-endpoint {
  overflow: hidden;
  text-overflow: ellipsis;
}
.monitor-host-row[data-state='offline'],
.monitor-host-row[data-state='error'] {
  color: var(--soft);
}
.monitor-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 18px;
  border: 1px dashed var(--line);
  border-radius: 8px;
}
.monitor-alert-list {
  max-height: 190px;
  overflow: auto;
  display: grid;
  gap: 5px;
  margin-top: 8px;
}
.monitor-alert-row {
  display: flex;
  align-items: start;
  gap: 8px;
  padding: 8px;
  border-bottom: 1px solid var(--line);
}
.monitor-alert-row b,
.monitor-alert-row small {
  display: block;
  overflow-wrap: anywhere;
}
@media (max-width: 1000px) {
  .settings-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .monitor-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 700px) {
  .monitor-target-list {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
