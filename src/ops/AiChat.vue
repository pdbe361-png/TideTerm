<script setup lang="ts">
import { ref, computed, watch, inject, onMounted, onBeforeUnmount } from 'vue'
import { Channel, invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { useSessions } from '../sessions/store'
import { captureKey } from './analysis'
import { copyText } from '../stability/clipboard'
import { Sparkles, Square, Send, Clipboard } from 'lucide-vue-next'
type Settings = {
  enabled: boolean
  baseUrl: string
  model: string
  timeoutSeconds: number
  maxChars: number
  stream: boolean
}
type Status = { settings: Settings; revision: number; hasKey: boolean }
type Preview = {
  token: string
  endpoint: string
  payload: string
  masked: number
  chars: number
  expiresSeconds: number
  hasKey: boolean
}
type Message = { role: 'user' | 'assistant'; content: string; connection?: string }
type Id = { tabId: string; connectionId: string }
const props = defineProps<{ draft?: string }>()
const emit = defineEmits<{ attach: [connection: string, command: string] }>()
const s = useSessions(),
  read = inject(captureKey)!
const status = ref<Status>(),
  key = ref(''),
  clearKey = ref(false),
  question = ref(''),
  context = ref(props.draft || '')
const target = ref<Id>(),
  bound = ref(''),
  history = ref<Message[]>([]),
  withHistory = ref(true)
const preview = ref<Preview>(),
  answer = ref(''),
  busy = ref(false),
  streaming = ref(false),
  err = ref(''),
  notice = ref(''),
  configOpen = ref(false)
let serial = 0,
  disposed = false,
  inFlight = ''
const canFill = computed(
  () =>
    s.active?.target.type === 'ssh' &&
    s.active.phase === 'online' &&
    !s.active.masked &&
    !s.active.dormant,
)
const commands = (text: string) =>
  [
    ...text.matchAll(
      /\x60{3}(?:bash|sh|shell|zsh|console|powershell)?\s*\r?\n([^\x60]{1,4096})\r?\n\x60{3}/gi,
    ),
  ]
    .map((m) => m[1].trim())
    .filter((c) => !!c && !/[\r\n\x00-\x1f]/.test(c))
    .slice(0, 12)
function explain(e: unknown) {
  const errors: Record<string, string> = {
    invalid: 'API 地址或模型设置无效',
    stale: '请求预览已失效，请重新预览',
    disabled: '请先启用并保存 AI 服务设置',
    vault: 'API 密钥读取或保存失败，请重新设置',
    large: '内容超过设置的上下文上限，请缩短后重试',
    network: '连接 AI 服务失败',
    timeout: 'AI 请求超时',
    aiAuth: 'AI 服务鉴权失败，请核对 API 密钥',
    aiRate: 'AI 服务请求频率或额度受限',
    aiModel: 'AI 接口或模型不支持此次请求',
    aiFormat: 'AI 服务响应格式不完整',
    aiHttp: 'AI 服务返回错误',
    cancel: 'AI 请求已取消',
    busy: 'AI 请求数已达上限',
    locked: '应用已锁定',
  }
  err.value = errors[String(e)] || 'AI 操作失败，请重试'
}
async function load() {
  try {
    status.value = await invoke<Status>('ai_settings')
    configOpen.value = !status.value?.settings.enabled
  } catch (e) {
    explain(e)
  }
}
async function cancel() {
  const token = inFlight || preview.value?.token
  serial++
  preview.value = undefined
  inFlight = ''
  busy.value = streaming.value = false
  if (token) await invoke('ai_cancel', { token }).catch(() => {})
}
async function save() {
  if (!status.value || busy.value) return
  await cancel()
  busy.value = true
  err.value = notice.value = ''
  try {
    status.value = await invoke<Status>('ai_save', {
      settings: status.value.settings,
      revision: status.value.revision,
      apiKey: key.value || null,
      clearKey: clearKey.value,
    })
    notice.value = 'AI 服务设置已保存'
    configOpen.value = false
  } catch (e) {
    explain(e)
  } finally {
    key.value = ''
    clearKey.value = false
    busy.value = false
  }
}
function removeContext() {
  context.value = ''
  target.value = undefined
  void cancel()
}
function changeTarget(event: Event) {
  const active = s.active
  target.value =
    (event.target as HTMLSelectElement).value && active
      ? { tabId: active.tabId, connectionId: active.connectionId }
      : undefined
  void cancel()
}
function capture(selectionOnly: boolean) {
  const sample = read()
  if (!sample || (selectionOnly && sample.scope !== '终端选区')) {
    err.value = '请先在当前终端选中文字，或手动输入错误信息。'
    return
  }
  const value = sample.lines.join('\n')
  context.value = value.slice(0, Math.min(status.value?.settings.maxChars ?? 16000, 65536))
  const active = s.active
  target.value =
    active?.target.type === 'ssh' && active.phase === 'online' && !active.masked
      ? { tabId: active.tabId, connectionId: active.connectionId }
      : undefined
}
async function prepare(test = false) {
  if (busy.value || !status.value?.settings.enabled || (!test && !question.value.trim())) return
  await cancel()
  busy.value = true
  err.value = notice.value = ''
  const current = ++serial
  try {
    const conversation = withHistory.value
      ? history.value
          .slice(-10)
          .map(({ role, content }) => ({ role, content: content.slice(0, 16000) }))
      : []
    const result = await invoke<Preview>('ai_prepare', {
      question: question.value,
      context: context.value,
      history: conversation,
      id: target.value || null,
      test,
    })
    if (disposed || current !== serial) {
      if (result?.token) await invoke('ai_cancel', { token: result.token }).catch(() => {})
      return
    }
    preview.value = result
    bound.value = target.value?.connectionId || ''
  } catch (e) {
    if (!disposed) explain(e)
  } finally {
    if (current === serial) busy.value = false
  }
}
async function send() {
  const request = preview.value
  if (!request || busy.value) return
  busy.value = streaming.value = true
  answer.value = ''
  err.value = notice.value = ''
  inFlight = request.token
  preview.value = undefined
  const current = ++serial,
    connection = bound.value
  const payload = JSON.parse(request.payload) as { messages: { role: string; content: string }[] }
  const submitted = payload.messages.at(-1)?.content ?? question.value
  const events = new Channel<{ type: 'delta'; text: string }>((e) => {
    if (!disposed && serial === current && e.type === 'delta') answer.value += e.text
  })
  try {
    const result = await invoke<string>('ai_send', { token: request.token, onEvent: events })
    if (current !== serial || disposed) return
    history.value = [
      ...history.value,
      { role: 'user' as const, content: submitted },
      { role: 'assistant' as const, content: result, connection },
    ].slice(-10)
    question.value = ''
    answer.value = ''
    notice.value = 'AI 响应完成'
  } catch (e) {
    if (current === serial && !disposed) explain(e)
  } finally {
    if (current === serial) {
      busy.value = streaming.value = false
      inFlight = ''
    }
  }
}
watch([question, context, withHistory], () => {
  if (preview.value) void cancel()
})
watch(
  () => s.active?.connectionId,
  () => {
    if (target.value) {
      void cancel()
      target.value = undefined
      context.value = ''
    }
  },
)
function fill(connection: string | undefined, command: string) {
  if (connection && canFill.value && s.active?.connectionId === connection)
    emit('attach', connection, command)
}
function reset() {
  void cancel()
  history.value = []
  answer.value = ''
  question.value = ''
  context.value = ''
  target.value = undefined
  err.value = notice.value = ''
}
onMounted(load)
onBeforeUnmount(() => {
  disposed = true
  void cancel()
  key.value = ''
})
</script>
<template>
  <details
    class="ai-card"
    :open="configOpen"
    @toggle="configOpen = ($event.target as HTMLDetailsElement).open"
  >
    <summary>
      {{ uiText('AI 服务设置') }}
      <small v-if="status">
        {{ status.settings.enabled ? uiText('已启用') : uiText('已停用') }} ·
        {{ status.settings.model }}
      </small>
    </summary>
    <template v-if="status">
      <label class="check">
        <input type="checkbox" v-model="status.settings.enabled" :disabled="busy" />
        {{ uiText('启用 AI API') }}
      </label>
      <div class="ai-grid">
        <label class="field">
          {{ uiText('API 基础地址') }}
          <input
            v-model="status.settings.baseUrl"
            type="url"
            :aria-label="uiText('API 基础地址')"
            placeholder="https://api.openai.com/v1"
            :disabled="busy"
          />
        </label>
        <label class="field">
          {{ uiText('模型名称') }}
          <input
            v-model="status.settings.model"
            :aria-label="uiText('模型名称')"
            :disabled="busy"
            placeholder="model-id"
          />
        </label>
        <label class="field">
          {{ uiText('API 密钥') }}
          <input
            v-model="key"
            :aria-label="uiText('API 密钥')"
            type="password"
            autocomplete="new-password"
            :placeholder="status.hasKey ? uiText('已保存，可留空') : uiText('按服务要求填写')"
            :disabled="busy || clearKey"
          />
        </label>
        <label class="check">
          <input type="checkbox" v-model="clearKey" :disabled="busy" />
          {{ uiText('清除已保存密钥') }}
        </label>
        <label class="field">
          {{ uiText('请求超时（秒）') }}
          <input
            type="number"
            min="5"
            max="180"
            v-model.number="status.settings.timeoutSeconds"
            :disabled="busy"
          />
        </label>
        <label class="field">
          {{ uiText('上下文字符上限') }}
          <input
            type="number"
            min="1024"
            max="65536"
            v-model.number="status.settings.maxChars"
            :disabled="busy"
          />
        </label>
      </div>
      <div class="op-row">
        <label class="check">
          <input type="checkbox" v-model="status.settings.stream" :disabled="busy" />
          {{ uiText('流式输出') }}
        </label>
        <span class="grow"></span>
        <button :disabled="busy" @click="save">{{ uiText('保存 AI 设置') }}</button>
        <button :disabled="busy || !status.settings.enabled" @click="prepare(true)">
          {{ uiText('测试连接') }}
        </button>
      </div>
      <small>
        {{ uiText('兼容 Chat Completions API，也支持本机回环地址。密钥保存在 Windows 凭据库。') }}
      </small>
    </template>
  </details>
  <div class="op-row">
    <b class="grow">
      <Sparkles :size="17" />
      {{ uiText('AI 运维对话') }}
    </b>
    <button :disabled="busy" @click="reset">{{ uiText('新对话') }}</button>
  </div>
  <div class="ai-conversation">
    <p v-if="!history.length && !answer" class="hint">
      {{ uiText('可以询问报错原因、日志含义或命令用法。发送前会显示完整脱敏请求。') }}
    </p>
    <div v-for="(msg, i) in history" :key="i" class="ai-message" :data-role="msg.role">
      <strong>{{ msg.role === 'user' ? uiText('你') : uiText('AI 助手') }}</strong>
      <pre>{{ msg.content }}</pre>
      <div v-if="msg.role === 'assistant'" class="op-row ai-wrap">
        <button @click="copyText(msg.content)">
          <Clipboard :size="13" />
          {{ uiText('复制回复') }}
        </button>
        <template v-for="command in commands(msg.content)" :key="command">
          <button @click="copyText(command)">
            {{ uiText('复制命令') }} · {{ command.slice(0, 60) }}
          </button>
          <button
            :disabled="!msg.connection || s.active?.connectionId !== msg.connection || !canFill"
            @click="fill(msg.connection, command)"
          >
            {{ uiText('填入命令栏') }}
          </button>
        </template>
      </div>
    </div>
    <div v-if="answer" class="ai-message" data-role="assistant">
      <strong>
        {{ uiText('AI 助手') }}
        <small v-if="streaming">· {{ uiText('正在生成') }}</small>
      </strong>
      <pre>{{ answer }}</pre>
    </div>
  </div>
  <div class="op-row ai-wrap">
    <button :disabled="busy" @click="capture(true)">{{ uiText('读取终端选区') }}</button>
    <button :disabled="busy" @click="capture(false)">{{ uiText('读取最近终端输出') }}</button>
    <button :disabled="busy || !context" @click="removeContext">
      {{ uiText('移除上下文') }}
    </button>

    <select
      v-if="canFill"
      :aria-label="uiText('关联终端')"
      :value="target?.connectionId || ''"
      @change="changeTarget"
    >
      <option value="">{{ uiText('通用问题') }}</option>
      <option :value="s.active?.connectionId">{{ s.active?.name }}</option>
    </select>
    <label class="check">
      <input type="checkbox" v-model="withHistory" :disabled="busy" />
      {{ uiText('携带对话历史') }}
    </label>
  </div>
  <textarea
    v-if="context"
    rows="4"
    v-model="context"
    :aria-label="uiText('AI 上下文')"
    :disabled="busy"
    spellcheck="false"
  />
  <textarea
    v-model="question"
    rows="3"
    :aria-label="uiText('向 AI 提问')"
    :placeholder="uiText('向 AI 提问')"
    :disabled="busy"
    maxlength="16384"
  />
  <div class="op-row">
    <small class="grow">{{ context.length }} {{ uiText('上下文字符') }}</small>
    <button v-if="busy" @click="cancel">
      <Square :size="14" />
      {{ uiText('取消请求') }}
    </button>
    <button
      class="primary"
      :disabled="busy || !question.trim() || !status?.settings.enabled"
      @click="prepare()"
    >
      <Send :size="14" />
      {{ uiText('预览发送内容') }}
    </button>
  </div>
  <div v-if="preview" class="ai-card" role="region" :aria-label="uiText('AI 请求预览')">
    <b>{{ uiText('AI 请求预览') }}</b>
    <p>
      {{ preview.endpoint }} · {{ preview.chars }} {{ uiText('字符') }} · {{ preview.masked }}
      {{ uiText('处脱敏') }}
    </p>
    <small>{{ uiText('请检查以下将发送给所选服务的完整请求。预览有效期 120 秒。') }}</small>
    <pre class="ai-preview">{{ JSON.stringify(JSON.parse(preview.payload), null, 2) }}</pre>
    <div class="op-row">
      <button @click="cancel">{{ uiText('取消') }}</button>
      <button class="primary" @click="send" :disabled="busy">{{ uiText('确认发送') }}</button>
    </div>
  </div>
  <p v-if="err" role="alert">{{ uiText(err) }}</p>
  <p v-if="notice" role="status">{{ uiText(notice) }}</p>
</template>
<style scoped>
.op-row {
  flex-wrap: wrap;
}
.ai-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 12px;
  display: block;
}
.ai-card summary {
  cursor: pointer;
  font-weight: 600;
}
.ai-card summary small {
  margin-left: 8px;
  font-weight: 400;
}
.ai-card .check,
.ai-card .op-row {
  margin: 10px 0;
}
.ai-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
.ai-wrap {
  flex-wrap: wrap;
}
.ai-conversation {
  flex: 1 0 180px;
  max-height: 430px;
  overflow: auto;
  border: 1px solid var(--line);
  padding: 12px;
  border-radius: 8px;
  user-select: text;
}
.ai-message {
  margin: 0 0 12px;
  padding: 10px 12px;
  border-radius: 8px;
  background: light-dark(#e8eef6, #172434);
}
.ai-message[data-role='user'] {
  margin-left: 12%;
  background: light-dark(#e5f2ef, #183431);
}
.ai-message pre,
.ai-preview {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font:
    13px/1.6 Consolas,
    'Microsoft YaHei UI',
    monospace;
  margin: 8px 0;
}
.ai-preview {
  max-height: 240px;
  overflow: auto;
  background: light-dark(#e9eff6, #0b121a);
  padding: 10px;
  border-radius: 5px;
  user-select: text;
}
@media (max-width: 900px) {
  .ai-grid {
    grid-template-columns: 1fr;
  }
}
</style>
