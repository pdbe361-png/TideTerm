<script setup lang="ts">
import { uiText } from '../i18n'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { Cable, Plus, X } from 'lucide-vue-next'
import { isReadOnly } from '../ipc'
import type { Tab } from '../sessions/store'
import {
  modeLabels,
  traffic,
  tunnelError,
  type TunnelInfo,
  type TunnelMode,
  type TunnelSpec,
  type TunnelTemplate,
} from './tunnelModel'

const props = defineProps<{ tab: Tab }>()
const emit = defineEmits<{ close: [] }>()
const id = { tabId: props.tab.tabId, connectionId: props.tab.connectionId }
const mode = ref<TunnelMode>('local')
const local = ref(0),
  host = ref('127.0.0.1'),
  port = ref<number>()
const error = ref(''),
  busy = ref(false)
const templates = ref<TunnelTemplate[]>([])
const selected = ref(''),
  templateName = ref(''),
  autoRestore = ref(false)
const saved = computed(() => !props.tab.temporary)
const readOnly = computed(() => isReadOnly(props.tab.target))
const spec = computed<TunnelSpec>(() => ({
  mode: mode.value,
  listenPort: Number(local.value),
  targetHost: mode.value === 'dynamic' ? '' : host.value.trim(),
  targetPort: mode.value === 'dynamic' ? 0 : Number(port.value || 0),
}))
const valid = computed(
  () =>
    Number.isInteger(spec.value.listenPort) &&
    spec.value.listenPort >= 0 &&
    spec.value.listenPort <= 65535 &&
    (mode.value === 'dynamic' ||
      (!!spec.value.targetHost && spec.value.targetPort > 0 && spec.value.targetPort <= 65535)),
)
const template = computed(() => templates.value.find((t) => t.id === selected.value))
const needsTemplate = computed(() => autoRestore.value && !template.value)
const dirty = computed(
  () =>
    !!template.value &&
    (JSON.stringify(template.value.spec) !== JSON.stringify(spec.value) ||
      templateName.value !== template.value.name ||
      autoRestore.value !== template.value.autoRestore),
)
const current = () => props.tab.connectionId === id.connectionId && props.tab.phase === 'online'
let revision = 0
let disposed = false
let timer: ReturnType<typeof setInterval> | undefined

function choose() {
  const value = template.value
  if (!value) {
    templateName.value = ''
    autoRestore.value = false
    return
  }
  mode.value = value.spec.mode
  local.value = value.spec.listenPort
  host.value = value.spec.targetHost || '127.0.0.1'
  port.value = value.spec.targetPort || undefined
  templateName.value = value.name
  autoRestore.value = value.autoRestore
}
async function refresh() {
  const token = ++revision
  const rows = await invoke<TunnelInfo[]>('tunnel_list', { id })
  if (current() && token === revision) props.tab.tunnels = rows
}
async function loadTemplates() {
  if (saved.value) templates.value = await invoke<TunnelTemplate[]>('tunnel_templates', { id })
}
async function action(run: () => Promise<void>) {
  if (busy.value || !current() || readOnly.value) return
  error.value = ''
  busy.value = true
  revision++
  try {
    await run()
    if (current()) await refresh()
  } catch (e) {
    if (current()) error.value = tunnelError(e)
  } finally {
    busy.value = false
  }
}
async function start() {
  if (!valid.value || dirty.value || needsTemplate.value || props.tab.tunnelRecovery?.running)
    return
  await action(async () => {
    const reference = template.value ? { id: template.value.id, rev: template.value.rev } : null
    const row = await invoke<TunnelInfo>('tunnel_start', {
      id,
      spec: reference ? null : spec.value,
      template: reference,
    })
    if (current()) props.tab.tunnels = [...(props.tab.tunnels ?? []), row]
  })
}
async function stop(tunnel: string) {
  await action(async () => {
    await invoke('tunnel_stop', { id, tunnel })
    if (current()) props.tab.tunnels = props.tab.tunnels?.filter((r) => r.id !== tunnel)
  })
}
async function save() {
  if (!valid.value || !templateName.value.trim()) return
  await action(async () => {
    const row = await invoke<TunnelTemplate>('tunnel_template_save', {
      id,
      template: {
        id: template.value?.id ?? crypto.randomUUID(),
        rev: template.value?.rev ?? 0,
        name: templateName.value.trim(),
        spec: spec.value,
        autoRestore: autoRestore.value,
      },
    })
    await loadTemplates()
    selected.value = row.id
    choose()
  })
}
async function remove() {
  if (!template.value) return
  await action(async () => {
    const value = template.value!
    await invoke('tunnel_template_remove', { id, reference: { id: value.id, rev: value.rev } })
    selected.value = ''
    choose()
    await loadTemplates()
  })
}

