<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { ShieldCheck, Search } from 'lucide-vue-next'

type Pin = { host: string; port: number; fingerprint: string }
const pins = ref<Pin[]>([]), query = ref(''), selected = ref<Pin>(), busy = ref(false), message = ref('')
const filtered = computed(() => pins.value.filter((p) => `${p.host}:${p.port} ${p.fingerprint}`.toLowerCase().includes(query.value.trim().toLowerCase())))
async function refresh() {
  try { pins.value = await invoke<Pin[]>('host_pins') } catch { message.value = '无法读取主机指纹，请检查本机配置。' }
}
async function remove() {
  const pin = selected.value
  if (!pin || busy.value) return
  busy.value = true
  try {
    await invoke('forget_host_pin', { expected: pin })
    message.value = '已移除信任记录，下次登录需重新核验指纹。'
    selected.value = undefined
    await refresh()
  } catch {
    message.value = '指纹记录可能已变化，请重新核对。'
    selected.value = undefined
    await refresh()
  } finally { busy.value = false }
}
onMounted(refresh)
</script>
<template>
  <p>管理已核验并保存的服务器公钥指纹。服务器更换密钥时，请通过可信渠道核对新指纹后清除旧记录，再主动登录。</p>
  <div class="op-row">
    <ShieldCheck :size="18" />
    <strong>已信任 {{ pins.length }} 个端点</strong>
    <span class="grow" />
    <Search :size="15" />
    <input v-model="query" aria-label="搜索主机指纹" placeholder="搜索地址、端口或指纹" />
    <button class="ghost" :disabled="busy" @click="refresh">刷新</button>
  </div>
  <div class="op-list pins-list">
    <p v-if="!filtered.length" role="status">没有匹配的信任记录。</p>
    <div v-for="pin in filtered" :key="pin.host + ':' + pin.port" class="pin-row">
      <div><strong>{{ pin.host }}:{{ pin.port }}</strong><code>{{ pin.fingerprint }}</code></div>
      <button class="ghost" :disabled="busy" @click="selected = pin">清除信任</button>
    </div>
  </div>
  <section v-if="selected" class="pin-confirm" role="group" aria-label="核对移除指纹">
    <strong>确认清除主机信任</strong>
    <code>{{ selected.host }}:{{ selected.port }} · {{ selected.fingerprint }}</code>
    <p>下次连接需要重新核验服务器身份。请确认已向管理员核对密钥变更。</p>
    <div class="op-actions"><button class="ghost" :disabled="busy" @click="selected = undefined">取消</button><button class="primary" :disabled="busy" @click="remove">确认清除信任</button></div>
  </section>
  <p v-if="message" role="status">{{ message }}</p>
</template>
<style scoped>
.pins-list { min-height: 0; }
.pin-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
.pin-row > div { display: grid; gap: 5px; min-width: 0; }
code { display: block; overflow-wrap: anywhere; color: var(--mint); font-size: 12px; }
.pin-confirm { display: grid; gap: 10px; border: 1px solid light-dark(#9d5e50, #deb5b8); border-radius: 8px; padding: 14px; }
</style>
