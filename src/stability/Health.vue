<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { displayTabName } from '../sessions/navigation'
import { computed, onMounted, onBeforeUnmount, ref, shallowRef } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { TimingReport } from './inputTiming'
import StoragePanel from './StoragePanel.vue'
import type { Tab } from '../sessions/store'
import { fmt } from '../files/browser'
import type { Lag } from './lag'
import { terminalViewportStats } from './terminalViewport'
import { journalCacheStats } from '../terminal/journal'
import { isLocked } from './security'
import '../files/file-tools.css'
type Queues = {
  response?: TimingReport
  queued: number
  peak: number
  lines: number
  parse: number
  input: number
}
type Resource = {
  memory: number
  private_memory: number
  handles: number
  gdi: number
  user: number
  tasks: number
  registered: number
  inputs: number
  pending: number
  peak: number
  webview_memory: number
  webview_private: number
  webview_handles: number
  webview_processes: number
  webview_sampled: number
  webview_available: boolean
}
type TransferLoad = {
  active: number
  waiting: number
  window: number
  perSession: number
  peak: number
  idleChannels: number
  uploaded: number
  downloaded: number
  sessions: { connection: string; active: number; waiting: number; limit: number }[]
}
const props = defineProps<{
  active?: Tab
  tabs: Tab[]
  read: (id: string) => Queues | undefined
  events: Lag[]
}>()
const emit = defineEmits<{
  predict: [id: string]
  autoPredict: [id: string]
  close: []
  probe: []
  restored: []
}>()
const box = ref<HTMLDialogElement>(),
  state = ref<Resource>(),
  err = ref('')
const terminalStats = ref(terminalViewportStats())
const historyStats = ref(journalCacheStats())
const transfers = ref<TransferLoad>()
const rates = ref({ upload: 0, download: 0 })
const tabLimit = ref(100)
const visibleTabs = computed(() => props.tabs.slice(0, tabLimit.value))
const tabLoads = shallowRef(new Map<string, Queues>())
const transferSessions = computed(
  () => new Map((transfers.value?.sessions ?? []).map((entry) => [entry.connection, entry])),
)
const fileWaiting = computed(() =>
  props.tabs.reduce((sum, tab) => {
    const queue = tab.fileQueue
    return (
      sum +
      (queue?.counts?.waiting ?? queue?.rows.filter((row) => row.status === 'waiting').length ?? 0)
    )
  }, 0),
)
let previousTransfer: { uploaded: number; downloaded: number; at: number } | undefined
let timer: ReturnType<typeof setInterval> | undefined,
  polling = false,
  disposed = false
