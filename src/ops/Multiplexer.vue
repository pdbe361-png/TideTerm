<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { uiText } from '../i18n'
import { useJob } from './jobs'
import { useSessions } from '../sessions/store'
import { isReadOnly } from '../ipc'
import { quoted } from '../files/paths'
import Output from './Output.vue'

const emit = defineEmits<{
  lock: [value: boolean]
  attach: [connection: string, command: string]
}>()
const { running, connection, target, execute, reset, result, error, cancel } = useJob((v) =>
  emit('lock', v),
)
const sessions = useSessions()
type Tool = 'tmux' | 'screen'
type Row = { id: string; attached: boolean; windows?: number }
const tool = ref<Tool>('tmux'),
  rows = ref<Row[]>(),
  selected = ref<Row>(),
  note = ref('')
const writable = computed(
  () => !!sessions.active && !isReadOnly(sessions.active.target) && !sessions.active.masked,
)
const command = computed(() =>
  !selected.value
    ? ''
    : tool.value === 'tmux'
      ? 'tmux attach-session -t ' + quoted('=' + selected.value.id)
      : 'screen ' + (selected.value.attached ? '-x ' : '-r ') + quoted(selected.value.id),
)
function clear() {
  rows.value = selected.value = undefined
  note.value = ''
  reset()
}
watch([connection, tool], clear)
function parse(value: string) {
  const found = new Map<string, Row>()
  for (const line of value.split(/\r?\n/)) {
    if (tool.value === 'tmux') {
      const [name, attached, windows, extra] = line.split('\t')
      if (
        extra === undefined &&
        /^[a-zA-Z0-9_][\w.-]{0,119}$/.test(name) &&
        /^\d{1,9}$/.test(attached) &&
        /^\d{1,9}$/.test(windows)
      )
        found.set(name, { id: name, attached: Number(attached) > 0, windows: Number(windows) })
    } else {
      const match = /^\s*(\d+\.[\w.-]{1,116})\s+[^\r\n]*\((Attached|Detached)\)\s*$/i.exec(line)
      if (match)
        found.set(match[1], { id: match[1], attached: match[2].toLowerCase() === 'attached' })
    }
    if (found.size >= 200) break
  }
  return [...found.values()]
}
async function scan() {
  const id = connection.value
  if (!id || running.value) return
  clear()
  const out = await execute(id, { kind: 'multiplexer', tool: tool.value })
  if (!out || connection.value !== id) return
  rows.value = parse(out.stdout)
  if (out.truncated) note.value = '会话列表已截断。'
  else if (!rows.value.length)
    note.value = '未找到可识别会话，请确认远端已安装对应工具并有访问权限。'
  if (rows.value.length) result.value = undefined
}
function attach() {
  if (!connection.value || !writable.value || running.value || !selected.value || !command.value)
    return
  emit('attach', connection.value, command.value)
}
</script>

<template>
  <div class="op-row">
    <p class="grow">{{ target?.label || uiText('请先连接 SSH 会话。') }}</p>
    <select v-model="tool" :disabled="running" :aria-label="uiText('终端复用工具')">
      <option value="tmux">tmux</option>
      <option value="screen">screen</option>
    </select>
    <button :disabled="!connection || running" class="primary" @click="scan">
      {{ uiText('检测已有远端会话') }}
    </button>
    <button v-if="running" @click="cancel">{{ uiText('取消') }}</button>
  </div>
  <p>{{ uiText('通过当前已认证的 SSH 连接读取已有会话。断线恢复后需要重新检测。') }}</p>
  <p v-if="error" role="alert">{{ uiText(error) }}</p>
  <p v-if="note" role="status">{{ uiText(note) }}</p>
  <div v-if="rows?.length" class="op-list">
    <div v-for="row in rows" :key="row.id" class="op-item">
      <code class="grow">{{ row.id }}</code>
      <small>
        {{ uiText(row.attached ? '已有客户端连接' : '未附着') }}
        <span v-if="row.windows">· {{ row.windows }} {{ uiText('个窗口') }}</span>
      </small>
      <button :disabled="!writable || running" @click="selected = row">
        {{ uiText('连接此会话') }}
      </button>
    </div>
  </div>
  <section v-if="selected" class="multiplexer-review" :aria-label="uiText('核对复用会话')">
    <h3>{{ uiText('核对复用会话') }} · {{ target?.label }}</h3>
    <pre>{{ command }}</pre>
    <p>{{ uiText('确认后将连接命令填入当前会话的命令栏，核对并发送即可。') }}</p>
    <div class="op-actions">
      <button class="ghost" @click="selected = undefined">{{ uiText('取消') }}</button>
      <button class="primary" :disabled="!writable" @click="attach">
        {{ uiText('确认并填入命令栏') }}
      </button>
    </div>
  </section>
  <Output v-if="result && !rows?.length" :result="result" :error="''" :running="false" />
</template>
<style scoped>
.multiplexer-review {
  display: grid;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.multiplexer-review pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
