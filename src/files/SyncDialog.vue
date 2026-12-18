<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { computed, onMounted, ref, shallowRef, onBeforeUnmount } from 'vue'
import { Channel, invoke } from '@tauri-apps/api/core'
import type { Id } from '../ipc'
import { uid } from '../sessions/store'
import { MAX_JOBS, describe, type Job, type Transfers } from './queue'
import { fmt } from './browser'
const props = defineProps<{
  id: Id
  label: string
  local: string
  remote: string
  queue: Transfers
}>()
const emit = defineEmits<{ close: []; changed: [] }>()
const kinds = {
  add: '新增',
  update: '有改动',
  extra: '目标独有',
  skip: '特殊项或类型冲突',
  same: '相同',
}
type Row = { name: string; kind: keyof typeof kinds; job: Job }
const box = ref<HTMLDialogElement>(),
  rows = shallowRef<Row[]>(),
  deleting = shallowRef<Row>(),
  upload = ref(true),
  busy = ref(false),
  error = ref('')
const changes = computed(
  () => rows.value?.filter((r) => r.kind === 'add' || r.kind === 'update') ?? [],
)
const shown = computed(() => rows.value?.filter((r) => r.kind !== 'same') ?? [])
const page = ref(0),
  scanned = ref(0),
  bytes = ref(0),
  pending = ref(''),
  preview = shallowRef<Row[]>([])
