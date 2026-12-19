<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { uiText } from '../i18n'
import MonitorChart from './Chart.vue'
import { formatPercent, formatSize, partitionPercent, type Quality } from './model'
import type { Host } from './store'

const props = defineProps<{ host: Host; running: boolean }>()
const data = computed(() => props.host.sample?.data)
const inventory = computed(() => props.host.inventory?.data)
const children = [
  { id: 'processes', title: '进程' },
  { id: 'ports', title: '监听端口' },
  { id: 'containers', title: '容器资源' },
  { id: 'services', title: '服务状态' },
] as const
type Tab = (typeof children)[number]['id']
const tab = ref<Tab>('processes')
const query = ref('')
const sort = ref<'cpu' | 'memory'>('cpu')
watch(tab, () => {
  query.value = ''
})
const section = computed(() => inventory.value?.[tab.value])
const filtered = (values: unknown[]) =>
  values.join(' ').toLowerCase().includes(query.value.trim().toLowerCase())
const processes = computed(() =>
  [...(inventory.value?.processes.rows ?? [])]
    .filter((p) => filtered([p.pid, p.command, p.user, p.state]))
    .sort((a, b) =>
      sort.value === 'cpu' ? b.cpuPercent - a.cpuPercent : b.memoryPercent - a.memoryPercent,
    ),
)
const ports = computed(() =>
  (inventory.value?.ports.rows ?? []).filter((p) => filtered([p.protocol, p.address, p.state])),
)
const containers = computed(() =>
  (inventory.value?.containers.rows ?? []).filter((p) =>
    filtered([p.name, p.image, p.state, p.status]),
  ),
)
const services = computed(() =>
  (inventory.value?.services.rows ?? []).filter((p) =>
    filtered([p.unit, p.active, p.sub, p.description]),
  ),
)
const stats = computed(
  () => new Map((inventory.value?.containerStats.rows ?? []).map((row) => [row.id, row])),
)
const shownCount = computed(
  () =>
    ({
      processes: processes.value,
      ports: ports.value,
      containers: containers.value,
      services: services.value,
    })[tab.value].length,
)

function duration(seconds: number) {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return (days ? days + 'd ' : '') + hours + 'h ' + minutes + 'm'
}
const localTime = (value: number) => new Date(value).toLocaleTimeString()
const qualityLabel = (quality: Quality) =>
  uiText(
    quality === 'unavailable'
      ? '远端工具或数据不可用'
      : quality === 'partial'
        ? '部分数据，列表有上限或存在不可读取项'
        : '数据完整',
  )
</script>

