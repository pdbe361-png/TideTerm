<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { onMounted, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import VersionManagement from './VersionManagement.vue'
import OnlineUpdates from './OnlineUpdates.vue'
import { signatureLabels, type SignatureState, type MaintenanceRequest } from './versionManagement'
type Info = {
  portable: boolean
  name: string
  directory: string
  profiles: string[]
  version: string
}
type Update = { available: boolean; version?: string }
type Verified = {
  name: string
  sha256: string
  matched: boolean
  signature: { state: SignatureState; publisher: string | null }
}
const props = defineProps<{ releaseVersion?: string }>()
const emit = defineEmits<{ execute: [plan: MaintenanceRequest]; lock: [busy: boolean] }>()
const info = ref<Info>(),
  portable = ref(false),
  name = ref(''),
  update = ref<Update | undefined>(
    props.releaseVersion ? { available: true, version: props.releaseVersion } : undefined,
  ),
  verified = ref<Verified>(),
  expected = ref('')
const error = ref(''),
  success = ref(''),
  busy = ref(false)
const maintenanceBusy = ref(false)
const onlineBusy = ref(false)
watch([maintenanceBusy, onlineBusy], ([local, online]) => emit('lock', local || online), {
  flush: 'sync',
})
async function load() {
  try {
    info.value = await invoke<Info>('scope_info')
    portable.value = info.value.portable
    name.value = info.value.name
  } catch {
    error.value = '无法读取本机配置信息。'
  }
}
onMounted(() => void load())
async function open() {
  busy.value = true
  error.value = success.value = ''
  try {
    await invoke('open_scope', { portable: portable.value, name: name.value })
    success.value = '独立配置窗口已启动。'
  } catch (reason) {
    error.value =
      reason === 'profile'
        ? '配置名须使用不超过 32 位的字母、数字、短横线或下划线。'
        : reason === 'same'
          ? '当前窗口正在使用这个配置。'
          : '无法启动独立配置窗口。'
  } finally {
    busy.value = false
  }
}
async function check() {
  busy.value = true
  error.value = ''
  update.value = undefined
  try {
    update.value = await invoke<Update>('check_release')
  } catch {
    error.value = '无法连接版本服务，请稍后重试。'
  } finally {
    busy.value = false
  }
}
async function verify() {
  busy.value = true
  error.value = ''
  verified.value = undefined
  try {
    verified.value =
      (await invoke<Verified | null>('verify_release', { expected: expected.value.trim() })) ??
      undefined
  } catch {
    error.value = '无法校验，请检查 SHA-256 和文件大小。'
  } finally {
    busy.value = false
  }
}
function releases() {
  void invoke('open_http', { value: 'https://github.com/pdbe361-png/TideTerm/releases' }).catch(
    () => {
      error.value = '无法打开版本页面。'
    },
  )
}
</script>

<template>
  <template v-if="info">
    <h3>{{ uiText('版本与更新') }}</h3>
    <p>{{ uiText('当前版本') }} {{ info.version }}</p>
    <div class="op-actions">
      <button class="ghost" :disabled="busy" @click="check">{{ uiText('检查发布版本') }}</button>
      <button class="ghost" @click="releases">{{ uiText('查看版本说明') }}</button>
    </div>
    <p v-if="update" role="status">
      {{
        update.version
          ? (update.available ? uiText('可用新版本 ') : uiText('最新发布版本 ')) + update.version
          : uiText('当前尚无公开发布版本记录。')
      }}
    </p>
    <OnlineUpdates
      :portable="info.portable"
      :disabled="maintenanceBusy"
      :auto-check="!!releaseVersion"
      @execute="emit('execute', $event)"
      @lock="onlineBusy = $event"
    />
    <VersionManagement
      :disabled="onlineBusy"
      @execute="emit('execute', $event)"
      @lock="maintenanceBusy = $event"
    />
    <h3>{{ uiText('数据位置') }}</h3>
    <p>
      {{ info.portable ? uiText('便携配置') : uiText('Windows 用户配置') }} ·
      {{ info.name || uiText('默认配置') }}
    </p>
    <code class="scope-path">{{ info.directory }}</code>
    <p>
      {{
        uiText(
          '独立配置分别保存会话、分组、历史、主机指纹和偏好。便携配置位于程序旁的 TideTerm-data 文件夹。记住的密码由当前 Windows 用户的凭据库保存。',
        )
      }}
    </p>
    <form class="scope-form" @submit.prevent="open">
      <label class="check">
        <input v-model="portable" type="checkbox" />
        {{ uiText('使用便携数据位置') }}
      </label>
      <label class="field">
        {{ uiText('配置名称（留空打开默认配置）') }}
        <input
          v-model.trim="name"
          list="scope-names"
          maxlength="32"
          :placeholder="uiText('例如 production')"
        />
        <datalist v-if="portable === info.portable" id="scope-names">
          <option v-for="item in info.profiles" :key="item" :value="item" />
        </datalist>
      </label>
      <button class="primary" type="submit" :disabled="busy">
        {{ uiText('在独立窗口打开配置') }}
      </button>
    </form>
    <h3>{{ uiText('发布文件校验') }}</h3>
    <p>{{ uiText('输入可信发布页面提供的 SHA-256，再选择压缩包或安装程序。') }}</p>
    <label class="field">
      {{ uiText('预期 SHA-256') }}
      <input
        v-model.trim="expected"
        maxlength="64"
        :placeholder="uiText('64 个十六进制字符')"
        spellcheck="false"
      />
    </label>
    <button
      class="ghost verify-button"
      :disabled="busy || !/^[0-9a-f]{64}$/i.test(expected)"
      @click="verify"
    >
      {{ uiText('选择并校验文件') }}
    </button>
    <p v-if="verified" role="status">
      {{ verified.name }} ·
      {{ verified.matched ? uiText('SHA-256 一致') : uiText('SHA-256 不一致') }}
      <br />
      <code class="scope-path">{{ verified.sha256 }}</code>
      <span class="signature-status">
        {{ uiText(signatureLabels[verified.signature.state]) }}
      </span>
      <span v-if="verified.signature.publisher" class="signature-status">
        {{ uiText('签名发布者') }} {{ verified.signature.publisher }}
      </span>
    </p>
    <p>
      {{
        uiText(
          '安装程序同时按 Windows 本机证书和吊销缓存验证签名。请核对发布者及可信页面公布的 SHA-256。',
        )
      }}
    </p>
  </template>
  <p v-if="success" role="status">{{ uiMessage(success) }}</p>
  <p v-if="error" role="alert">{{ uiMessage(error) }}</p>
</template>

<style scoped>
.scope-path {
  display: block;
  overflow-wrap: anywhere;
  color: var(--soft);
}
.signature-status {
  display: block;
  overflow-wrap: anywhere;
  margin-top: 6px;
}
.scope-form {
  display: grid;
  gap: 12px;
  align-items: start;
  max-width: 480px;
}
.scope-form .primary,
.verify-button {
  justify-self: start;
  align-self: flex-start;
}
</style>