const count = 100
const segment = computed(() => shown.value.slice(page.value * count, (page.value + 1) * count))
const capacity = computed(() => Math.min(changes.value.length, MAX_JOBS - props.queue.rows.length))
function cancel() {
  if (pending.value)
    void invoke('cancel_scan', { id: props.id, token: pending.value }).catch(() => {})
}
function close() {
  cancel()
  emit('close')
}
onBeforeUnmount(cancel)
onMounted(() => box.value?.showModal())
function direction(value: boolean) {
  if (busy.value) return
  page.value = 0
  upload.value = value
  rows.value = deleting.value = undefined
  error.value = ''
}
async function scan() {
  direction(upload.value)
  busy.value = true
  const token = uid()
  pending.value = token
  preview.value = []
  scanned.value = bytes.value = 0
  const collected: Row[] = []
  let total: number | undefined
  let finish: () => void = () => {}
  const drained = new Promise<void>((r) => {
    finish = r
  })
  const pages = new Channel<{ rows: Row[]; total: number; bytes: number }>((batch) => {
    if (token !== pending.value) return
    collected.push(...batch.rows)
    scanned.value = batch.total
    bytes.value = batch.bytes
    preview.value = batch.rows.slice(-3)
    if (collected.length === total) finish()
  })
  try {
    total = await invoke<number>('sync_plan', {
      id: props.id,
      local: props.local,
      remote: props.remote,
      upload: upload.value,
      token,
      pages,
    })
    if (collected.length !== total)
      await Promise.race([
        drained,
        new Promise((_, reject) => setTimeout(() => reject('timeout'), 5000)),
      ])
    rows.value = collected
  } catch (e) {
    error.value =
      String(e) === 'limit' ? '最多比较 25000 项、32 层目录，请选择更小的范围' : describe(String(e))
  } finally {
    pending.value = ''
    busy.value = false
  }
}
async function remove() {
  if (!deleting.value || busy.value) return
  busy.value = true
  try {
    await invoke('sync_remove', { id: props.id, job: deleting.value.job })
    emit('changed')
    rows.value = rows.value?.filter((r) => r !== deleting.value)
    page.value = Math.min(page.value, Math.max(0, Math.ceil(shown.value.length / count) - 1))
  } catch (e) {
    rows.value = undefined
    error.value = describe(String(e))
  } finally {
    busy.value = false
    deleting.value = undefined
  }
}
function queue() {
  if (props.queue.enqueue(changes.value.slice(0, capacity.value).map((r) => r.job))) emit('close')
  else error.value = props.queue.message || '会话不可用'
}
</script>
<template>
  <dialog
    ref="box"
    class="panel file-modal compare"
    :aria-label="uiText('目录增量同步')"
    @cancel.prevent="close"
  >
    <h2>{{ uiText('目录增量同步') }}</h2>
    <p class="target">{{ label }}</p>
    <div class="path">
      {{ uiText('本机') }}　{{ local }}
      <br />
      {{ uiText('远程') }}　{{ remote }}
    </div>
    <nav>
      <button :class="{ on: upload }" :disabled="busy" @click="direction(true)">
        {{ uiText('本机 → 远程') }}
      </button>
      <button :class="{ on: !upload }" :disabled="busy" @click="direction(false)">
        {{ uiText('远程 → 本机') }}
      </button>
    </nav>
    <p>
      {{
        uiText(
          '按内容比较，含隐藏项。跳过链接、类型冲突和传输临时文件。覆盖逐项确认，目标独有项默认保留。',
        )
      }}
    </p>
    <p class="warn" role="alert" v-if="error">{{ uiMessage(error) }}</p>
    <div v-if="pending" class="my-3">
      <p class="target">
        {{ uiText('已比较') }} {{ scanned }} {{ uiText('项 · 哈希读取') }} {{ fmt(bytes) }}
      </p>
      <p v-for="r in preview" :key="r.name" class="truncate">
        {{ uiMessage(kinds[r.kind]) }} · {{ r.name }}
      </p>
      <button @click="cancel">{{ uiText('取消比较') }}</button>
    </div>
    <template v-if="rows">
      <p class="target mt-3">
        {{ uiText('待传输') }} {{ changes.length }} {{ uiText('项 · 相同') }}
        {{ rows.length - shown.length }} {{ uiText('项 · 目标独有') }}
        {{ rows.filter((r) => r.kind === 'extra').length }} {{ uiText('项') }}
      </p>
      <nav v-if="shown.length > count">
        <button :disabled="!page || busy" @click="page--">{{ uiText('上一页') }}</button>
        <span>
          {{ uiText('差异') }} {{ page + 1 }} / {{ Math.ceil(shown.length / count) }}
          {{ uiText('页') }}
        </span>
        <button :disabled="(page + 1) * count >= shown.length || busy" @click="page++">
          {{ uiText('下一页') }}
        </button>
      </nav>
      <section :key="page">
        <div v-for="r in segment" :key="r.name" :data-kind="r.kind">
          <b>{{ uiMessage(kinds[r.kind]) }}</b>
          <span>{{ r.name }}{{ r.job.dir ? '/' : '' }}</span>
          <button
            v-if="upload && r.kind === 'extra' && !r.job.dir"
            :disabled="busy"
            @click="deleting = r"
            :aria-label="uiText('删除远程 ') + r.name"
          >
            {{ uiText('单独删除') }}
          </button>
          <small v-else>{{ r.job.dir || r.kind === 'skip' ? '' : fmt(r.job.size ?? 0) }}</small>
        </div>
      </section>
    </template>
    <p class="warn" v-if="rows && capacity < changes.length">
      {{ uiText('本次可加入前') }} {{ capacity }}
      {{ uiText('项。完成后清理队列并重新比较，继续剩余项。') }}
    </p>
    <template v-if="deleting">
      <p class="warn">{{ uiText('确定永久删除远程文件') }} {{ deleting.job.remote }} ？</p>
      <div class="actions">
        <button class="ghost" @click="deleting = undefined" :disabled="busy">
          {{ uiText('保留文件') }}
        </button>
        <button class="ghost" @click="remove" :disabled="busy">{{ uiText('确认永久删除') }}</button>
      </div>
    </template>
    <div class="actions" v-else>
      <button class="ghost" @click="close" :disabled="busy && !pending">
        {{ uiText('关闭') }}
      </button>
      <button :class="rows ? 'ghost' : 'primary'" @click="scan" :disabled="busy">
        {{ busy ? uiText('比较中…') : uiText('比较目录') }}
      </button>
      <button class="primary" :disabled="busy || !capacity" v-if="rows" @click="queue">
        {{
          capacity < changes.length
            ? uiText('加入前 ') + capacity + uiText(' 项')
            : uiText('传输差异项')
        }}
      </button>
    </div>
  </dialog>
</template>
<style scoped>
.compare.panel {
  width: 640px;
}
section {
  max-height: 32vh;
  overflow: auto;
}
section div {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 9px 6px;
  border-bottom: 1px solid var(--line);
}
section span {
  flex: 1;
  overflow-wrap: anywhere;
}
section b {
  color: light-dark(#225b83, #a8c5df);
  font-weight: 400;
}
[data-kind='add'] b {
  color: var(--mint);
}
[data-kind='update'] b,
section button {
  color: light-dark(#835915, #ffc794);
}
</style>
