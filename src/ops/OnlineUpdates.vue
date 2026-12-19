<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Channel, invoke } from '@tauri-apps/api/core'
import { CloudDownload, History, ShieldCheck } from 'lucide-vue-next'
import { uiText, uiMessage } from '../i18n'
import {
  maintenanceError,
  signatureLabels,
  type MaintenanceRequest,
  type SignatureState,
} from './versionManagement'

type Release = { version: string; notes: string; date?: string }
type Check = { baseline: string; available: boolean; release?: Release }
type HistoryPage = { baseline: string; releases: Release[]; more: boolean }
type Progress = {
  stage: 'manifest' | 'downloading' | 'verifying'
  received: number
  total?: number
}
type Preview = MaintenanceRequest & {
  name: string
  sha256: string
  signature: { state: SignatureState; publisher?: string }
  canLaunch: boolean
}

const props = defineProps<{ disabled?: boolean; portable?: boolean; autoCheck?: boolean }>()
const emit = defineEmits<{ execute: [plan: MaintenanceRequest]; lock: [busy: boolean] }>()
const check = ref<Check>()
const history = ref<HistoryPage>()
const page = ref(0)
const selected = ref('')
const selectedRelease = computed(() =>
  history.value?.releases.find((item) => item.version === selected.value),
)
const preview = ref<Preview>()
const progress = ref<Progress>()
const operation = ref('')
const downloadingVersion = ref('')
const cancelling = ref(false)
const busy = ref(false)
const error = ref('')
const status = ref('')
const unavailable = computed(() => busy.value || props.disabled)
let mounted = true

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) preview.value = undefined
  },
)

const labels: Record<string, string> = {
  network: '无法连接更新服务或下载中断，请重试。',
  format: '更新清单格式不正确，请稍后重试。',
  source: '更新地址与官方发布源不一致，已停止。',
  signature: '更新签名或签名版本验证失败，已停止。',
  unavailable: '所选版本没有可用的在线安装包。',
  direction: '安装状态或更新方向已变化，请重新检查版本。',
  stale: '安装状态或发布版本已变化，请重新检查版本。',
  large: '下载内容超过允许的大小，已停止。',
  busy: '已有更新下载任务正在运行。',
  cancelled: '下载已取消。',
}
const stages: Record<Progress['stage'], string> = {
  manifest: '正在获取版本清单',
  downloading: '正在下载安装包',
  verifying: '正在验证签名与版本',
}

