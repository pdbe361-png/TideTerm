<script setup lang="ts">
import { ref, watch } from 'vue'
import {
  configureSecurity,
  lockApplication,
  lockError,
  securityStatus,
} from '../stability/security'

const enabled = ref(false),
  idle = ref(15),
  current = ref(''),
  password = ref(''),
  confirm = ref('')
const busy = ref(false),
  error = ref(''),
  result = ref('')
watch(
  securityStatus,
  (status, before) => {
    if (!status || before?.revision === status.revision) return
    enabled.value = status.enabled
    idle.value = status.idleMinutes
    current.value = password.value = confirm.value = ''
  },
  { immediate: true },
)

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
  <p>主密码保护本机 TideTerm 界面和操作。启用后启动时需要解锁，Windows 锁屏时同步锁定应用。</p>
  <form class="security-form" @submit.prevent="save">
    <label class="check">
      <input v-model="enabled" type="checkbox" />
      启用主密码
    </label>
    <label v-if="securityStatus?.enabled" class="field">
      当前主密码
      <input v-model="current" type="password" autocomplete="current-password" required />
    </label>
    <template v-if="enabled">
      <label class="field">
        {{ securityStatus?.enabled ? '新主密码（留空保持原密码）' : '设置主密码' }}
        <input v-model="password" type="password" autocomplete="new-password" />
      </label>
      <label v-if="password || !securityStatus?.enabled" class="field">
        确认新主密码
        <input v-model="confirm" type="password" autocomplete="new-password" />
      </label>
      <label class="field">
        Windows 无操作后自动锁定
        <select v-model.number="idle">
          <option :value="0">仅在 Windows 锁屏时锁定</option>
          <option v-for="minutes in [5, 10, 15, 30, 60, 120, 240]" :key="minutes" :value="minutes">
            {{ minutes }} 分钟
          </option>
        </select>
      </label>
    </template>
    <p>锁定期间 SSH 连接和后台任务可以继续运行。请妥善保管主密码。</p>
    <div class="op-actions">
      <button type="submit" class="primary" :disabled="busy">保存安全设置</button>
      <button
        v-if="securityStatus?.enabled"
        type="button"
        class="ghost"
        :disabled="busy"
        @click="lockNow"
      >
        立即锁定
      </button>
    </div>
  </form>
  <p v-if="error" role="alert">{{ error }}</p>
  <p v-if="result" role="status">{{ result }}</p>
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