<template>
  <section class="monitor-host-detail">
    <header class="detail-heading">
      <div class="grow min-w-0">
        <h3>{{ host.name }}</h3>
        <small class="host-address">{{ host.address }}</small>
      </div>
      <span v-if="host.sample" class="time-label">
        {{ uiText('上次采样') }} {{ localTime(host.sample.atMs) }}
      </span>
    </header>
    <p v-if="host.error" role="status" class="sample-warning">{{ uiText(host.error) }}</p>
    <p v-if="!host.sample" role="status">{{ uiText('等待该主机首次有效采样。') }}</p>
    <template v-else-if="data">
      <p v-if="!running || host.state !== 'online'" class="sample-warning">
        {{ uiText('当前显示上次成功采样的数据。') }}
      </p>
      <div class="host-facts">
        <div>
          <small>{{ uiText('操作系统') }}</small>
          <b>{{ data.os || '—' }}</b>
        </div>
        <div>
          <small>{{ uiText('内核版本') }}</small>
          <b>{{ data.kernel || '—' }}</b>
        </div>
        <div>
          <small>{{ uiText('运行时间') }}</small>
          <b>{{ duration(data.uptimeSeconds) }}</b>
        </div>
        <div>
          <small>{{ uiText('CPU 核心数') }}</small>
          <b>{{ data.cpuCores }}</b>
        </div>
        <div>
          <small>{{ uiText('负载 1 / 5 / 15 分钟') }}</small>
          <b>{{ data.load.map((v) => v.toFixed(2)).join(' / ') }}</b>
        </div>
        <div>
          <small>{{ uiText('运行 / 总任务') }}</small>
          <b>{{ data.runnable }} / {{ data.tasks }}</b>
        </div>
        <div>
          <small>{{ uiText('内存占用') }}</small>
          <b>
            {{ formatSize(data.memoryTotalKib - data.memoryAvailableKib) }} /
            {{ formatSize(data.memoryTotalKib) }}
          </b>
        </div>
        <div>
          <small>Swap</small>
          <b>
            {{
              data.swapTotalKib
                ? formatSize(data.swapTotalKib - data.swapFreeKib) +
                  ' / ' +
                  formatSize(data.swapTotalKib)
                : uiText('无 Swap')
            }}
          </b>
        </div>
        <div>
          <small>{{ uiText('采样耗时') }}</small>
          <b>{{ host.sample.elapsedMs }} ms</b>
        </div>
      </div>
      <div class="monitor-charts">
        <MonitorChart
          title="资源使用率"
          :points="host.history"
          mode="percent"
          :series="[
            { key: 'cpu', label: 'CPU', color: '--mint' },
            { key: 'memory', label: '内存', color: '--monitor-blue' },
            { key: 'swap', label: 'Swap', color: '--monitor-amber' },
            { key: 'disk', label: '磁盘最高占用', color: '--monitor-purple' },
          ]"
        />
        <MonitorChart
          title="磁盘 I/O"
          :points="host.history"
          mode="rate"
          :series="[
            { key: 'diskRead', label: '读', color: '--mint' },
            { key: 'diskWrite', label: '写', color: '--monitor-blue' },
          ]"
        />
        <MonitorChart
          title="网络流量"
          :points="host.history"
          mode="rate"
          :series="[
            { key: 'netReceive', label: '接收', color: '--mint' },
            { key: 'netSend', label: '发送', color: '--monitor-amber' },
          ]"
        />
        <MonitorChart
          title="SSH 心跳延迟"
          :points="host.history"
          mode="ms"
          :series="[{ key: 'latency', label: '延迟', color: '--monitor-blue' }]"
        />
        <MonitorChart
          title="系统负载"
          :points="host.history"
          mode="number"
          :series="[{ key: 'load', label: '1 分钟负载', color: '--mint' }]"
        />
      </div>
      <div class="op-row">
        <h4 class="grow">{{ uiText('本地磁盘分区') }}</h4>
        <small>{{ qualityLabel(data.partitions.quality) }}</small>
      </div>
      <div v-if="data.partitions.rows.length" class="monitor-table-scroll partition-scroll">
        <table class="monitor-table">
          <thead>
            <tr>
              <th>{{ uiText('挂载点') }}</th>
              <th>{{ uiText('设备') }}</th>
              <th>{{ uiText('已使用') }}</th>
              <th>{{ uiText('容量') }}</th>
              <th>{{ uiText('可用') }}</th>
              <th>{{ uiText('使用率') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in data.partitions.rows" :key="row.mount">
              <td>{{ row.mount }}</td>
              <td>{{ row.device }}</td>
              <td>{{ formatSize(row.usedKib) }}</td>
              <td>{{ formatSize(row.totalKib) }}</td>
              <td>{{ formatSize(row.availableKib) }}</td>
              <td class="usage-cell">
                <progress
                  v-if="partitionPercent(row) !== null"
                  :value="partitionPercent(row)!"
                  max="100"
                />
                {{ formatPercent(partitionPercent(row)) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else>{{ uiText('当前没有可读取的本地分区。') }}</p>
    </template>

    <div class="op-row detail-heading inventory-heading">
      <h4 class="grow">{{ uiText('主机明细') }}</h4>
      <small v-if="host.inventory">
        {{ uiText('上次明细') }} {{ localTime(host.inventory.atMs) }}
      </small>
    </div>
    <p v-if="host.detailError" role="status" class="sample-warning">
      {{ uiText(host.detailError) }}
    </p>
    <p v-if="!inventory">{{ uiText('等待明细采样。') }}</p>
    <template v-else>
      <div class="inventory-tabs" role="tablist" :aria-label="uiText('监控明细类型')">
        <button
          v-for="item in children"
          :key="item.id"
          role="tab"
          :aria-selected="tab === item.id"
          :class="{ selected: tab === item.id }"
          @click="tab = item.id"
        >
          {{ uiText(item.title) }}
        </button>
      </div>
      <div class="inventory-controls">
        <input
          v-model="query"
          class="grow"
          :aria-label="uiText('筛选监控明细')"
          :placeholder="uiText('筛选监控明细')"
        />
        <select v-if="tab === 'processes'" v-model="sort" :aria-label="uiText('进程排序')">
          <option value="cpu">{{ uiText('CPU 降序') }}</option>
          <option value="memory">{{ uiText('内存降序') }}</option>
        </select>
        <small>{{ shownCount }} / {{ section?.rows.length || 0 }}</small>
      </div>
      <small v-if="section">{{ qualityLabel(section.quality) }}</small>
      <small v-if="tab === 'containers'">
        {{ uiText('运行容器资源统计') }} · {{ qualityLabel(inventory.containerStats.quality) }}
      </small>
      <p v-if="!shownCount" role="status">{{ uiText('当前没有匹配的明细记录。') }}</p>
      <div v-else class="monitor-table-scroll inventory-scroll">
        <table v-if="tab === 'processes'" class="monitor-table process-table">
          <thead>
            <tr>
              <th>PID</th>
              <th>{{ uiText('进程名称') }}</th>
              <th>{{ uiText('用户') }}</th>
              <th>{{ uiText('状态') }}</th>
              <th>CPU %</th>
              <th>{{ uiText('内存 %') }}</th>
              <th>RSS</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in processes" :key="row.pid">
              <td>{{ row.pid }}</td>
              <td>{{ row.command }}</td>
              <td>{{ row.user }}</td>
              <td>{{ row.state }}</td>
              <td>{{ row.cpuPercent.toFixed(1) }}</td>
              <td>{{ row.memoryPercent.toFixed(1) }}</td>
              <td>{{ formatSize(row.rssKib) }}</td>
            </tr>
          </tbody>
        </table>
        <table v-else-if="tab === 'ports'" class="monitor-table port-table">
          <thead>
            <tr>
              <th>{{ uiText('协议') }}</th>
              <th>{{ uiText('本地监听地址') }}</th>
              <th>{{ uiText('状态') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in ports" :key="row.protocol + '|' + row.address + '|' + row.state">
              <td>{{ row.protocol }}</td>
              <td>{{ row.address }}</td>
              <td>{{ row.state }}</td>
            </tr>
          </tbody>
        </table>
        <table v-else-if="tab === 'containers'" class="monitor-table container-table">
          <thead>
            <tr>
              <th>{{ uiText('容器') }}</th>
              <th>{{ uiText('镜像') }}</th>
              <th>{{ uiText('状态') }}</th>
              <th>CPU</th>
              <th>{{ uiText('内存') }}</th>
              <th>{{ uiText('网络') }}</th>
              <th>{{ uiText('磁盘 I/O') }}</th>
              <th>PIDs</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in containers" :key="row.id">
              <td>
                <b>{{ row.name }}</b>
                <small class="row-note">{{ row.id.slice(0, 12) }}</small>
              </td>
              <td>{{ row.image }}</td>
              <td>
                {{ row.state }}
                <small class="row-note">{{ row.status }}</small>
              </td>
              <td>{{ stats.get(row.id)?.cpu ?? '—' }}</td>
              <td>
                {{ stats.get(row.id)?.memory ?? '—' }}
                <small v-if="stats.get(row.id)" class="row-note">
                  {{ stats.get(row.id)?.memoryPercent }}
                </small>
              </td>
              <td>{{ stats.get(row.id)?.network ?? '—' }}</td>
              <td>{{ stats.get(row.id)?.diskIo ?? '—' }}</td>
              <td>{{ stats.get(row.id)?.pids ?? '—' }}</td>
            </tr>
          </tbody>
        </table>
        <table v-else class="monitor-table service-table">
          <thead>
            <tr>
              <th>{{ uiText('服务名称') }}</th>
              <th>{{ uiText('加载状态') }}</th>
              <th>{{ uiText('活动状态') }}</th>
              <th>{{ uiText('子状态') }}</th>
              <th>{{ uiText('描述') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in services" :key="row.unit">
              <td>{{ row.unit }}</td>
              <td>{{ row.load }}</td>
              <td>{{ row.active }}</td>
              <td>{{ row.sub }}</td>
              <td>{{ row.description }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<style scoped>
.monitor-host-detail {
  display: grid;
  gap: 12px;
  min-width: 0;
  border-top: 1px solid var(--line);
  padding-top: 15px;
}
.detail-heading {
  display: flex;
  gap: 10px;
  align-items: start;
  justify-content: space-between;
  flex-wrap: wrap;
}
.detail-heading h3,
.detail-heading h4 {
  margin: 0;
  font-weight: 650;
}
.host-address {
  display: block;
  overflow-wrap: anywhere;
  margin-top: 4px;
}
.time-label {
  white-space: nowrap;
}
.host-facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.host-facts div {
  padding: 9px 10px;
  border: 1px solid var(--line);
  background: var(--sub);
  border-radius: 7px;
  min-width: 0;
}
.host-facts small,
.host-facts b {
  display: block;
  overflow-wrap: anywhere;
}
.host-facts b {
  margin-top: 4px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.monitor-charts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 9px;
}
.monitor-charts .monitor-chart:last-child {
  grid-column: 1/-1;
}
.sample-warning {
  color: light-dark(#a35323, #efc388) !important;
}
.inventory-heading {
  margin-top: 7px;
}
.inventory-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.inventory-tabs button {
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 5px 12px;
}
.inventory-tabs button.selected {
  color: var(--mint);
  border-color: var(--mint);
  background: var(--sub);
}
.inventory-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.monitor-table-scroll {
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 7px;
  max-width: 100%;
}
.partition-scroll {
  max-height: 240px;
}
.inventory-scroll {
  max-height: 340px;
}
.monitor-table {
  border-collapse: collapse;
  min-width: 100%;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.monitor-table th,
.monitor-table td {
  padding: 8px 10px;
  text-align: left;
  white-space: nowrap;
  border-bottom: 1px solid var(--line);
}
.monitor-table th {
  position: sticky;
  top: 0;
  background: var(--sub);
  font-weight: 600;
  color: var(--soft);
  z-index: 1;
}
.monitor-table tr:last-child td {
  border-bottom: 0;
}
.usage-cell {
  display: flex;
  gap: 6px;
  align-items: center;
}
.usage-cell progress {
  width: 70px;
  height: 6px;
  accent-color: var(--mint);
}
.row-note {
  display: block;
  margin-top: 2px;
  font-size: 11px;
}
@media (max-width: 900px) {
  .host-facts {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .monitor-charts {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 590px) {
  .host-facts {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