function size(bytes: number) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MiB` : `${Math.ceil(bytes / 1024)} KiB`
}
const percentage = computed(() =>
  progress.value?.total
    ? Math.min(100, Math.floor((progress.value.received * 100) / progress.value.total))
    : undefined,
)

async function perform(task: () => Promise<void>) {
  if (unavailable.value) return
  busy.value = true
  emit('lock', true)
  error.value = status.value = ''
  try {
    await task()
  } catch (reason) {
    if (reason === 'cancelled') status.value = labels.cancelled
    else error.value = labels[String(reason)] ?? maintenanceError(reason)
  } finally {
    busy.value = false
    if (mounted) emit('lock', false)
  }
}

function checkLatest() {
  void perform(async () => {
    check.value = undefined
    preview.value = undefined
    status.value = '正在检查在线更新…'
    try {
      check.value = await invoke<Check>('online_check')
    } finally {
      status.value = ''
    }
  })
}
onMounted(() => {
  if (props.autoCheck) checkLatest()
})

function loadHistory(append = false) {
  void perform(async () => {
    preview.value = undefined
    if (!append) {
      page.value = 0
      history.value = undefined
      selected.value = ''
    }
    const next = page.value + 1
    const result = await invoke<HistoryPage>('online_history', { page: next })
    if (append && history.value && result.baseline === history.value.baseline) {
      const existing = new Set(history.value.releases.map((item) => item.version))
      result.releases = [
        ...history.value.releases,
        ...result.releases.filter((item) => !existing.has(item.version)),
      ]
      result.releases.sort((a, b) =>
        b.version.localeCompare(a.version, undefined, { numeric: true }),
      )
    }
    history.value = result
    page.value = next
    if (!result.releases.some((item) => item.version === selected.value))
      selected.value = result.releases[0]?.version ?? ''
  })
}

function download(version: string, rollback: boolean) {
  void perform(async () => {
    preview.value = undefined
    operation.value = crypto.randomUUID()
    downloadingVersion.value = version
    cancelling.value = false
    progress.value = { stage: 'manifest', received: 0 }
    const channel = new Channel<Progress>((value) => {
      if (mounted) progress.value = value
    })
    try {
      const result = await invoke<Preview>('online_download', {
        operation: operation.value,
        version,
        rollback,
        channel,
      })
      if (mounted) preview.value = result
    } finally {
      operation.value = ''
      cancelling.value = false
      progress.value = undefined
    }
  })
}

async function cancel() {
  if (!operation.value || cancelling.value) return
  cancelling.value = true
  try {
    if (!(await invoke<boolean>('online_cancel', { operation: operation.value })))
      cancelling.value = false
  } catch {
    cancelling.value = false
  }
}
function execute() {
  if (preview.value?.canLaunch && !unavailable.value) {
    const { token, action, version } = preview.value
    emit('execute', { token, action, version })
  }
}
onBeforeUnmount(() => {
  mounted = false
  if (operation.value) void invoke('online_cancel', { operation: operation.value }).catch(() => {})
})
</script>

<template>
  <section class="online-updates" aria-labelledby="online-title">
    <div class="op-row online-heading">
      <h3 id="online-title" class="grow">{{ uiText('在线更新与回退') }}</h3>
      <button class="ghost" :disabled="unavailable" @click="checkLatest">
        <CloudDownload :size="16" />
        {{ uiText('检查在线更新') }}
      </button>
    </div>
    <p>
      {{
        uiText(
          '从 TideTerm 的 GitHub Releases 获取已签名的 Windows 安装包。下载和验证完成后，再确认安装。',
        )
      }}
    </p>
    <div v-if="check" class="online-result">
      <strong role="status">
        {{
          check.available
            ? uiText('发现可用更新') + ' ' + check.release?.version
            : check.release
              ? uiText('暂无更新') + ' · ' + check.release.version
              : uiText('尚无可用的在线更新清单。')
        }}
      </strong>
      <small>{{ uiText('更新比较版本') }} {{ check.baseline }}</small>
      <pre v-if="check.release?.notes" class="release-notes">{{ check.release.notes }}</pre>
      <button
        v-if="check.available && check.release"
        class="primary"
        :disabled="unavailable"
        @click="download(check.release.version, false)"
      >
        {{ uiText('下载新版') }} {{ check.release.version }}
      </button>
    </div>
    <div class="op-actions">
      <button class="ghost" :disabled="unavailable" @click="loadHistory()">
        <History :size="16" />
        {{ uiText('查询历史版本') }}
      </button>
    </div>
    <div v-if="history" class="online-result">
      <small>{{ uiText('回退比较版本') }} {{ history.baseline }}</small>
      <template v-if="history.releases.length">
        <label class="field">
          {{ uiText('可回退的在线版本') }}
          <select
            v-model="selected"
            :disabled="unavailable"
            :aria-label="uiText('可回退的在线版本')"
          >
            <option v-for="item in history.releases" :key="item.version" :value="item.version">
              {{ item.version }}
            </option>
          </select>
        </label>
        <pre v-if="selectedRelease?.notes" class="release-notes">{{ selectedRelease.notes }}</pre>
        <button
          class="ghost"
          :disabled="unavailable || !selected"
          @click="download(selected, true)"
        >
          {{ uiText('下载回退版本') }} {{ selected }}
        </button>
      </template>
      <p v-else role="status">{{ uiText('暂无可回退的已签名历史版本。') }}</p>
      <button v-if="history.more" class="ghost" :disabled="unavailable" @click="loadHistory(true)">
        {{ uiText('加载更多历史版本') }}
      </button>
    </div>
    <div v-if="operation && progress" class="online-result online-download" role="status">
      <div class="op-row">
        <strong class="grow">
          {{ uiText(stages[progress.stage]) }} · {{ downloadingVersion }}
        </strong>
        <button class="ghost" :disabled="cancelling" @click="cancel">
          {{ uiText('取消下载') }}
        </button>
      </div>
      <progress :aria-label="uiText('在线下载进度')" :value="percentage" max="100" />
      <small>
        {{ size(progress.received) }}
        <template v-if="progress.total">/ {{ size(progress.total) }} · {{ percentage }}%</template>
      </small>
    </div>
    <div v-if="preview" class="online-result online-preview">
      <strong class="verified">
        <ShieldCheck :size="18" />
        {{ uiText('更新签名及版本验证通过') }} · {{ preview.version }}
      </strong>
      <small>{{ preview.name }}</small>
      <code>{{ preview.sha256 }}</code>
      <small>{{ uiText(signatureLabels[preview.signature.state]) }}</small>
      <p>
        {{ uiText('安装前将创建配置快照。你可以确认关闭当前会话或取消安装。') }}
        <template v-if="portable">
          {{ uiText('当前使用便携数据，在线安装使用 Windows 安装程序。便携配置保留在原目录。') }}
        </template>
      </p>
      <button class="primary" :disabled="unavailable || !preview.canLaunch" @click="execute">
        {{ uiText(preview.action === 'rollback' ? '确认在线回退' : '确认在线升级') }}
        {{ preview.version }}
      </button>
    </div>
    <p v-if="status" role="status">{{ uiMessage(status) }}</p>
    <p v-if="error" role="alert" class="online-error">{{ uiMessage(error) }}</p>
  </section>
</template>

<style scoped>
.online-updates {
  display: grid;
  gap: 12px;
}
.online-heading {
  justify-content: space-between;
  flex-wrap: wrap;
}
.online-result {
  display: grid;
  gap: 9px;
  border: 1px solid var(--line);
  background: var(--sub);
  border-radius: 8px;
  padding: 12px;
  min-width: 0;
}
.online-result button {
  justify-self: start;
}
.release-notes {
  margin: 0;
  padding: 8px;
  max-height: 136px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  color: var(--soft);
}
.online-download progress {
  width: 100%;
  height: 11px;
  accent-color: var(--mint);
}
.verified {
  color: var(--mint);
  display: flex;
  gap: 6px;
  align-items: center;
}
.online-preview code {
  overflow-wrap: anywhere;
  color: var(--soft);
}
.online-error {
  color: light-dark(#a43b32, #ff9e94);
}
</style>
