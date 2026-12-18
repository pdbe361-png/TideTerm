<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen, Package, RotateCcw, ShieldCheck } from 'lucide-vue-next'
import { uiText, uiMessage } from '../i18n'
import {
  maintenanceError,
  maintenanceLabels,
  signatureLabels,
  type MaintenanceRequest,
  type SignatureState,
} from './versionManagement'

type Installation = {
  currentVersion: string
  currentInstalled: boolean
  programDirectory: string
  installedVersion?: string
  installedDirectory?: string
  canUninstall: boolean
  portableData: boolean
  archives: { edition: string; directory: string }[]
}
type Preview = MaintenanceRequest & {
  name: string
  expectedHash?: string
  hashSource: 'provided' | 'manifest' | 'missing'
  sha256: string
  matched: boolean
  signature: { state: SignatureState; publisher?: string }
  canLaunch: boolean
}
const emit = defineEmits<{ execute: [plan: MaintenanceRequest]; lock: [busy: boolean] }>()
const props = defineProps<{ disabled?: boolean }>()
const status = ref<Installation>(),
  preview = ref<Preview>(),
  archive = ref(''),
  expected = ref(''),
  confirmed = ref(false),
  busy = ref(false),
  error = ref('')
const ready = computed(
  () =>
    !!preview.value?.canLaunch &&
    !!preview.value.expectedHash &&
    expected.value.trim().toLowerCase() === preview.value.expectedHash.toLowerCase() &&
    confirmed.value &&
    !busy.value &&
    !props.disabled,
)
const unavailable = computed(() => busy.value || props.disabled)
watch(expected, () => (confirmed.value = false))
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) {
      preview.value = undefined
      confirmed.value = false
    }
  },
)

async function perform(task: () => Promise<void>) {
  if (unavailable.value) return
  busy.value = true
  emit('lock', true)
  error.value = ''
  try {
    await task()
  } catch (reason) {
    error.value = maintenanceError(reason)
  } finally {
    busy.value = false
    emit('lock', false)
  }
}
function refresh() {
  void perform(async () => {
    status.value = await invoke<Installation>('maintenance_status')
    if (!status.value.archives.some((entry) => entry.directory === archive.value))
      archive.value = status.value.archives[0]?.directory ?? ''
  })
}
onMounted(refresh)
function select(options: { archive?: string; token?: string } = {}) {
  void perform(async () => {
    const result = await invoke<Preview | null>('maintenance_select_setup', {
      ...options,
      expected: options.token ? expected.value.trim() || null : null,
    })
    if (!result) return
    preview.value = result
    expected.value = result.expectedHash ?? ''
    confirmed.value = false
  })
}
function recheck() {
  if (preview.value) select({ token: preview.value.token })
}
function openDirectory() {
  void perform(() => invoke<void>('maintenance_open_directory'))
}
function uninstall() {
  void perform(async () => {
    const request = await invoke<MaintenanceRequest>('maintenance_prepare_uninstall')
    emit('execute', request)
  })
}
function execute() {
  if (ready.value && preview.value)
    emit('execute', {
      token: preview.value.token,
      action: preview.value.action,
      version: preview.value.version,
    })
}
</script>

