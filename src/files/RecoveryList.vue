<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { computed, ref, onMounted } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { Id } from '../ipc'
import type { Recovery, Transfers } from './queue'
import { useSessions } from '../sessions/store'
import { fmt } from './browser'
const props = defineProps<{ id: Id; queue: Transfers; label: string }>()
const sessions = useSessions()
const box = ref<HTMLDialogElement>(),
  data = ref<{ rows: Recovery[]; invalid: number }>({ rows: [], invalid: 0 }),
  error = ref(''),
  busy = ref(false)
const entries = computed(() => {
  const existing = new Set(props.queue.rows.map((t) => t.key))
  return data.value.rows.filter((row) => !existing.has(row.key))
})
const groups = computed(() => {
  const all = new Map<string, Recovery[]>()
  for (const r of entries.value) {
    const group = r.job.batch?.group
    if (!group) continue
    const items = all.get(group) ?? []
    items.push(r)
    all.set(group, items)
  }
  for (const items of all.values()) items.sort((a, b) => a.job.batch!.index - b.job.batch!.index)
  return all
})
async function load(forget?: string) {
  busy.value = true
  error.value = ''
  try {
    const peers = sessions.tabs
      .filter((t) => t.phase === 'online' && t.target.type === 'ssh' && t.tabId !== props.id.tabId)
      .map(({ tabId, connectionId }) => ({ tabId, connectionId }))
    data.value = await invoke('interrupted_files', { id: props.id, forget, peers })
  } catch {
    error.value = '无法读取或更新本机续传记录，请核对登录目标和存储。'
  } finally {
    busy.value = false
  }
}
function batch(row: Recovery) {
  const id = row.job.batch?.group
  return id ? (groups.value.get(id) ?? [row]) : [row]
}
function resume(row: Recovery, all = false) {
  const items = all ? batch(row) : [row]
  if (props.queue.recover(items)) {
    const keys = new Set(items.map((v) => v.key))
    data.value.rows = data.value.rows.filter((r) => !keys.has(r.key))
    box.value?.close()
  } else error.value = '队列正忙、已满或目标未登录，请检查后再试。'
}
async function clearRecords() {
  busy.value = true
  try {
    await invoke('forget_files', { id: props.id, keys: entries.value.map((r) => r.key) })
    await load()
  } catch {
    error.value = '清理失败，请刷新重试'
  } finally {
    busy.value = false
  }
}
onMounted(() => load())
function open() {
  box.value?.showModal()
  box.value?.scrollTo(0, 0)
  void load()
}
</script>
<template>
  <button class="restore" @click="open">
    {{ uiText('续传记录') }}{{ entries.length ? ' · ' + entries.length : '' }}
  </button>
  <dialog ref="box" class="panel file-modal" :aria-label="uiText('核对中断传输')">
    <h2 tabindex="-1" autofocus>{{ uiText('核对中断传输') }}</h2>
    <p class="target">{{ label }}</p>
    <p>
      {{
        uiText(
          '继续前将重新校验来源和已传部分。同名覆盖会再次询问。记录保留 7 天。移除记录将保留临时文件。',
        )
      }}
    </p>
    <p v-if="error" class="warn">{{ uiMessage(error) }}</p>
    <p v-else-if="busy">{{ uiText('读取中…') }}</p>
    <p v-if="data.invalid" class="warn">
      {{ data.invalid }} {{ uiText('条记录无法验证，已跳过。') }}
    </p>
    <p v-if="!busy && !entries.length && !error" class="my-4 muted">
      {{ uiText('当前会话没有待恢复的传输。') }}
    </p>
    <article v-for="row in entries" :key="row.key">
      <b>
        {{
          row.job.relay ? uiText('跨服务器') : row.job.upload ? uiText('上传') : uiText('下载')
        }}
        · {{ row.job.resume ? fmt(row.job.resume.bytes) : uiText('待执行') }} /
        {{ fmt(row.job.resume?.source.size ?? row.job.size ?? 0) }}
      </b>
      <span v-if="row.job.batch">
        {{ uiText('· 批次') }} {{ row.job.batch.group.slice(0, 6) }} ·
        {{ row.job.batch.index + 1 }}/{{ row.job.batch.count }}
      </span>
      <div class="path">
        {{ row.job.relay || !row.job.upload ? row.job.remote : row.job.local }} →
        {{
          row.job.relay
            ? row.job.relay.label + ' ' + row.job.relay.dest
            : row.job.upload
              ? row.job.remote
              : row.job.local
        }}
      </div>
      <p class="warn" v-if="!row.ready">{{ uiText('请先登录原目标会话后重新打开核对窗口。') }}</p>
      <div class="actions">
        <button
          v-if="row.job.batch && row.job.batch.count > 1 && batch(row)[0] === row"
          :disabled="busy || !row.ready || !!queue.current || !!queue.conflict"
          @click="resume(row, true)"
        >
          {{ uiText('恢复本批') }} {{ batch(row).length }} {{ uiText('项') }}
        </button>
        <button class="ghost" :disabled="busy" @click="load(row.key)">
          {{ uiText('移除记录') }}
        </button>
        <button
          class="primary"
          :disabled="!row.ready || busy || !!queue.current || !!queue.conflict"
          @click="resume(row)"
        >
          {{ row.job.resume ? uiText('核对并续传') : uiText('核对并执行') }}
        </button>
      </div>
    </article>
    <div class="actions">
      <button v-if="entries.length > 1" class="ghost" :disabled="busy" @click="clearRecords">
        {{ uiText('移除以上记录') }}
      </button>
      <button class="ghost" @click="box?.close()">{{ uiText('关闭') }}</button>
    </div>
  </dialog>
</template>
<style scoped>
.restore {
  font-size: 12px;
  background: light-dark(#e9f0f6, #1c2b39);
  color: light-dark(#33485d, #bfd3e2);
  padding: 4px 7px;
  border-radius: 5px;
}
.restore:hover {
  color: var(--mint);
}
article {
  margin-top: 14px;
  border-top: 1px solid var(--line);
  padding: 14px 0 6px;
}
</style>
