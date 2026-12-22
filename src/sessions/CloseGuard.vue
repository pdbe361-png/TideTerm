<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { displayTabName } from './navigation'
import { computed, onMounted, ref } from 'vue'
import { ShieldAlert } from 'lucide-vue-next'
import { useSessions } from './store'
import { tabAddress, tabStatus } from './navigation'
import type { Id } from '../ipc'
import { maintenanceLabels, type MaintenanceRequest } from '../ops/versionManagement'

const props = defineProps<{
  target: Id | 'window'
  editor: boolean
  externalEditor?: boolean
  operations: boolean
  rememberable: boolean
  busy: boolean
  maintenance?: MaintenanceRequest
}>()
const emit = defineEmits<{ confirm: [remember: boolean]; cancel: [] }>()
const sessions = useSessions()
const dialog = ref<HTMLDialogElement>()
const cancel = ref<HTMLButtonElement>()
const all = props.target === 'window'
const targetId = props.target === 'window' ? '' : props.target.tabId
const targets = computed(() =>
  sessions.tabs
    .map((tab, i) => ({ tab, number: i + 1 }))
    .filter((row) => all || row.tab.tabId === targetId),
)
// Capture the connection generation, not the active tab or its display name.
const original = new Map(
  props.target === 'window'
    ? sessions.tabs.map((t) => [t.tabId, t.connectionId] as const)
    : [[props.target.tabId, props.target.connectionId]],
)
const stale = computed(
  () =>
    original.size !== targets.value.length ||
    targets.value.some(
      ({ tab }) => original.get(tab.tabId) !== tab.connectionId || (!all && tab.protected),
    ),
)
const locked = computed(() => targets.value.filter((r) => r.tab.protected).length)
const acknowledged = ref(false)
const remember = ref(false)
const disabled = computed(
  () => props.busy || stale.value || (!!locked.value && !acknowledged.value),
)
function dismiss() {
  if (props.busy) return
  dialog.value?.close()
  emit('cancel')
}
onMounted(() => {
  dialog.value?.showModal()
  cancel.value?.focus()
})
</script>
<template>
  <dialog
    ref="dialog"
    class="close-guard panel"
    :class="{ 'window-guard': all }"
    aria-labelledby="guard-title"
    @cancel.prevent="dismiss"
  >
    <h2 id="guard-title">
      <ShieldAlert :size="20" />
      {{
        maintenance
          ? uiText(maintenanceLabels[maintenance.action])
          : all
            ? uiText('退出 TideTerm')
            : uiText('关闭标签')
      }}
    </h2>
    <p v-if="stale" role="alert">{{ uiText('连接已变化，请取消后重新核对。') }}</p>
    <template v-else>
      <p v-if="maintenance">
        {{ maintenance.version }} ·
        {{ uiText('确认后将创建配置快照并打开 Windows 安装或卸载程序。') }}
      </p>
      <p v-if="all">
        {{ uiText('将关闭') }} {{ targets.length }}
        {{
          uiText(
            '个标签，断开 SSH 连接并结束本地终端。未保存的内容将丢失，已保存的会话配置会保留。',
          )
        }}
      </p>
      <div v-if="targets.length" class="guard-list">
        <div class="guard-target" v-for="{ tab, number } in targets" :key="tab.tabId">
          <div class="flex items-center gap-2">
            <small class="muted">#{{ number }}</small>
            <strong class="truncate grow">{{ displayTabName(tab) }}</strong>
            <strong class="warning" v-if="tab.protected">{{ uiText('已保护') }}</strong>
            <i class="dot" :class="tab.dormant ? 'idle' : tab.phase"></i>
            <small>{{ uiMessage(tabStatus(tab)) }}</small>
          </div>
          <div class="endpoint">{{ uiMessage(tabAddress(tab)) }}</div>
          <strong v-if="tab.transfer" class="warning">
            {{ uiText('文件正在传输，关闭会中断传输。') }}
          </strong>
          <strong v-for="tunnel in tab.tunnels ?? []" :key="tunnel.id" class="warning">
            {{
              uiText(
                tunnel.spec.mode === 'remote'
                  ? 'SSH 隧道正在监听远程端口'
                  : 'SSH 隧道正在监听本地端口',
              )
            }}
            {{ tunnel.boundPort }}{{ uiText('，关闭会停止转发。') }}
          </strong>
          <strong v-if="tab.pendingTunnels?.length" class="warning">
            {{ uiText('待恢复隧道') }} {{ tab.pendingTunnels.length }}
          </strong>
          <strong v-if="tab.forward && !tab.tunnels?.length" class="warning">
            {{ uiText('SSH 隧道正在监听本地端口') }} {{ tab.forward.local
            }}{{ uiText('，关闭会停止转发。') }}
          </strong>
        </div>
      </div>
      <p v-if="!all && targets[0].tab.dormant">
        {{ uiText('将移除此离线标签，可从最近关闭列表重开。已保存的会话配置会保留。') }}
      </p>
      <p v-else-if="!all && targets[0].tab.target.type === 'ssh'">
        {{
          uiText('关闭会结束此标签的 SSH 会话，未保存的终端内容将丢失。已保存的会话配置会保留。')
        }}
      </p>
      <p v-else-if="!all">
        {{ uiText('关闭会结束本地终端及其运行中的任务，未保存的终端内容将丢失。') }}
      </p>
      <strong v-if="editor" class="warning">
        {{ uiText('远程编辑器已打开，请确认文件已保存。') }}
      </strong>
      <strong v-if="externalEditor" class="warning">
        {{ uiText('有文件正在外部编辑。关闭连接后自动回传暂停，已保存的本地副本可恢复为草稿。') }}
      </strong>
      <strong v-if="operations" class="warning">
        {{ uiText('运维中心已打开，退出后远端任务可能仍在运行。') }}
      </strong>
      <label v-if="all && locked" class="check">
        <input type="checkbox" v-model="acknowledged" />
        {{ uiText('同时关闭') }} {{ locked }} {{ uiText('个受保护的标签') }}
      </label>
      <div v-if="rememberable" class="remember-choice">
        <label class="check">
          <input type="checkbox" v-model="remember" :disabled="busy" />
          {{ uiText('下次关闭普通标签时不再提示') }}
        </label>
        <small>{{ uiText('可在终端设置 → 标签与工具栏中恢复关闭确认。') }}</small>
      </div>
    </template>
    <div class="actions">
      <button ref="cancel" class="ghost" autofocus :disabled="busy" @click="dismiss">
        {{ uiText('取消') }}
      </button>
      <button
        class="danger"
        :disabled="disabled"
        @click="!disabled && emit('confirm', rememberable && remember)"
      >
        {{
          busy
            ? uiText(maintenance ? '正在校验并创建配置快照…' : '正在保存设置…')
            : maintenance
              ? uiText('备份并退出')
              : all
                ? uiText('确认退出')
                : uiText('确认关闭标签')
        }}
      </button>
    </div>
  </dialog>
</template>
<style scoped>
.close-guard {
  margin: auto;
  width: min(462px, 92vw);
  color: light-dark(#225b83, #dbe6f2);
}
.close-guard::backdrop {
  background: #040a14a8;
}
.guard-list {
  overflow: auto;
  min-height: 72px;
  max-height: min(38vh, 350px);
}
.guard-target + .guard-target {
  margin-top: 7px;
}
h2 {
  display: flex;
  align-items: center;
  gap: 10px;
}
h2 svg,
.warning {
  color: light-dark(#835915, #fac378);
}
.guard-target {
  display: grid;
  gap: 5px;
  background: light-dark(#f4f7fa, #0f151f);
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 7px;
  min-width: 0;
}
.guard-target small {
  color: light-dark(#33485d, #a8bbd1);
  flex: none;
  font-size: 12px;
}
.remember-choice {
  display: grid;
  gap: 5px;
  font-size: 13px;
}
.remember-choice small {
  color: var(--soft);
  padding-left: 22px;
  font-size: 11px;
}
.danger {
  border-radius: 7px;
  padding: 8px 16px;
  font-weight: 600;
  color: #2f1014;
  background: #ff9b99;
}
.danger:hover:not(:disabled) {
  background: #ffc0bb;
}
</style>