onMounted(async () => {
  try {
    await refresh()
    await loadTemplates()
  } catch (e) {
    if (current()) error.value = tunnelError(e)
  }
  if (current() && !disposed)
    timer = setInterval(() => {
      if (!busy.value && current()) void refresh().catch(() => {})
    }, 1000)
})
onUnmounted(() => {
  disposed = true
  if (timer) clearInterval(timer)
})
</script>
<template>
  <div class="veil" @keydown.esc="emit('close')">
    <form class="panel tunnel-panel" @submit.prevent="start">
      <div class="flex items-center justify-between">
        <h2 class="flex items-center gap-2">
          <Cable :size="18" />
          {{ uiText('SSH 隧道') }}
        </h2>
        <button
          type="button"
          class="icon"
          :aria-label="uiText('关闭隧道窗口')"
          @click="emit('close')"
        >
          <X />
        </button>
      </div>
      <p v-if="tab.target.type === 'ssh'" class="truncate">
        {{ uiText('经') }} {{ tab.target.profile.user }}@{{ tab.target.profile.host }}:{{
          tab.target.profile.port
        }}
        <span class="float-right">{{ tab.tunnels?.length ?? 0 }} / 16 {{ uiText('条隧道') }}</span>
      </p>
      <div v-if="tab.tunnelRecovery" class="recovery-note">
        <p v-if="tab.tunnelRecovery.running">{{ uiText('隧道恢复中') }}</p>
        <p v-else-if="tab.tunnelRecovery.restored">
          {{ uiText('已恢复隧道') }} {{ tab.tunnelRecovery.restored }}
        </p>
        <p
          v-for="(result, index) in tab.tunnelRecovery.failures"
          :key="index"
          class="text-amber-300"
        >
          {{ uiText('恢复失败') }} · {{ result.port }} · {{ tunnelError(result.code) }}
        </p>
      </div>
      <div v-if="tab.tunnels?.length" class="tunnel-list">
        <div v-for="row in tab.tunnels" :key="row.id" class="tunnel-row" data-testid="tunnel-row">
          <div class="flex gap-2 items-center">
            <i class="dot" :class="row.status === 'listening' ? 'online' : 'offline'"></i>
            <strong>{{ row.name || uiText(modeLabels[row.spec.mode]) }}</strong>
            <small class="muted grow">
              {{ uiText(row.status === 'listening' ? '正在监听' : '已停止') }}
              <span v-if="row.restore">· {{ uiText('断线恢复') }}</span>
            </small>
            <button type="button" class="ghost" :disabled="busy || readOnly" @click="stop(row.id)">
              {{ uiText('停止隧道') }}
            </button>
          </div>
          <div class="tunnel-endpoint">
            {{ uiText(row.spec.mode === 'remote' ? '远程监听' : '本机监听') }}
            <strong data-testid="listener">127.0.0.1:{{ row.boundPort }}</strong>
            <template v-if="row.spec.mode !== 'dynamic'">
              → {{ row.spec.targetHost }}:{{ row.spec.targetPort }}
            </template>
            <template v-else>→ SOCKS5</template>
          </div>
          <div class="tunnel-stats muted">
            <span>{{ uiText('连接数') }} {{ row.clients }}</span>
            <span>{{ uiText('发往目标') }} {{ traffic(row.sent) }}</span>
            <span>{{ uiText('返回流量') }} {{ traffic(row.received) }}</span>
            <span>{{ uiText('失败') }} {{ row.failures }}</span>
          </div>
          <small v-if="row.lastError" class="text-amber-300">
            {{ tunnelError(row.lastError) }}
          </small>
        </div>
      </div>
      <div class="tunnel-form">
        <label v-if="saved">
          {{ uiText('隧道模板') }}
          <select
            v-model="selected"
            :aria-label="uiText('隧道模板')"
            :disabled="busy || readOnly"
            @change="choose"
          >
            <option value="">{{ uiText('临时隧道') }}</option>
            <option v-for="t in templates" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
        </label>
        <div class="grid grid-cols-[1fr_160px] gap-3">
          <label>
            {{ uiText('转发类型') }}
            <select v-model="mode" :aria-label="uiText('转发类型')" :disabled="busy || readOnly">
              <option v-for="(label, key) in modeLabels" :key="key" :value="key">
                {{ uiText(label) }}
              </option>
            </select>
          </label>
          <label>
            {{ uiText(mode === 'remote' ? '远程端口（0 自动分配）' : '本地端口（0 自动分配）') }}
            <input
              v-model.number="local"
              :aria-label="uiText(mode === 'remote' ? '远程端口' : '本地端口')"
              required
              type="number"
              min="0"
              max="65535"
              :disabled="busy || readOnly"
            />
          </label>
        </div>
        <div v-if="mode !== 'dynamic'" class="grid grid-cols-[1fr_160px] gap-3">
          <label>
            {{ uiText('目标主机') }}
            <input v-model.trim="host" required maxlength="255" :disabled="busy || readOnly" />
          </label>
          <label>
            {{ uiText('目标端口') }}
            <input
              v-model.number="port"
              type="number"
              min="1"
              max="65535"
              required
              :disabled="busy || readOnly"
            />
          </label>
        </div>
        <p v-if="mode === 'local'">
          {{ uiText('仅在本机 127.0.0.1 监听，由 SSH 服务器连接目标。') }}
        </p>
        <p v-else-if="mode === 'remote'">
          {{
            uiText('请求 SSH 服务器监听 127.0.0.1，从本机连接目标。仅接收来自远端回环地址的连接。')
          }}
        </p>
        <p v-else>
          {{ uiText('本机 SOCKS5 回环监听，按应用请求经 SSH 访问 TCP 目标，支持远端域名解析。') }}
        </p>
        <p>{{ uiText('同一回环地址上的其他进程可以访问监听端口。') }}</p>
        <div v-if="saved && !readOnly" class="template-tools">
          <label class="grow">
            {{ uiText('模板名称') }}
            <input v-model.trim="templateName" maxlength="80" :disabled="busy" />
          </label>
          <button
            type="button"
            class="ghost"
            :disabled="busy || !valid || !templateName.trim()"
            @click="save"
          >
            {{ uiText(template ? '更新模板' : '保存为模板') }}
          </button>
          <button v-if="template" type="button" class="ghost" :disabled="busy" @click="remove">
            {{ uiText('删除模板') }}
          </button>
        </div>
        <div v-if="saved && !readOnly" class="recovery-option">
          <label class="check">
            <input v-model="autoRestore" type="checkbox" :disabled="busy" />
            {{ uiText('断线重连后恢复此模板的运行隧道') }}
          </label>
          <p>
            {{
              uiText(
                '重新认证及全线路身份核对通过后，复用原监听端口。模板发生变化或原端口被占用时报告失败。',
              )
            }}
          </p>
        </div>
        <p v-if="needsTemplate" class="text-amber-300">
          {{ uiText('开启断线恢复需先保存模板。') }}
        </p>
        <p v-if="dirty" class="text-amber-300">
          {{ uiText('请先保存已修改的模板，或切换到临时隧道。') }}
        </p>
      </div>
      <p v-if="error" role="alert" class="text-amber-300">{{ error }}</p>
      <div class="actions">
        <button type="button" class="ghost" @click="emit('close')">{{ uiText('关闭窗口') }}</button>
        <button
          class="primary flex items-center gap-2"
          :disabled="
            busy || readOnly || !valid || dirty || needsTemplate || tab.tunnelRecovery?.running
          "
        >
          <Plus :size="15" />
          {{ uiText('启动隧道') }}
        </button>
      </div>
    </form>
  </div>
</template>
<style scoped>
.recovery-note {
  padding: 8px 10px;
  border: 1px solid light-dark(#c7d4e1, #35465b);
  border-radius: 6px;
}
.recovery-option {
  display: grid;
  gap: 4px;
}
.tunnel-panel {
  width: min(650px, 94%);
  gap: 12px;
}
.tunnel-list {
  display: grid;
  gap: 8px;
  max-height: 36vh;
  overflow: auto;
}
.tunnel-row {
  border: 1px solid light-dark(#c7d4e1, #35465b);
  border-radius: 7px;
  padding: 10px 12px;
  display: grid;
  gap: 8px;
}
.tunnel-row .ghost,
.template-tools .ghost {
  font-size: 12px;
  padding: 6px 10px;
  align-self: end;
}
.tunnel-endpoint {
  font-family: var(--terminal-font, monospace);
  overflow-wrap: anywhere;
}
.tunnel-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  font-size: 12px;
}
.tunnel-form {
  display: grid;
  gap: 10px;
}
.template-tools {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.template-tools label {
  min-width: 150px;
}
</style>
