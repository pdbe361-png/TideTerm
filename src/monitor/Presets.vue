<script setup lang="ts">
import { profileBlocked } from '../ipc'
import { computed, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { useSessions, uid } from '../sessions/store'
import { identity } from '../sessions/catalog'
import { message } from '../ops/store'
import type { Profile } from '../ipc'
import { useMonitor } from './store'
import { validMonitorSettings, type MonitorSettings } from './model'

type Preset = {
  id: string
  rev: number
  name: string
  members: string[]
  settings: MonitorSettings
}
type Webhook = { configured: boolean; enabled: boolean }
const props = defineProps<{ draft: MonitorSettings; disabled: boolean }>()
const emit = defineEmits<{ load: [settings: MonitorSettings]; connect: [] }>()
const sessions = useSessions(),
  monitor = useMonitor()
const items = ref<Preset[]>([]),
  selected = ref(''),
  name = ref(''),
  error = ref(''),
  status = ref(''),
  busy = ref(false)
const opened = ref(false),
  webhook = ref<Webhook>(),
  url = ref(''),
  webhookEnabled = ref(false)
const current = computed(() => items.value.find((item) => item.id === selected.value))
function matches(profile: Profile) {
  return monitor.live.find(
    (tab) =>
      tab.target.type === 'ssh' &&
      !tab.temporary &&
      !tab.masked &&
      !profileBlocked(profile) &&
      identity(tab.target.profile) === identity(profile) &&
      tab.target.profile.id === profile.id &&
      tab.target.profile.auth === profile.auth &&
      tab.target.profile.keyPath === profile.keyPath,
  )
}
const chosen = computed(() => [
  ...new Set(
    monitor.chosen.flatMap((tab) =>
      tab.target.type === 'ssh' &&
      !tab.temporary &&
      sessions.profiles.some(
        (p) => p.id === (tab.target.type === 'ssh' ? tab.target.profile.id : ''),
      )
        ? [tab.target.profile.id]
        : [],
    ),
  ),
])
const members = computed(() =>
  (current.value?.members ?? []).flatMap((id) => sessions.profiles.find((p) => p.id === id) ?? []),
)
const missing = computed(() => members.value.filter((p) => !matches(p)))
const removed = computed(() => (current.value?.members.length ?? 0) - members.value.length)
async function refresh() {
  items.value = await invoke<Preset[]>('monitor_presets')
  webhook.value = await invoke<Webhook>('monitor_webhook_config', {
    enabled: null,
    url: null,
    clear: null,
  })
  webhookEnabled.value = webhook.value.enabled
}
async function toggle(event: Event) {
  opened.value = (event.currentTarget as HTMLDetailsElement).open
  if (opened.value) {
    try {
      await refresh()
    } catch (reason) {
      error.value = message(reason)
    }
  }
}
function load() {
  if (!current.value || props.disabled) return
  name.value = current.value.name
  monitor.choose(members.value.flatMap((profile) => matches(profile)?.connectionId ?? []))
  emit('load', { ...current.value.settings })
  status.value = '监控策略已载入，请确认目标后启动。'
  error.value = ''
}
async function save(asNew: boolean) {
  if (
    busy.value ||
    props.disabled ||
    !name.value.trim() ||
    !chosen.value.length ||
    !validMonitorSettings(props.draft)
  )
    return
  busy.value = true
  error.value = status.value = ''
  const prior = asNew ? undefined : current.value
  try {
    const preset = await invoke<Preset>('monitor_preset_put', {
      preset: {
        id: prior?.id ?? uid(),
        rev: prior?.rev ?? 0,
        name: name.value.trim(),
        members: chosen.value,
        settings: { ...props.draft },
      },
    })
    items.value = await invoke<Preset[]>('monitor_presets')
    selected.value = preset.id
    status.value = '监控策略已保存。'
  } catch (reason) {
    error.value = message(reason)
  } finally {
    busy.value = false
  }
}
async function remove() {
  if (!current.value || busy.value || props.disabled) return
  busy.value = true
  try {
    await invoke('monitor_preset_delete', { id: current.value.id, rev: current.value.rev })
    selected.value = name.value = ''
    items.value = await invoke<Preset[]>('monitor_presets')
    status.value = '监控策略已删除。'
  } catch (reason) {
    error.value = message(reason)
  } finally {
    busy.value = false
  }
}
function connectMissing() {
  if (props.disabled) return
  for (const profile of missing.value) {
    const connecting = sessions.tabs.some(
      (tab) =>
        tab.target.type === 'ssh' &&
        identity(tab.target.profile) === identity(profile) &&
        !tab.dormant &&
        tab.phase !== 'offline',
    )
    if (
      !profileBlocked(profile) &&
      profile.user &&
      (profile.auth !== 'key' || profile.keyPath) &&
      !connecting
    )
      sessions.open({ type: 'ssh', profile }, profile.name)
  }
  emit('connect')
}
async function configure(clear = false) {
  busy.value = true
  error.value = status.value = ''
  try {
    webhook.value = await invoke<Webhook>('monitor_webhook_config', {
      enabled: clear ? false : webhookEnabled.value,
      url: clear ? null : url.value.trim() || null,
      clear,
    })
    webhookEnabled.value = webhook.value.enabled
    url.value = ''
    status.value = '通知设置已保存。'
  } catch (reason) {
    error.value = message(reason)
  } finally {
    busy.value = false
  }
}
async function test() {
  busy.value = true
  error.value = status.value = ''
  try {
    await invoke('monitor_webhook_test')
    status.value = 'Webhook 测试通知已送达。'
  } catch {
    error.value = 'Webhook 测试失败，请核对地址和网络。'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <details class="monitor-presets" @toggle="toggle">
    <summary>{{ uiText('监控策略与通知') }}</summary>
    <div v-if="opened" class="preset-body">
      <div class="preset-row">
        <select
          v-model="selected"
          :disabled="disabled || busy"
          :aria-label="uiText('已保存监控策略')"
          @change="load"
        >
          <option value="">{{ uiText('新建监控策略') }}</option>
          <option v-for="item in items" :key="item.id" :value="item.id">{{ item.name }}</option>
        </select>
        <input
          v-model="name"
          :disabled="disabled || busy"
          :aria-label="uiText('监控策略名称')"
          :placeholder="uiText('监控策略名称')"
          maxlength="80"
        />
        <button :disabled="disabled || busy || !chosen.length || !name.trim()" @click="save(false)">
          {{ uiText('保存监控策略') }}
        </button>
        <button
          v-if="current"
          :disabled="disabled || busy || !chosen.length || !name.trim()"
          @click="save(true)"
        >
          {{ uiText('另存为监控策略') }}
        </button>
        <button v-if="current" :disabled="disabled || busy" @click="remove">
          {{ uiText('删除监控策略') }}
        </button>
      </div>
      <small>
        {{
          uiText('保存当前选中的已保存会话与采样告警参数。加载策略会选择在线连接，确认后手动启动。')
        }}
        {{ chosen.length }} / 50
      </small>
      <div v-if="current && (missing.length || removed)" class="preset-row">
        <span>
          {{ uiText('未连接或已变化') }} {{ missing.length }} · {{ uiText('已删除会话') }}
          {{ removed }}
        </span>
        <button v-if="missing.length" :disabled="disabled || busy" @click="connectMissing">
          {{ uiText('连接策略中的会话') }}
        </button>
        <button :disabled="disabled || busy" @click="load">{{ uiText('重新匹配在线连接') }}</button>
      </div>
      <div class="notification-settings">
        <h3>Webhook</h3>
        <small>
          {{ uiText('启用后告警会发送到指定 HTTPS 地址，包含会话名称和告警指标。默认关闭。') }}
        </small>
        <div class="preset-row">
          <label>
            <input type="checkbox" v-model="webhookEnabled" :disabled="busy" />
            {{ uiText('启用 Webhook 告警') }}
          </label>
          <input
            type="password"
            v-model="url"
            :disabled="busy"
            :aria-label="uiText('Webhook 地址')"
            :placeholder="webhook?.configured ? uiText('地址已配置，留空保留') : 'https://'"
            maxlength="2048"
            autocomplete="off"
          />
          <button
            :disabled="busy || (webhookEnabled && !url.trim() && !webhook?.configured)"
            @click="configure()"
          >
            {{ uiText('保存通知设置') }}
          </button>
          <button :disabled="busy || !webhook?.enabled" @click="test">
            {{ uiText('发送测试通知') }}
          </button>
          <button v-if="webhook?.configured" :disabled="busy" @click="configure(true)">
            {{ uiText('移除通知地址') }}
          </button>
        </div>
      </div>
      <p v-if="error" role="alert">{{ uiText(error) }}</p>
      <p v-if="status" role="status">{{ uiText(status) }}</p>
    </div>
  </details>
</template>

<style scoped>
.monitor-presets {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--sub);
}
.monitor-presets summary {
  cursor: pointer;
  font-weight: 600;
  padding: 12px;
}
.preset-body {
  display: grid;
  gap: 10px;
  padding: 0 12px 12px;
  min-width: 0;
}
.preset-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.preset-row input:not([type='checkbox']) {
  flex: 1 1 200px;
  min-width: 140px;
}
.preset-row select {
  max-width: 100%;
}
.notification-settings {
  border-top: 1px solid var(--line);
  padding-top: 10px;
  display: grid;
  gap: 7px;
}
</style>
