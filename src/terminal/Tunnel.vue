<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { X } from 'lucide-vue-next'
import type { Tab } from '../sessions/store'
const props = defineProps<{ tab: Tab }>()
const emit = defineEmits<{ close: [] }>()
const id = { tabId: props.tab.tabId, connectionId: props.tab.connectionId }
const local = ref(0),
  host = ref('127.0.0.1'),
  port = ref<number>(),
  error = ref(''),
  busy = ref(false)
async function toggle() {
  if (busy.value || id.connectionId !== props.tab.connectionId) return
  error.value = ''
  busy.value = true
  try {
    if (props.tab.forward) {
      await invoke('stop_forward', { id })
      props.tab.forward = undefined
    } else {
      const remote = { host: host.value, port: port.value! }
      const bound = await invoke<number>('start_forward', { id, local: local.value, ...remote })
      if (id.connectionId === props.tab.connectionId && props.tab.phase === 'online')
        props.tab.forward = { local: bound, ...remote }
    }
  } catch (e) {
    error.value =
      e === 'bind' ? '本地端口不可用，请更换端口或填 0。' : '操作未完成，请检查地址和 SSH 连接。'
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <div class="veil" @keydown.esc="emit('close')">
    <form class="panel" @submit.prevent="toggle">
      <div class="flex items-center justify-between">
        <h2>{{ uiText('SSH 隧道') }}</h2>
        <button
          type="button"
          class="icon"
          :aria-label="uiText('关闭隧道窗口')"
          @click="emit('close')"
        >
          <X />
        </button>
      </div>
      <p v-if="tab.target.type === 'ssh'">
        {{ uiText('经') }} {{ tab.target.profile.user }}@{{ tab.target.profile.host }}:{{
          tab.target.profile.port
        }}
        {{ uiText('转发 TCP 流量') }}
      </p>
      <template v-if="tab.forward">
        <div class="endpoint">
          {{ uiText('正在监听') }}
          <strong data-testid="listener">127.0.0.1:{{ tab.forward.local }}</strong>
        </div>
        <div class="endpoint">
          {{ uiText('转发至') }} {{ tab.forward.host }}:{{ tab.forward.port }}
        </div>
        <p>
          {{
            uiText(
              '关闭此窗口后继续转发。停止隧道、断开会话或重连会释放端口。目标是否可达取决于服务器的转发权限和网络。',
            )
          }}
        </p>
      </template>
      <template v-else>
        <label>
          {{ uiText('本地端口（0 自动分配）') }}
          <input
            v-model.number="local"
            :aria-label="uiText('本地端口')"
            type="number"
            required
            min="0"
            max="65535"
            :disabled="busy"
          />
        </label>
        <div class="grid grid-cols-[1fr_106px] gap-3">
          <label>
            {{ uiText('目标主机') }}
            <input v-model.trim="host" required maxlength="255" :disabled="busy" />
          </label>
          <label>
            {{ uiText('目标端口') }}
            <input
              v-model.number="port"
              type="number"
              min="1"
              max="65535"
              required
              :disabled="busy"
            />
          </label>
        </div>
        <p>
          {{
            uiText(
              '仅监听本机 127.0.0.1。本机其他进程也能访问此端口。目标地址由 SSH 服务器解析，每个会话可开启一条隧道。',
            )
          }}
        </p>
      </template>
      <p v-if="error" role="alert">{{ uiMessage(error) }}</p>
      <div class="actions">
        <button type="button" class="ghost" @click="emit('close')">{{ uiText('关闭窗口') }}</button>
        <button class="primary" :disabled="busy">
          {{ tab.forward ? uiText('停止隧道') : uiText('启动隧道') }}
        </button>
      </div>
    </form>
  </div>
</template>
