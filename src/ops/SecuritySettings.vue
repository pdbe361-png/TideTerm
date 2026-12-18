<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { onMounted, ref, watch } from 'vue'
import { uiLanguage } from '../i18n'
import {
  checkHello,
  configureSecurity,
  helloDescription,
  lockApplication,
  lockError,
  securityStatus,
  type HelloAvailability,
} from '../stability/security'

const enabled = ref(false),
  idle = ref(15),
  current = ref(''),
  password = ref(''),
  confirm = ref(''),
  hello = ref(false),
  helloAvailability = ref<HelloAvailability>()
const busy = ref(false),
  error = ref(''),
  result = ref('')
watch(
  securityStatus,
  (status, before) => {
    if (!status || before?.revision === status.revision) return
    enabled.value = status.enabled
    idle.value = status.idleMinutes
    hello.value = status.helloEnabled
    current.value = password.value = confirm.value = ''
  },
  { immediate: true },
)
async function refreshHello() {
  helloAvailability.value = undefined
  helloAvailability.value = await checkHello().catch(() => 'unavailable' as const)
}
onMounted(() => void refreshHello())

async function save() {
  error.value = result.value = ''
  if (
    enabled.value &&
    (!securityStatus.value?.enabled || password.value) &&
    (Array.from(password.value).length < 8 || password.value !== confirm.value)
  ) {
    error.value = '请输入至少 8 个字符的主密码并确认两次一致。'
    return
  }
  busy.value = true
  try {
    await configureSecurity({
      current: current.value || undefined,
      password: password.value || undefined,
      enabled: enabled.value,
      idleMinutes: idle.value,
      hello: enabled.value && hello.value,
      english: uiLanguage.value === 'en-US',
    })
    result.value = '安全设置已保存。'
  } catch (reason) {
    error.value = lockError(reason)
  } finally {
    current.value = password.value = confirm.value = ''
    busy.value = false
  }
}
async function lockNow() {
  try {
    await lockApplication()
  } catch (reason) {
    error.value = lockError(reason)
  }
}
</script>

<template>
  <p>
    {{
      uiText(
        '主密码保护本机 TideTerm 界面和操作。启用后启动时需要解锁，Windows 锁屏时同步锁定应用。',
      )
    }}
  </p>
  <form class="security-form" @submit.prevent="save">
    <label class="check">
      <input v-model="enabled" type="checkbox" />
      {{ uiText('启用主密码') }}
    </label>
    <label v-if="securityStatus?.enabled" class="field">
      {{ uiText('当前主密码') }}
      <input v-model="current" type="password" autocomplete="current-password" required />
    </label>
    <template v-if="enabled">
      <label class="field">
        {{ securityStatus?.enabled ? uiText('新主密码（留空保持原密码）') : uiText('设置主密码') }}
        <input v-model="password" type="password" autocomplete="new-password" />
      </label>
      <label v-if="password || !securityStatus?.enabled" class="field">
        {{ uiText('确认新主密码') }}
        <input v-model="confirm" type="password" autocomplete="new-password" />
      </label>
      <label class="field">
        {{ uiText('Windows 无操作后自动锁定') }}
        <select v-model.number="idle">
          <option :value="0">{{ uiText('仅在 Windows 锁屏时锁定') }}</option>
          <option v-for="minutes in [5, 10, 15, 30, 60, 120, 240]" :key="minutes" :value="minutes">
            {{ minutes }} {{ uiText('分钟') }}
          </option>
        </select>
      </label>
      <label class="check">
        <input
          v-model="hello"
          type="checkbox"
          :disabled="helloAvailability !== 'available' && !hello"
        />
        {{ uiText('启用 Windows Hello 解锁') }}
      </label>
      <p role="status">{{ uiMessage(helloDescription(helloAvailability)) }}</p>
      <button type="button" class="ghost" :disabled="busy" @click="refreshHello">
        {{ uiText('重新检查 Windows Hello') }}
      </button>
      <p>
        {{
          uiText(
            '首次开启需要主密码和 Windows 身份验证。之后可使用 Windows Hello 或主密码解锁，适用于当前 Windows 用户。',
          )
        }}
      </p>
    </template>
    <p>{{ uiText('锁定期间 SSH 连接和后台任务可以继续运行。请妥善保管主密码。') }}</p>
    <div class="op-actions">
      <button type="submit" class="primary" :disabled="busy">{{ uiText('保存安全设置') }}</button>
      <button
        v-if="securityStatus?.enabled"
        type="button"
        class="ghost"
        :disabled="busy"
        @click="lockNow"
      >
        {{ uiText('立即锁定') }}
      </button>
    </div>
  </form>
  <p v-if="error" role="alert">{{ uiMessage(error) }}</p>
  <p v-if="result" role="status">{{ uiMessage(result) }}</p>
</template>

<style scoped>
.security-form {
  display: grid;
  gap: 16px;
  max-width: 450px;
}
.security-form input[type='password'],
.security-form select {
  background: var(--sub);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 9px;
}
</style>
