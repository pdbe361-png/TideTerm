<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
type Info = {
  portable: boolean
  name: string
  directory: string
  profiles: string[]
  version: string
}
type Update = { available: boolean; version?: string }
type Verified = { name: string; sha256: string; matched: boolean }
const props = defineProps<{ releaseVersion?: string }>()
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
    <h3>数据位置</h3>
    <p>{{ info.portable ? '便携配置' : 'Windows 用户配置' }} · {{ info.name || '默认配置' }}</p>
    <code class="scope-path">{{ info.directory }}</code>
    <p>
      独立配置分别保存会话、分组、历史、主机指纹和偏好。便携配置位于程序旁的 TideTerm-data
      文件夹。记住的密码由当前 Windows 用户的凭据库保存。
    </p>
    <form class="scope-form" @submit.prevent="open">
      <label class="check">
        <input v-model="portable" type="checkbox" />
        使用便携数据位置
      </label>
      <label class="field">
        配置名称（留空打开默认配置）
        <input
          v-model.trim="name"
          list="scope-names"
          maxlength="32"
          placeholder="例如 production"
        />
        <datalist v-if="portable === info.portable" id="scope-names">
          <option v-for="item in info.profiles" :key="item" :value="item" />
        </datalist>
      </label>
      <button class="primary" type="submit" :disabled="busy">在独立窗口打开配置</button>
    </form>
    <h3>版本与更新</h3>
    <p>当前版本 {{ info.version }}</p>
    <div class="op-actions">
      <button class="ghost" :disabled="busy" @click="check">检查发布版本</button>
      <button class="ghost" @click="releases">查看版本说明</button>
    </div>
    <p v-if="update" role="status">
      {{
        update.version
          ? (update.available ? '可用新版本 ' : '最新发布版本 ') + update.version
          : '当前尚无公开发布版本记录。'
      }}
    </p>
    <h3>发布文件校验</h3>
    <p>输入可信发布页面提供的 SHA-256，再选择压缩包或安装程序。</p>
    <label class="field">
      预期 SHA-256
      <input
        v-model.trim="expected"
        maxlength="64"
        placeholder="64 个十六进制字符"
        spellcheck="false"
      />
    </label>
    <button
      class="ghost verify-button"
      :disabled="busy || !/^[0-9a-f]{64}$/i.test(expected)"
      @click="verify"
    >
      选择并校验文件
    </button>
    <p v-if="verified" role="status">
      {{ verified.name }} · {{ verified.matched ? 'SHA-256 一致' : 'SHA-256 不一致' }}
      <br />
      <code class="scope-path">{{ verified.sha256 }}</code>
    </p>
  </template>
  <p v-if="success" role="status">{{ success }}</p>
  <p v-if="error" role="alert">{{ error }}</p>
</template>

<style scoped>
.scope-path {
  display: block;
  overflow-wrap: anywhere;
  color: var(--soft);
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