<template>
  <section class="version-management" aria-labelledby="version-management-title">
    <div class="op-row">
      <h3 id="version-management-title" class="grow">{{ uiText('安装与版本管理') }}</h3>
      <button class="ghost" :disabled="unavailable" @click="refresh">
        <RotateCcw :size="14" />
        {{ uiText('刷新安装状态') }}
      </button>
    </div>
    <template v-if="status">
      <div class="installation-status">
        <div>
          <small>{{ uiText('当前运行方式') }}</small>
          <strong>
            {{ uiText(status.currentInstalled ? 'Windows 安装版' : '免安装程序') }}
            {{ status.currentVersion }}
          </strong>
        </div>
        <div>
          <small>{{ uiText('Windows 已安装版本') }}</small>
          <strong>
            {{ status.installedVersion || uiText('尚未安装') }}
          </strong>
        </div>
      </div>
      <p v-if="status.installedDirectory" class="version-path">{{ status.installedDirectory }}</p>
      <p v-else>
        {{
          uiText('当前 Windows 用户没有可用的安装记录。选择安装包即可通过 Windows 安装 TideTerm。')
        }}
      </p>
      <div class="op-actions">
        <button class="ghost" :disabled="unavailable" @click="openDirectory">
          <FolderOpen :size="15" />
          {{ uiText('打开程序目录') }}
        </button>
        <button class="ghost" :disabled="unavailable || !status.canUninstall" @click="uninstall">
          {{ uiText('卸载已安装版本') }}
        </button>
      </div>
      <p v-if="status.portableData">
        {{
          uiText(
            '当前使用独立便携数据。Windows 安装版默认使用用户配置，切换数据位置前可先备份当前配置。',
          )
        }}
      </p>
    </template>

    <div class="install-picker">
      <h4>{{ uiText('安装、升级与版本回退') }}</h4>
      <p>
        {{
          uiText(
            '选择本地 TideTerm 安装包。系统将读取版本信息，根据当前安装状态识别安装、升级、重装或回退。',
          )
        }}
      </p>
      <div v-if="status?.archives.length" class="archive-picker">
        <label class="field">
          {{ uiText('本地已归档版本') }}
          <select v-model="archive" :aria-label="uiText('本地已归档版本')" :disabled="unavailable">
            <option v-for="item in status.archives" :key="item.directory" :value="item.directory">
              {{ item.edition }}
            </option>
          </select>
        </label>
        <button class="ghost" :disabled="unavailable || !archive" @click="select({ archive })">
          {{ uiText('选择归档版本') }}
        </button>
      </div>
      <button class="ghost" :disabled="unavailable" @click="select()">
        <Package :size="16" />
        {{ uiText('选择本地安装包') }}
      </button>
    </div>

    <div v-if="preview" class="setup-preview">
      <div class="package-heading">
        <Package :size="19" />
        <div>
          <strong>{{ uiText(maintenanceLabels[preview.action]) }} {{ preview.version }}</strong>
          <small class="version-path">{{ preview.name }}</small>
        </div>
      </div>
      <label class="field">
        {{ uiText('预期 SHA-256') }}
        <input
          v-model.trim="expected"
          :placeholder="uiText('64 个十六进制字符')"
          :disabled="unavailable"
          maxlength="64"
          spellcheck="false"
        />
      </label>
      <small>
        {{
          uiText(
            preview.hashSource === 'manifest'
              ? '已读取同目录 SHA-256 清单，请核对其来源。'
              : preview.hashSource === 'provided'
                ? '正在使用手动提供的预期 SHA-256。'
                : '请输入可信发布渠道公布的 SHA-256，再重新校验。',
          )
        }}
      </small>
      <button
        class="ghost"
        :disabled="unavailable || !/^[0-9a-f]{64}$/i.test(expected)"
        @click="recheck"
      >
        {{ uiText('重新校验安装包') }}
      </button>
      <div role="status" class="verification-result">
        <strong :class="{ valid: preview.matched }">
          <ShieldCheck :size="16" />
          {{
            uiText(
              preview.matched
                ? 'SHA-256 一致'
                : preview.expectedHash
                  ? 'SHA-256 不一致'
                  : '等待预期 SHA-256',
            )
          }}
        </strong>
        <code>{{ preview.sha256 }}</code>
        <span>{{ uiText(signatureLabels[preview.signature.state]) }}</span>
        <span v-if="preview.signature.publisher">
          {{ uiText('签名发布者') }} {{ preview.signature.publisher }}
        </span>
      </div>
      <label v-if="preview.canLaunch" class="check trust-check">
        <input v-model="confirmed" type="checkbox" :disabled="unavailable" />
        {{ uiText('我已核对安装包及 SHA-256 来自可信的发布渠道。') }}
      </label>
      <button class="primary" :disabled="!ready" @click="execute">
        {{ uiText(maintenanceLabels[preview.action]) }}
      </button>
    </div>
    <p>
      {{
        uiText(
          '执行版本操作前将创建加密的本机配置快照，并确认退出当前窗口。卸载时可在 Windows 卸载程序中保留应用数据。',
        )
      }}
    </p>
    <p v-if="error" role="alert">{{ uiMessage(error) }}</p>
  </section>
</template>

<style scoped>
.version-management {
  display: grid;
  gap: 10px;
}
.version-management h3,
.version-management h4,
.version-management p {
  margin: 0;
}
.version-management h4 {
  color: inherit;
  font-size: 13px;
}
.installation-status {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 9px;
}
.installation-status > div,
.setup-preview {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--sub);
  padding: 12px;
}
.installation-status small,
.package-heading small {
  display: block;
  color: var(--soft);
  margin-bottom: 5px;
}
.installation-status strong {
  color: inherit;
}
.version-path,
.verification-result code {
  overflow-wrap: anywhere;
  word-break: break-word;
}
.install-picker,
.setup-preview,
.verification-result {
  display: grid;
  gap: 10px;
}
.install-picker > button,
.setup-preview > button {
  justify-self: start;
}
.archive-picker {
  display: flex;
  gap: 8px;
  align-items: flex-end;
  flex-wrap: wrap;
}
.archive-picker .field {
  min-width: 150px;
  flex: 1;
  max-width: 280px;
}
.package-heading {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  color: var(--mint);
}
.package-heading > div {
  min-width: 0;
}
.package-heading small {
  margin: 4px 0 0;
}
.verification-result {
  padding: 10px;
  border-radius: 6px;
  border: 1px solid var(--line);
  color: var(--soft);
}
.verification-result strong {
  display: flex;
  gap: 6px;
  align-items: center;
  color: light-dark(#a43b32, #ff9e94);
}
.verification-result strong.valid {
  color: var(--mint);
}
.trust-check {
  align-items: flex-start;
}
</style>
