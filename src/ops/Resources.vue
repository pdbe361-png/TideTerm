<script setup lang="ts">
import { uiText, uiMessage, uiAction } from '../i18n'
import { ref, computed, watch } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import { useJob } from './jobs'
import Output from './Output.vue'
const props = defineProps<{ kind: 'docker' | 'systemd' }>()
const emit = defineEmits<{ lock: [v: boolean] }>()
const { running, connection, target, execute, reset, error, result, cancel } = useJob((v) =>
  emit('lock', v),
)
const docker = props.kind === 'docker',
  title = docker ? 'Docker 容器' : 'systemd 服务'
type Entry = { id: string; name: string; state: string; info: string }
type Change = 'start' | 'stop' | 'restart'
const changes: Record<Change, string> = { start: '启动', stop: '停止', restart: '重启' }
const rows = ref<Entry[]>(),
  query = ref(''),
  note = ref(''),
  pending = ref<{ entry: Entry; action: Change; id: string }>()
const shown = computed(() =>
  rows.value?.filter((p) =>
    [p.name, p.info, p.state, p.id]
      .join(' ')
      .toLowerCase()
      .includes(query.value.trim().toLowerCase()),
  ),
)
function parse(text: string) {
  const found: Entry[] = []
  const ids = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const parts = docker ? line.split('\t') : line.trim().split(/\s+/)
    if (parts.length < 4) continue
    const [id, name, state, extra, ...desc] = parts
    if (
      ids.has(id) ||
      !(docker ? /^[0-9a-f]{64}$/.test(id) : /^[a-z0-9][a-z0-9_@:.-]*\.service$/i.test(id))
    )
      continue
    ids.add(id)
    found.push({
      id,
      name: docker ? name : id,
      state,
      info: docker ? extra : extra + ' · ' + desc.join(' '),
    })
  }
  return found
}
watch(connection, () => {
  rows.value = pending.value = undefined
  note.value = ''
})
async function refresh() {
  const id = connection.value
  if (!id) return
  rows.value = undefined
  note.value = ''
  const out = await execute(id, { kind: props.kind, action: 'list', object: '' })
  if (!out || out.status !== 0) return
  rows.value = parse(out.stdout)
  if (out.truncated || out.stdout.trim().split('\n').filter(Boolean).length !== rows.value.length)
    note.value = '部分行超长或格式不受支持，未全部显示。'
  result.value = undefined
}
function change(entry: Entry, action: Change) {
  if (!connection.value) return
  reset()
  pending.value = { entry, action, id: connection.value }
}
async function confirm() {
  const req = pending.value
  if (!req) return
  pending.value = undefined
  const out = await execute(req.id, { kind: props.kind, action: req.action, object: req.entry.id })
  if (out?.status === 0) {
    await refresh()
    if (connection.value === req.id)
      note.value = changes[req.action] + '请求成功 · ' + req.entry.name + ' ' + note.value
  }
}
function logs(entry: Entry) {
  if (connection.value)
    void execute(connection.value, { kind: props.kind, action: 'logs', object: entry.id })
}
</script>
<template>
  <div class="op-row">
    <p class="grow">{{ target?.label || uiText('请先连接 SSH 会话。') }}</p>
    <button v-if="!pending" class="primary" :disabled="!connection || running" @click="refresh">
      <RefreshCw :size="14" />
      {{ uiText('刷新列表') }}
    </button>
  </div>
  <template v-if="pending">
    <h3>
      {{ uiMessage(changes[pending.action]) }}{{ uiMessage(title) }} · {{ pending.entry.name }}
    </h3>
    <pre>{{ pending.entry.id }}</pre>
    <p>{{ uiText('此操作可能中断业务。请核对上方主机、对象和动作。执行时使用当前账户权限。') }}</p>
    <div class="op-actions">
      <button class="ghost" @click="pending = undefined">{{ uiText('取消') }}</button>
      <button class="danger" @click="confirm">
        {{ uiAction('确认', changes[pending.action]) }}
      </button>
    </div>
  </template>
  <template v-else>
    <p v-if="note" role="status">{{ uiMessage(note) }}</p>
    <div v-if="rows" class="op-row">
      <input class="grow" v-model="query" :placeholder="uiText('筛选名称、状态或描述')" />
      <span class="counter">{{ shown?.length }} / {{ rows.length }}</span>
    </div>
    <div class="op-list">
      <p v-if="!rows" class="hint">
        {{ uiText('点击刷新列表读取') }} {{ uiMessage(title)
        }}{{ uiText('。查看日志会读取末尾 80 行。') }}
      </p>
      <p v-else-if="!shown?.length" class="hint">{{ uiText('没有匹配的对象。') }}</p>
      <div v-for="r in shown" :key="r.id" class="op-item">
        <div class="grow min-w-0" :title="r.id">
          <b class="block truncate">{{ r.name }}</b>
          <small class="block truncate">{{ r.info }}</small>
        </div>
        <span :class="{ counter: ['running', 'active'].includes(r.state) }">{{ r.state }}</span>
        <button class="ghost" :disabled="running" @click="logs(r)">{{ uiText('日志') }}</button>
        <button
          v-for="(name, key) in changes"
          :key="key"
          :aria-label="uiMessage(name) + ' ' + r.name"
          :disabled="running"
          @click="change(r, key)"
        >
          {{ uiMessage(name) }}
        </button>
      </div>
    </div>
  </template>
  <Output :result="result" :error="error" :running="running" @cancel="cancel" />
</template>
