<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { computed, onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { useSessions } from '../sessions/store'
type Row = { time: number; event: string; profile: string }
const labels: Record<string, string> = {
  riskApproved: '确认风险操作',
  riskCancelled: '取消风险操作',
  readOnlyOpen: '建立只读连接',
  fileChange: '文件变更操作',
  transferWrite: '发起写入传输',
  jobChange: '运维变更操作',
  tunnelOpen: '建立隧道',
  hostTrustCleared: '清除主机信任',
  locked: '锁定界面',
  unlocked: '解锁界面',
}
const s = useSessions(),
  enabled = ref(false),
  rows = ref<Row[]>([]),
  confirmClear = ref(false),
  busy = ref(false),
  message = ref('')
const names = computed(() => new Map(s.profiles.map((p) => [p.id, p.name])))
async function refresh() {
  try {
    const state = await invoke<{ enabled: boolean; rows: Row[] }>('audit_status')
    enabled.value = state.enabled
    rows.value = state.rows
  } catch {
    message.value = '无法读取审计记录'
  }
}
async function change(value: boolean) {
  busy.value = true
  try {
    await invoke('audit_enabled', { enabled: value })
    await refresh()
  } catch {
    message.value = '无法保存审计设置'
  } finally {
    busy.value = false
  }
}
async function clear() {
  if (!confirmClear.value) return
  busy.value = true
  try {
    await invoke('audit_clear')
    confirmClear.value = false
    await refresh()
    message.value = '审计记录已清除'
  } catch {
    message.value = '无法清除审计记录'
  } finally {
    busy.value = false
  }
}
onMounted(refresh)
</script>
<template>
  <p>
    {{
      uiText(
        '审计只记录操作类型、时间与会话标识，保留最近 2000 条。命令正文、文件内容、密码和终端输出从审计中排除。',
      )
    }}
  </p>
  <div class="op-row">
    <label class="check">
      <input
        type="checkbox"
        :checked="enabled"
        :disabled="busy"
        @change="change(($event.target as HTMLInputElement).checked)"
      />
      {{ uiText('启用脱敏操作审计') }}
    </label>
    <span class="grow" />
    <button class="ghost" @click="refresh">{{ uiText('刷新') }}</button>
    <button class="ghost" :disabled="!rows.length || busy" @click="confirmClear = true">
      {{ uiText('清除审计记录') }}
    </button>
  </div>
  <div v-if="confirmClear" class="op-row" role="group" :aria-label="uiText('确认清除操作审计')">
    <span class="grow">{{ uiText('清除当前配置的全部审计记录？') }}</span>
    <button class="ghost" @click="confirmClear = false">{{ uiText('取消') }}</button>
    <button class="primary" :disabled="busy" @click="clear">{{ uiText('确认清除') }}</button>
  </div>
  <div class="op-list audit-list">
    <p v-if="!rows.length">{{ uiText('暂无审计记录。') }}</p>
    <div v-for="(row, i) in rows" :key="i" class="audit-row">
      <span>{{ new Date(row.time * 1000).toLocaleString() }}</span>
      <strong>{{ uiMessage(labels[row.event] || row.event) }}</strong>
      <span>
        {{
          names.get(row.profile) ||
          (row.profile ? uiText('会话标识 · ') + row.profile.slice(0, 8) : '—')
        }}
      </span>
    </div>
  </div>
  <p v-if="message" role="status">{{ uiMessage(message) }}</p>
</template>
<style scoped>
.audit-row {
  display: grid;
  grid-template-columns: minmax(125px, 1fr) minmax(130px, 1fr) minmax(100px, 1fr);
  gap: 10px;
  align-items: center;
  border-bottom: 1px solid var(--line);
  padding: 10px 0;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.audit-row strong {
  color: var(--mint);
}
</style>