const timing = ref<TimingReport>()
const maxDelay = computed(() =>
  Math.max(
    1,
    Math.ceil(Math.max(0, ...(timing.value?.trend.map((sample) => sample.total) ?? [])) / 10) * 10,
  ),
)
const measures = [
  ['total', '按键至绘制'],
  ['first', '按键至返回'],
  ['parse', '排队与解析'],
  ['paint', '等待绘制'],
] as const
async function sample() {
  if (polling || disposed || isLocked.value || document.hidden) return
  polling = true
  try {
    const [resources, load] = await Promise.all([
      invoke<Resource>('resources'),
      invoke<TransferLoad>('transfer_load').catch(() => undefined),
    ])
    if (disposed || isLocked.value || document.hidden) return
    timing.value = props.active ? props.read(props.active.tabId)?.response : undefined
    state.value = resources
    tabLoads.value = new Map(
      visibleTabs.value.flatMap((tab) => {
        const load = props.read(tab.tabId)
        return load ? [[tab.tabId, load] as const] : []
      }),
    )
    transfers.value = load
    if (load) {
      const at = Date.now()
      if (previousTransfer && at > previousTransfer.at) {
        const elapsed = (at - previousTransfer.at) / 1000
        rates.value = {
          upload: Math.max(0, (load.uploaded - previousTransfer.uploaded) / elapsed),
          download: Math.max(0, (load.downloaded - previousTransfer.downloaded) / elapsed),
        }
      }
      previousTransfer = { uploaded: load.uploaded, downloaded: load.downloaded, at }
    }
    terminalStats.value = terminalViewportStats()
    historyStats.value = journalCacheStats()
    err.value = ''
  } catch {
    err.value = '暂时无法读取资源指标'
  } finally {
    polling = false
  }
}
function moreTabs() {
  tabLimit.value += 100
  void sample()
}
onMounted(() => {
  box.value?.showModal()
  void sample()
  timer = setInterval(sample, 1000)
})
onBeforeUnmount(() => {
  disposed = true
  clearInterval(timer)
})
</script>
<template>
  <dialog
    ref="box"
    :aria-label="uiText('稳定性诊断')"
    class="panel file-modal health"
    @cancel.prevent="emit('close')"
  >
    <header>
      <h2>{{ uiText('稳定性诊断') }}</h2>
      <span>{{ uiText('每秒更新 · 仅本机') }}</span>
      <button class="ghost" @click="emit('close')">{{ uiText('关闭诊断') }}</button>
    </header>
    <section class="stats" v-if="state">
      <div>
        {{ uiText('主进程工作集') }}
        <b>{{ fmt(state.memory) }}</b>
      </div>
      <div>
        {{ uiText('主进程专用提交') }}
        <b>{{ fmt(state.private_memory) }}</b>
      </div>
      <div>
        {{ uiText('WebView2 工作集合计') }}
        <b>{{ state.webview_available ? fmt(state.webview_memory) : '—' }}</b>
      </div>
      <div>
        {{ uiText('WebView2 专用提交') }}
        <b>{{ state.webview_available ? fmt(state.webview_private) : '—' }}</b>
      </div>
      <div>
        {{ uiText('WebView2 进程（已读取 / 发现）') }}
        <b>
          {{
            state.webview_available ? state.webview_sampled + ' / ' + state.webview_processes : '—'
          }}
        </b>
      </div>
      <div>
        {{ uiText('WebView2 句柄合计') }}
        <b>{{ state.webview_available ? state.webview_handles : '—' }}</b>
      </div>
      <div>
        {{ uiText('句柄') }}
        <b>{{ state.handles }}</b>
      </div>
      <div>
        GDI / USER
        <b>{{ state.gdi }} / {{ state.user }}</b>
      </div>
      <div>
        {{ uiText('活动任务') }}
        <b>{{ state.tasks }}</b>
      </div>
      <div>
        {{ uiText('注册连接') }}
        <b>{{ state.registered }}</b>
      </div>
      <div>
        {{ uiText('终端实例 / 尺寸观察') }}
        <b>{{ terminalStats.mounted }} / {{ terminalStats.observed }}</b>
      </div>
      <div>
        {{ uiText('历史缓存 / 使用中') }}
        <b>{{ historyStats.cached }} / {{ historyStats.held }}</b>
      </div>
      <div>
        {{ uiText('输入排队') }}
        <b>{{ state.inputs }} {{ uiText('条') }}</b>
      </div>
      <div>
        {{ uiText('未确认输出') }}
        <b>{{ fmt(state.pending) }}</b>
      </div>
      <div>
        {{ uiText('单路峰值') }}
        <b>{{ fmt(state.peak) }}</b>
      </div>
      <div>
        {{ uiText('文件排队') }}
        <b>{{ fileWaiting }} {{ uiText('项') }}</b>
      </div>
    </section>
    <section v-if="transfers" class="stats transfer-stats" :aria-label="uiText('文件传输负载')">
      <div data-transfer="active">
        {{ uiText('活动传输 / 窗口名额') }}
        <b>{{ transfers.active }} / {{ transfers.window }}</b>
      </div>
      <div data-transfer="waiting">
        {{ uiText('等待名额 / 尚未提交') }}
        <b>{{ transfers.waiting }} / {{ fileWaiting }}</b>
      </div>
      <div data-transfer="peak">
        {{ uiText('传输峰值 / 空闲通道') }}
        <b>{{ transfers.peak }} / {{ transfers.idleChannels }}</b>
      </div>
      <div data-transfer="rate">
        {{ uiText('上传 / 下载速度') }}
        <b>{{ fmt(Math.floor(rates.upload)) }}/s · {{ fmt(Math.floor(rates.download)) }}/s</b>
      </div>
    </section>
    <section class="response" v-if="active">
      <header>
        <h3>{{ uiText('输入响应 · 当前标签') }}</h3>
        <span v-if="timing">
          {{ uiText('最近') }} {{ timing.count }} {{ uiText('次 · 中位数 / P95') }}
        </span>
        <span v-if="active.target.type === 'ssh'">
          {{ uiText('SSH 心跳') }}
          {{
            active.missed
              ? uiText('超时')
              : active.ping == null
                ? uiText('待检测')
                : active.ping + ' ms'
          }}
        </span>
      </header>
      <div v-if="timing" class="stats">
        <div v-for="[key, title] in measures" :key="key">
          {{ uiMessage(title) }}
          <b :data-phase="key">{{ timing.median[key] }} / {{ timing.p95[key] }} ms</b>
        </div>
      </div>
      <p v-else>{{ uiText('在普通提示符后输入几个字母，再打开这里查看。') }}</p>
      <div v-if="timing" class="timing-trend">
        <div class="trend-heading">
          <span>{{ uiText('近期响应趋势') }}</span>
          <span data-extra="jitter">
            {{ uiText('首包抖动') }}
            {{ timing.jitter == null ? uiText('样本不足') : timing.jitter + ' ms' }}
          </span>
          <span data-extra="local">
            {{ uiText('本地') }} {{ timing.local.median }} / {{ timing.local.p95 }} ms
          </span>
        </div>
        <div
          class="trend-plot"
          role="img"
          :aria-label="uiText('最近 ') + timing.count + uiText(' 次响应的首包等待及本地处理时间')"
        >
          <div class="trend-scale">
            <span>{{ maxDelay }} ms</span>
            <span>0</span>
          </div>
          <div
            class="trend-bars"
            :style="{ gridTemplateColumns: 'repeat(' + timing.trend.length + ', minmax(0, 1fr))' }"
          >
            <div
              class="trend-sample"
              v-for="(sample, i) in timing.trend"
              :key="i"
              :title="
                uiText('第 ') +
                (i + 1) +
                uiText(' 次 · 首包 ') +
                sample.first +
                uiText(' ms · 本地 ') +
                sample.local +
                uiText(' ms · 合计 ') +
                sample.total +
                ' ms'
              "
            >
              <span
                class="trend-first"
                :style="{ height: (sample.first / maxDelay) * 100 + '%' }"
              />
              <span
                class="trend-local"
                :style="{ height: (sample.local / maxDelay) * 100 + '%' }"
              />
            </div>
          </div>
        </div>
        <div class="trend-legend">
          <span>
            <i class="trend-first" />
            {{ uiText('首包等待估计') }}
          </span>
          <span>
            <i class="trend-local" />
            {{ uiText('本地解析与绘制') }}
          </span>
          <span class="grow" />
          <span>{{ uiText('从早到晚 →') }}</span>
        </div>
      </div>
      <small>
        {{
          uiText(
            '按键后的首个小输出用于估算，可能包含后台输出。只保留最近 64 次的数值。抖动取相邻首包等待之差的绝对值平均数。心跳单独测量，绘制统计截至终端刷新。',
          )
        }}
      </small>
      <label v-if="active.target.type === 'ssh' && active.phase === 'online'" class="prediction">
        <input
          type="checkbox"
          :aria-label="uiText('本次连接启用预测回显')"
          :checked="!!active.predictInput"
          @change="emit('predict', active.connectionId)"
        />
        <span>
          {{ uiText('本次连接启用预测回显') }}
          <small>{{ uiText('· 单次连接') }}</small>
          <small>
            {{
              uiText(
                '提前显示常用命令、选项和部分服务名称。下划线表示未确认，实际回显和补全以服务器为准。输入敏感内容前请关闭。',
              )
            }}
          </small>
        </span>
      </label>
      <label
        v-if="active.predictInput && active.phase === 'online' && active.target.type === 'ssh'"
        class="prediction"
      >
        <input
          type="checkbox"
          :aria-label="uiText('根据延迟自动调整预测回显')"
          :checked="!!active.predictAuto"
          @change="emit('autoPredict', active.connectionId)"
        />
        <span>
          {{ uiText('根据延迟自动调整预测回显') }}
          <small v-if="active.predictAuto" data-prediction-state>
            {{ active.predicting ? uiText('· 已启用') : uiText('· 等待高延迟') }}
          </small>
          <small>
            {{
              uiText(
                '首次参考心跳，之后连续 2 次响应 ≥150 ms 启用，连续 3 次 ≤70 ms 暂停。取消此项恢复手动模式。',
              )
            }}
          </small>
        </span>
      </label>
    </section>
    <StoragePanel @restored="emit('restored')" />
    <p v-if="err" role="alert">{{ uiMessage(err) }}</p>
    <header>
      <h3>{{ uiText('会话负载') }}</h3>
      <button @click="emit('probe')" class="ghost">{{ uiText('立即检测心跳') }}</button>
    </header>
    <div class="sheet" v-if="state">
      <table>
        <thead>
          <tr>
            <th>{{ uiText('标签') }}</th>
            <th>{{ uiText('渲染') }}</th>
            <th>{{ uiText('输入') }}</th>
            <th>{{ uiText('输出积压') }}</th>
            <th>{{ uiText('最近解析') }}</th>
            <th>{{ uiText('滚动上限') }}</th>
            <th>{{ uiText('心跳') }}</th>
            <th>{{ uiText('传输 / 等待 / 上限') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(tab, i) in visibleTabs" :key="tab.connectionId">
            <td :title="displayTabName(tab)">{{ i + 1 }} · {{ displayTabName(tab) }}</td>
            <td>{{ tab.dormant ? uiText('离线') : tab.renderer || 'DOM' }}</td>
            <td>{{ fmt(tabLoads.get(tab.tabId)?.input || 0) }}</td>
            <td>{{ fmt(tabLoads.get(tab.tabId)?.queued || 0) }}</td>
            <td>{{ tabLoads.get(tab.tabId)?.parse ?? 0 }} ms</td>
            <td>{{ tabLoads.get(tab.tabId)?.lines ?? 0 }} {{ uiText('行') }}</td>
            <td>
              {{
                tab.phase !== 'online'
                  ? '—'
                  : tab.missed
                    ? uiText('超时')
                    : tab.ping == null
                      ? '—'
                      : tab.ping + ' ms'
              }}
            </td>
            <td>
              {{
                transferSessions.has(tab.connectionId)
                  ? `${transferSessions.get(tab.connectionId)!.active} / ${transferSessions.get(tab.connectionId)!.waiting} / ${transferSessions.get(tab.connectionId)!.limit}`
                  : '—'
              }}
            </td>
          </tr>
        </tbody>
      </table>
      <button v-if="tabs.length > tabLimit" class="ghost" @click="moreTabs">
        {{ uiText('显示更多会话') }} · {{ tabLimit }}/{{ tabs.length }}
      </button>
    </div>
    <h3>{{ uiText('界面延迟 · 最近 20 次') }}</h3>
    <p v-if="!events.length">{{ uiText('未检测到超过 250 ms 的界面调度延迟。') }}</p>
    <div class="events">
      <p v-for="e in events" :key="e.time">
        {{ new Date(e.time).toLocaleTimeString() }}　{{ e.ms }} ms　{{ e.tabs }}
        {{ uiText('个标签') }}
      </p>
    </div>
    <small>
      {{
        uiText(
          '主进程与可读取的本窗口 WebView2 子进程分开统计，工作集合计可能含共享页。诊断日志只记录事件类型、时间与数值。隐藏窗口和长时间休眠不计入界面延迟。',
        )
      }}
    </small>
  </dialog>
</template>
<style scoped>
.health.panel {
  width: 820px;
  gap: 12px;
}
header {
  display: flex;
  align-items: center;
  gap: 14px;
}
header h2,
h3 {
  flex: 1;
  color: light-dark(#225b83, #f1f7ff);
  font-weight: 600;
}
span,
small {
  color: light-dark(#33485d, #93a9c1);
}
.stats {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}
.stats div {
  background: light-dark(#f4f7fa, #101925);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 10px 12px;
  color: light-dark(#33485d, #acc3d8);
  font-size: 12px;
}
b {
  display: block;
  font-size: 17px;
  color: var(--mint);
  margin-top: 4px;
}
.timing-trend {
  background: light-dark(#f4f7fa, #101925);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 10px;
  margin: 8px 0;
}
.trend-heading,
.trend-legend {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px 18px;
  font-size: 12px;
  color: light-dark(#33485d, #b5c9dc);
}
.trend-heading > span:first-child {
  flex: 1;
  color: var(--mint);
  font-weight: 600;
}
.trend-plot {
  display: flex;
  height: 84px;
  margin: 9px 0 5px;
  gap: 10px;
}
.trend-scale {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-width: 62px;
  text-align: right;
  color: var(--soft);
  font-size: 10px;
}
.trend-bars {
  display: grid;
  gap: 2px;
  flex: 1;
  border-block: 1px solid light-dark(#c7d4e1, #2b3a4b);
  background: linear-gradient(
    transparent calc(50% - 1px),
    #2b3a4b 50%,
    transparent calc(50% + 1px)
  );
}
.trend-sample {
  display: flex;
  flex-direction: column-reverse;
  justify-content: flex-start;
  align-items: center;
  width: 100%;
  min-width: 0;
}
.trend-sample span {
  display: block;
  max-width: 24px;
  width: 100%;
}
.trend-first {
  background: #5e89bd;
}
.trend-local {
  background: var(--mint);
}
.trend-legend i {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 2px;
}
label.prediction {
  display: flex;
  flex-direction: row;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  background: light-dark(#f4f7fa, #101925);
  border: 1px solid var(--line);
  border-radius: 8px;
  cursor: pointer;
  margin-top: 8px;
}
.prediction span {
  font-size: 13px;
  color: var(--mint);
}
.prediction small:last-child {
  display: block;
  margin-top: 3px;
  color: light-dark(#33485d, #b6c9db);
}
.response header {
  margin-bottom: 8px;
}
.response .stats b {
  font-size: 14px;
  white-space: nowrap;
}
.response .stats div {
  padding: 7px 10px;
}
.response p {
  font-size: 13px;
  margin: 4px 0;
}
.sheet {
  overflow: auto;
  max-height: 30vh;
  flex-shrink: 0;
}
table {
  width: 100%;
  font-size: 12px;
  text-align: right;
  white-space: nowrap;
}
th,
td {
  border-bottom: 1px solid var(--line);
  padding: 8px;
}
th:first-child,
td:first-child {
  text-align: left;
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
}
th {
  background: light-dark(#e9f0f6, #1c2a3b);
  color: light-dark(#225b83, #becfe4);
  position: sticky;
  top: 0;
}
.events {
  max-height: 100px;
  overflow: auto;
}
</style>
