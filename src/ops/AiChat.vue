<script setup lang="ts">
import {
  ref,
  computed,
  watch,
  inject,
  onMounted,
  onBeforeUnmount,
  nextTick,
  defineAsyncComponent,
} from 'vue'
import { Channel, invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { uid, useSessions } from '../sessions/store'
import { isReadOnly } from '../ipc'
import { useOps } from './store'
import AiHistoryPanel from './AiHistoryPanel.vue'
const AiMarkdown = defineAsyncComponent(() => import('./AiMarkdown.vue'))
import {
  recentMessages,
  scopeFromKey,
  scopeKey,
  type ChatConversation,
  type ChatMessage,
  type ChatScope,
  type ChatSummary,
} from './aiHistory'
import { captureKey } from './analysis'
import { copyText } from '../stability/clipboard'
import {
  Sparkles,
  Square,
  Send,
  Clipboard,
  Eye,
  Settings2,
  ArrowLeft,
  Plus,
  History,
  RefreshCw,
} from 'lucide-vue-next'
import { isLocked } from '../stability/security'
type Settings = {
  enabled: boolean
  baseUrl: string
  model: string
  timeoutSeconds: number
  maxChars: number
  stream: boolean
}
type Status = {
  id: string
  name: string
  settings: Settings
  revision: number
  hasKey: boolean
  models: string[]
}
type ServiceSummary = { id: string; name: string; model: string; enabled: boolean }
type Selection = { profile: string; model: string }
type Services = { profiles: ServiceSummary[]; selection: Selection }
type Preview = {
  token: string
  endpoint: string
  payload: string
  masked: number
  chars: number
  expiresSeconds: number
  hasKey: boolean
  profileId: string
  model: string
  test: boolean
}
type Id = { tabId: string; connectionId: string }
const props = defineProps<{
  draft?: string
  draftVersion?: number
  draftId?: Id
  docked?: boolean
}>()
const emit = defineEmits<{ attach: [connection: string, command: string] }>()
const s = useSessions(),
  ops = useOps(),
  read = inject(captureKey)!
const status = ref<Status>(),
  services = ref<ServiceSummary[]>([]),
  model = ref(''),
  saved = ref(''),
  addingService = ref(false),
  newService = ref(''),
  removingService = ref(false),
  key = ref(''),
  clearKey = ref(false),
  question = ref(''),
  context = ref(props.draft || '')
const target = ref<Id>(),
  bound = ref(''),
  history = ref<ChatMessage[]>([]),
  withHistory = ref(true)
const recordHistory = ref(false),
  historyReady = ref(false),
  historyVisible = ref(false),
  historyRefresh = ref(0),
  historyWarning = ref(''),
  conversationId = ref(''),
  conversationRevision = ref(0),
  conversationTitle = ref(''),
  scope = ref<ChatScope>({ kind: 'general' }),
  scopeChosen = ref(false),
  testResponse = ref('')
const pendingQuestion = ref('')
// Render the submitted, redacted text while the original draft stays available for retries.
const questionDraft = computed({
  get: () => (pendingQuestion.value ? '' : question.value),
  set: (value: string) => {
    question.value = value
  },
})
function displayedQuestion(text: string) {
  const marker = '\n\n<untrusted-excerpt>\n'
  const end = '\n</untrusted-excerpt>'
  const start = text.indexOf(marker)
  if (start < 0 || !text.endsWith(end)) return { text, excerpt: '' }
  return { text: text.slice(0, start), excerpt: text.slice(start + marker.length, -end.length) }
}
const dialogue = computed(() => {
  const messages: ChatMessage[] = pendingQuestion.value
    ? [...history.value, { role: 'user', content: pendingQuestion.value }]
    : history.value
  return messages.map((msg) => ({
    ...msg,
    ...(msg.role === 'user' ? displayedQuestion(msg.content) : { text: msg.content, excerpt: '' }),
  }))
})
const preview = ref<Preview>(),
  answer = ref(''),
  busy = ref(false),
  requestBusy = ref(false),
  streaming = ref(false),
  err = ref(''),
  notice = ref(''),
  configOpen = ref(false)
const catalogDraft = ref<string[]>()
const settingsScroll = ref<HTMLElement>()
const settingsToggle = ref<HTMLButtonElement>()
const confirmLeave = ref(false)
const ready = computed(() => !!status.value?.settings.enabled && !!model.value)
const canSubmit = computed(
  () =>
    ready.value &&
    !configOpen.value &&
    !busy.value &&
    !dirty.value &&
    !preview.value &&
    !isLocked.value &&
    historyReady.value &&
    !!question.value.trim(),
)
const questionBox = ref<HTMLTextAreaElement>()
const conversationBox = ref<HTMLElement>()
const following = ref(true)
const contextExpanded = ref(!!props.draft)
let scrollFrame = 0
let serial = 0,
  disposed = false,
  inFlight = ''
const canBind = computed(
  () =>
    s.active?.target.type === 'ssh' &&
    s.active.phase === 'online' &&
    !s.active.masked &&
    !s.active.dormant,
)
const canFill = computed(() => canBind.value && !!s.active && !isReadOnly(s.active.target))
function suggestedScope(): ChatScope {
  const active = s.active
  const profile = active?.target.type === 'ssh' ? active.target.profile.id : ''
  if (ops.project && (!profile || ops.project.detail.members.includes(profile)))
    return { kind: 'project', id: ops.project.id }
  if (profile && s.profiles.some((item) => item.id === profile))
    return { kind: 'session', id: profile }
  return { kind: 'general' }
}
const scopes = computed(() => {
  const options = [
    { key: 'general', label: uiText('通用对话') },
    ...ops.projects.map((project) => ({
      key: 'project:' + project.id,
      label: uiText('项目') + ' · ' + project.name,
    })),
    ...s.profiles.map((profile) => ({
      key: 'session:' + profile.id,
      label: uiText('会话') + ' · ' + profile.name + (profile.group ? ' · ' + profile.group : ''),
    })),
  ]
  const key = scopeKey(scope.value)
  if (!options.some((option) => option.key === key))
    options.push({
      key,
      label: uiText(scope.value.kind === 'session' ? '已移除会话' : '已移除项目'),
    })
  return options
})
function associateScope() {
  if (!conversationId.value && !scopeChosen.value) scope.value = suggestedScope()
}
function selectScope(value: string) {
  if (conversationId.value || busy.value) return
  scope.value = scopeFromKey(value)
  scopeChosen.value = true
}
const settingsSignature = () =>
  status.value ? JSON.stringify({ settings: status.value.settings, name: status.value.name }) : ''
const dirty = computed(() => settingsSignature() !== saved.value || !!key.value || clearKey.value)
const availableModels = computed(() => [
  ...new Set(
    [status.value?.settings.model || '', model.value, ...(status.value?.models || [])].filter(
      Boolean,
    ),
  ),
])
const quickQuestions = [
  { label: '解释选区', text: '请解释所选终端内容，指出关键字段及其含义。', capture: 'selection' },
  {
    label: '排查错误',
    text: '请分析报错的原因，给出分步骤的排查建议和相关命令。',
    capture: 'recent',
  },
  {
    label: '生成命令',
    text: '请根据以下需求生成合适的 Linux 命令并解释参数。\n需求：',
    capture: '',
  },
  {
    label: '总结日志',
    text: '请总结最近日志中的主要事件、异常及可验证的线索。',
    capture: 'recent',
  },
] as const
function quickQuestion(item: (typeof quickQuestions)[number]) {
  if (busy.value) return
  if (item.capture && !capture(item.capture === 'selection')) return
  question.value = uiText(item.text)
  void nextTick(() => {
    questionBox.value?.focus()
    questionBox.value?.setSelectionRange(question.value.length, question.value.length)
  })
}
function questionKey(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return
  event.stopPropagation()
  if (event.shiftKey || event.altKey) return
  event.preventDefault()
  if (!event.repeat && canSubmit.value) void prepare('send')
}
function chatScrolled() {
  const box = conversationBox.value
  if (box) following.value = box.scrollHeight - box.scrollTop - box.clientHeight < 56
}
function chatBottom(force = false) {
  if (!force && !following.value) return
  following.value = true
  cancelAnimationFrame(scrollFrame)
  scrollFrame = requestAnimationFrame(() => {
    const box = conversationBox.value
    if (box && following.value) box.scrollTop = box.scrollHeight
  })
}
watch([answer, () => history.value.length, conversationId], () => chatBottom(), { flush: 'post' })
async function copyReply(text: string) {
  try {
    await copyText(text)
    notice.value = '已复制到剪贴板'
  } catch {
    err.value = '无法写入剪贴板'
  }
}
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
    profileLimit: 'AI 服务配置已达 32 个上限',
    profileName: 'AI 服务名称已存在',
    storage: 'AI 设置读取或保存失败',
    historyDisabled: '对话历史记录已在其他窗口关闭',
    historyLimit: '对话历史容量已达上限',
    historyUnreadable: '无法解密 AI 对话历史',
  }
  err.value = errors[String(e)] || 'AI 操作失败，请重试'
}
async function load() {
  try {
    const result = await invoke<Services>('ai_profiles')
    if (disposed) return
    services.value = result.profiles
    const current = await invoke<Status>('ai_settings', { profileId: result.selection.profile })
    if (disposed) return
    status.value = current
    model.value = result.selection.model || current.settings.model
    saved.value = settingsSignature()
    key.value = ''
    clearKey.value = false
  } catch (e) {
    explain(e)
  }
}
async function refreshServices() {
  const result = await invoke<Services>('ai_profiles')
  if (!disposed) services.value = result.profiles
}
async function selectService(profileId: string) {
  if (busy.value || dirty.value || profileId === status.value?.id) return
  await cancel()
  busy.value = true
  err.value = notice.value = ''
  try {
    const current = await invoke<Status>('ai_settings', { profileId })
    const choice = await invoke<Selection>('ai_profile_select', { profile: profileId, model: '' })
    if (disposed) return
    status.value = current
    model.value = choice.model
    withHistory.value = false
    saved.value = settingsSignature()
    removingService.value = addingService.value = false
  } catch (e) {
    explain(e)
  } finally {
    busy.value = false
  }
}
async function selectModel(value: string) {
  if (!status.value || busy.value || dirty.value || !value || model.value === value) return
  await cancel()
  busy.value = true
  err.value = notice.value = ''
  try {
    const choice = await invoke<Selection>('ai_profile_select', {
      profile: status.value.id,
      model: value,
    })
    if (!disposed) model.value = choice.model
  } catch (e) {
    explain(e)
  } finally {
    busy.value = false
  }
}
async function createService() {
  if (!newService.value.trim() || dirty.value || busy.value) return
  await cancel()
  busy.value = true
  err.value = notice.value = ''
  try {
    const current = await invoke<Status>('ai_profile_create', { name: newService.value })
    await invoke('ai_profile_select', { profile: current.id, model: '' })
    if (disposed) return
    await refreshServices()
    status.value = current
    model.value = current.settings.model
    withHistory.value = false
    saved.value = settingsSignature()
    newService.value = ''
    addingService.value = false
    configOpen.value = true
    notice.value = '已新建 AI 服务'
  } catch (e) {
    explain(e)
  } finally {
    busy.value = false
  }
}
function toggleAddService() {
  addingService.value = !addingService.value
  removingService.value = false
}
function toggleRemoveService() {
  removingService.value = !removingService.value
  addingService.value = false
}
async function removeService() {
  const current = status.value
  if (!current || current.id === 'default' || busy.value || dirty.value) return
  await cancel()
  busy.value = true
  try {
    await invoke('ai_profile_delete', { profile: current.id, revision: current.revision })
    await load()
    notice.value = '已删除 AI 服务'
  } catch (e) {
    await load()
    explain(e)
  } finally {
    removingService.value = false
    busy.value = false
  }
}
async function discardSettings() {
  if (!status.value || busy.value) return
  await cancel()
  try {
    status.value = await invoke<Status>('ai_settings', { profileId: status.value.id })
    saved.value = settingsSignature()
    key.value = ''
    clearKey.value = false
    catalogDraft.value = status.value.models
    err.value = notice.value = ''
  } catch (e) {
    explain(e)
  }
}
// Discard the temporary catalog as soon as its address or credential changes.
watch([() => status.value?.id, () => status.value?.settings.baseUrl, key, clearKey], () => {
  catalogDraft.value = !dirty.value ? status.value?.models : undefined
})
async function toggleConfig() {
  if (busy.value) return
  if (configOpen.value && dirty.value) {
    confirmLeave.value = !confirmLeave.value
    return
  }
  if (preview.value) await cancel()
  err.value = notice.value = ''
  configOpen.value = !configOpen.value
  await nextTick()
  if (configOpen.value) settingsScroll.value?.focus()
  else settingsToggle.value?.focus()
}
async function discardAndReturn() {
  await discardSettings()
  if (!dirty.value) configOpen.value = false
}
async function discoverModels() {
  const current = status.value
  if (!current || busy.value || !current.settings.baseUrl.trim()) return
  const draft =
    dirty.value || !current.settings.enabled
      ? { baseUrl: current.settings.baseUrl, apiKey: key.value || null, clearKey: clearKey.value }
      : null
  await cancel()
  busy.value = true
  err.value = notice.value = ''
  try {
    const result = await invoke<{ models: string[]; truncated: boolean }>('ai_models', {
      profileId: current.id,
      revision: current.revision,
      draft,
    })
    if (disposed || status.value?.id !== current.id || isLocked.value || !configOpen.value) return
    notice.value = result.truncated ? '模型目录已达到显示上限' : '模型列表已刷新'
    if (!result.models.length) notice.value = '服务未返回可选模型，请手动填写模型 ID'
    catalogDraft.value = result.models
    if (draft) return
    status.value.models = result.models
    if (model.value !== current.settings.model && !result.models.includes(model.value)) {
      const choice = await invoke<Selection>('ai_profile_select', {
        profile: current.id,
        model: current.settings.model,
      })
      model.value = choice.model
    }
  } catch (e) {
    if (!disposed) explain(e)
  } finally {
    busy.value = false
  }
}
async function cancel() {
  const token = inFlight || preview.value?.token
  if (requestBusy.value) answer.value = pendingQuestion.value = ''
  serial++
  preview.value = undefined
  inFlight = ''
  busy.value = streaming.value = false
  requestBusy.value = false
  if (token) await invoke('ai_cancel', { token }).catch(() => {})
}
async function loadHistoryPolicy() {
  try {
    recordHistory.value = await invoke<boolean>('ai_history_policy', { record: null })
  } catch (e) {
    if (!disposed) explain(e)
  } finally {
    historyReady.value = true
  }
}
async function changeHistoryPolicy(event: Event) {
  if (busy.value) return
  const enabled = (event.target as HTMLInputElement).checked
  await cancel()
  try {
    recordHistory.value = await invoke<boolean>('ai_history_policy', { record: enabled })
    historyWarning.value = ''
  } catch (e) {
    await loadHistoryPolicy()
    explain(e)
  }
}
async function restoreConversation(id: string, remember = true) {
  if (busy.value || isLocked.value) return
  await cancel()
  busy.value = true
  const current = ++serial
  try {
    const record = await invoke<ChatConversation>('ai_history_get', { id })
    if (disposed || current !== serial || isLocked.value) return
    history.value = record.messages
    following.value = true
    conversationId.value = record.summary.id
    conversationRevision.value = record.summary.revision
    conversationTitle.value = record.summary.title
    scope.value = record.summary.scope
    scopeChosen.value = true
    target.value = undefined
    context.value = question.value = answer.value = testResponse.value = ''
    withHistory.value = record.messages.at(-1)?.service === status.value?.id
    historyWarning.value = err.value = notice.value = ''
    if (remember) await invoke('ai_history_recent', { select: id })
  } catch (e) {
    if (!disposed && current === serial) explain(e)
  } finally {
    if (current === serial) busy.value = false
  }
}
function renamedConversation(summary: ChatSummary) {
  if (conversationId.value === summary.id) {
    conversationRevision.value = summary.revision
    conversationTitle.value = summary.title
  }
}
function deletedConversation(id: string) {
  if (id === conversationId.value) reset()
}
async function startNew() {
  await cancel()
  reset()
  if (!isLocked.value) await invoke('ai_history_recent', { select: '' }).catch(() => {})
}
async function save() {
  if (!status.value || busy.value) return
  await cancel()
  busy.value = true
  err.value = notice.value = ''
  try {
    status.value = await invoke<Status>('ai_save', {
      profileId: status.value.id,
      name: status.value.name,
      settings: status.value.settings,
      revision: status.value.revision,
      apiKey: key.value || null,
      clearKey: clearKey.value,
    })
    saved.value = settingsSignature()
    model.value = status.value.settings.model
    key.value = ''
    clearKey.value = false
    await refreshServices()
    configOpen.value = false
    await nextTick()
    notice.value = 'AI 服务设置已保存'
  } catch (e) {
    explain(e)
  } finally {
    busy.value = false
  }
}
function removeContext() {
  context.value = ''
  contextExpanded.value = false
  target.value = undefined
  void cancel()
}
function changeTarget(event: Event) {
  const active = s.active
  target.value =
    (event.target as HTMLSelectElement).value && active && canBind.value
      ? { tabId: active.tabId, connectionId: active.connectionId }
      : undefined
  void cancel()
  if (target.value) associateScope()
}
function capture(selectionOnly: boolean) {
  const sample = read()
  if (
    !sample ||
    !sample.lines.some((line) => line.trim()) ||
    (selectionOnly && sample.scope !== '终端选区')
  ) {
    err.value = '请先在当前终端选中文字，或手动输入错误信息。'
    return false
  }
  const value = sample.lines.join('\n')
  const limit = Math.min(status.value?.settings.maxChars ?? 16000, 65536)
  context.value = sample.scope === '终端选区' ? value.slice(0, limit) : value.slice(-limit)
  contextExpanded.value = true
  const active = s.active
  target.value =
    active && canBind.value ? { tabId: active.tabId, connectionId: active.connectionId } : undefined
  if (target.value) associateScope()
  return true
}
async function prepare(action: 'send' | 'preview' | 'test') {
  const test = action === 'test'
  if (
    busy.value ||
    preview.value ||
    dirty.value ||
    isLocked.value ||
    !status.value?.settings.enabled ||
    (!test && !canSubmit.value)
  )
    return
  // Claim the submit action synchronously, before preparing the redacted request.
  busy.value = true
  requestBusy.value = true
  if (props.docked) historyVisible.value = false
  err.value = notice.value = ''
  const current = ++serial
  try {
    const previous = withHistory.value
      ? recentMessages(history.value, question.value, context.value, status.value.settings.maxChars)
      : []
    const conversation =
      !test && recordHistory.value
        ? {
            id: conversationId.value || uid(),
            revision: conversationRevision.value,
            scope: scope.value,
          }
        : null
    const result = await invoke<Preview>('ai_prepare', {
      question: question.value,
      context: context.value,
      history: previous,
      id: target.value || null,
      test,
      profileId: status.value.id,
      model: model.value || status.value.settings.model,
      conversation,
    })
    if (disposed || current !== serial || isLocked.value) {
      if (result?.token) await invoke('ai_cancel', { token: result.token }).catch(() => {})
      return
    }
    if (test) configOpen.value = false
    bound.value = target.value?.connectionId || ''
    if (action === 'send') await send(result)
    else preview.value = result
  } catch (e) {
    if (!disposed && current === serial) {
      explain(e)
      if (e === 'historyDisabled') recordHistory.value = false
    }
  } finally {
    if (current === serial) busy.value = requestBusy.value = false
  }
}
function confirmPreview() {
  if (preview.value && !busy.value && !isLocked.value) void send(preview.value)
}
async function send(request: Preview) {
  busy.value = streaming.value = true
  requestBusy.value = true
  following.value = true
  answer.value = ''
  err.value = notice.value = historyWarning.value = ''
  inFlight = request.token
  preview.value = undefined
  const current = ++serial,
    connection = bound.value
  const payload = JSON.parse(request.payload) as { messages: { role: string; content: string }[] }
  const submitted = payload.messages.at(-1)?.content ?? ''
  if (!request.test) {
    pendingQuestion.value = submitted
    chatBottom(true)
  }
  let safeResponse = ''
  const events = new Channel<
    | { type: 'delta'; text: string }
    | { type: 'safeResponse'; text: string }
    | { type: 'historySaved'; id: string; revision: number }
    | { type: 'historyNotSaved'; reason: string }
  >((e) => {
    if (disposed || serial !== current || isLocked.value) return
    if (e.type === 'delta') answer.value += e.text
    else if (e.type === 'safeResponse') safeResponse = e.text
    else if (e.type === 'historySaved') {
      conversationId.value = e.id
      conversationRevision.value = e.revision
      if (!conversationTitle.value)
        conversationTitle.value =
          submitted
            .split(/\r?\n/)
            .find((line) => line.trim())
            ?.slice(0, 80) || uiText('新对话')
      historyRefresh.value++
    } else {
      historyWarning.value =
        e.reason === 'historyLimit'
          ? '本机对话历史已达容量上限，请新建对话或清理历史'
          : e.reason === 'stale'
            ? '对话已在其他窗口更新，本次回复未保存'
            : '本次回复已收到，写入对话历史失败'
      if (e.reason === 'historyDisabled') recordHistory.value = false
    }
  })
  try {
    const result = await invoke<string>('ai_send', { token: request.token, onEvent: events })
    if (current !== serial || disposed) return
    if (request.test) testResponse.value = result
    else {
      history.value = [
        ...history.value,
        { role: 'user' as const, content: submitted },
        {
          role: 'assistant' as const,
          content: result,
          safeContent: safeResponse,
          connection,
          service: request.profileId,
          model: request.model,
        },
      ].slice(-80)
      question.value = ''
      testResponse.value = ''
      context.value = ''
      contextExpanded.value = false
    }
    answer.value = ''
    notice.value = 'AI 响应完成'
  } catch (e) {
    if (current === serial && !disposed) explain(e)
  } finally {
    if (current === serial) {
      busy.value = streaming.value = false
      requestBusy.value = false
      inFlight = ''
      pendingQuestion.value = answer.value = ''
      // Keep focus in an SSH terminal or editor the user switched to during streaming.
      if (
        !request.test &&
        (document.activeElement === document.body ||
          document.activeElement?.closest('.ai-compose-area'))
      ) {
        void nextTick(() => questionBox.value?.focus({ preventScroll: true }))
      }
    }
  }
}
watch([question, context, withHistory, scope], () => {
  if (preview.value || (requestBusy.value && !inFlight)) void cancel()
})
watch(dirty, (changed) => {
  if (changed && (preview.value || (requestBusy.value && !inFlight))) void cancel()
})
watch(
  () => [s.active?.connectionId, s.active?.phase, s.active?.masked, s.active?.dormant],
  () => {
    if (target.value && (!canBind.value || target.value.connectionId !== s.active?.connectionId)) {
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
  following.value = true
  answer.value = testResponse.value = ''
  question.value = ''
  context.value = ''
  contextExpanded.value = false
  target.value = undefined
  conversationId.value = conversationTitle.value = ''
  conversationRevision.value = 0
  scopeChosen.value = false
  scope.value = suggestedScope()
  err.value = notice.value = historyWarning.value = ''
}
function applyDraft() {
  if (!props.draft?.trim() || isLocked.value) return
  if (requestBusy.value || preview.value) void cancel()
  if (!dirty.value) configOpen.value = false
  context.value = props.draft.slice(0, status.value?.settings.maxChars ?? 16000)
  contextExpanded.value = true
  const active = s.active
  target.value =
    props.draftId &&
    canBind.value &&
    active?.connectionId === props.draftId.connectionId &&
    active.tabId === props.draftId.tabId
      ? props.draftId
      : undefined
  if (target.value) associateScope()
}
watch(() => [props.draft, props.draftVersion], applyDraft)
watch(historyVisible, (visible) => {
  if (visible && !dirty.value) configOpen.value = false
})
watch(configOpen, (open) => {
  if (open) {
    historyVisible.value = false
    catalogDraft.value = status.value?.models
  }
  confirmLeave.value = addingService.value = removingService.value = false
  if (!open) catalogDraft.value = undefined
})
watch(isLocked, (locked) => {
  if (locked) {
    reset()
    key.value = ''
    configOpen.value = false
    historyVisible.value = false
  } else void loadHistoryPolicy()
})
onMounted(async () => {
  scope.value = suggestedScope()
  applyDraft()
  await Promise.all([load(), loadHistoryPolicy()])
  if (
    props.docked &&
    !disposed &&
    !isLocked.value &&
    !props.draft &&
    !context.value &&
    !question.value &&
    !history.value.length &&
    !busy.value
  ) {
    try {
      const recent = await invoke<string | null>('ai_history_recent', { select: null })
      if (recent && !disposed && !context.value && !question.value)
        await restoreConversation(recent, false)
    } catch (e) {
      if (!disposed) explain(e)
    }
  }
})
onBeforeUnmount(() => {
  disposed = true
  cancelAnimationFrame(scrollFrame)
  void cancel()
  key.value = ''
})
</script>
<template>
  <section class="ai-chat" :class="{ 'ai-docked': docked, 'ai-configuring': configOpen }">
    <div v-if="status" class="ai-model-toolbar" :class="{ configuring: configOpen }">
      <button
        v-if="configOpen"
        type="button"
        class="ghost ai-back"
        :disabled="busy"
        @click="toggleConfig"
      >
        <ArrowLeft :size="15" />
        {{ uiText('返回对话') }}
      </button>
      <label class="field">
        <span class="model-caption">{{ uiText('AI 服务配置') }}</span>
        <select
          :value="status.id"
          :aria-label="uiText('AI 服务配置')"
          :disabled="busy || dirty"
          @change="selectService(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="service in services" :key="service.id" :value="service.id">
            {{ service.id === 'default' ? uiText(service.name) : service.name }}
          </option>
        </select>
      </label>
      <label v-if="!configOpen" class="field">
        <span class="model-caption">{{ uiText('选择 AI 模型') }}</span>
        <select
          :value="model"
          :aria-label="uiText('选择 AI 模型')"
          :disabled="busy || dirty || !availableModels.length"
          @change="selectModel(($event.target as HTMLSelectElement).value)"
        >
          <option v-if="!availableModels.length" value="">{{ uiText('请先设置模型') }}</option>
          <option v-for="item in availableModels" :key="item" :value="item">{{ item }}</option>
        </select>
      </label>
      <button
        v-show="!configOpen"
        ref="settingsToggle"
        type="button"
        class="ghost ai-settings-toggle"
        :disabled="busy"
        data-ai-settings-toggle
        :aria-label="uiText('AI 服务设置')"
        :title="uiText('AI 服务设置')"
        :aria-expanded="configOpen"
        @click="toggleConfig"
      >
        <Settings2 :size="16" />
      </button>
    </div>
    <section v-if="configOpen && status" class="ai-settings" :aria-label="uiText('AI 服务设置')">
      <div class="op-row ai-config-heading">
        <b class="grow">{{ uiText('AI 服务设置') }}</b>
        <label class="check">
          <input type="checkbox" v-model="status.settings.enabled" :disabled="busy" />
          {{ uiText('启用 AI API') }}
        </label>
      </div>
      <div ref="settingsScroll" class="ai-settings-scroll" tabindex="-1" @input="notice = ''">
        <div class="op-row ai-wrap ai-service-actions">
          <button :disabled="busy || dirty" @click="toggleAddService">
            {{ uiText('新增 AI 服务') }}
          </button>
          <button
            v-if="status.id !== 'default'"
            :disabled="busy || dirty"
            @click="toggleRemoveService"
          >
            {{ uiText('删除 AI 服务') }}
          </button>
        </div>
        <div v-if="addingService" class="ai-sub-card">
          <label class="field">
            {{ uiText('新服务名称') }}
            <input v-model="newService" :aria-label="uiText('新服务名称')" maxlength="80" />
          </label>
          <div class="op-row">
            <button :disabled="busy" @click="addingService = false">{{ uiText('取消') }}</button>
            <button
              class="primary"
              :disabled="!newService.trim() || busy || dirty"
              @click="createService"
            >
              {{ uiText('确认新增服务') }}
            </button>
          </div>
        </div>
        <div v-if="removingService" class="ai-sub-card">
          <p>{{ uiText('删除这个服务配置及其 API 密钥？') }} {{ status.name }}</p>
          <div class="op-row">
            <button :disabled="busy" @click="removingService = false">{{ uiText('取消') }}</button>
            <button class="danger" :disabled="busy || dirty" @click="removeService">
              {{ uiText('确认删除服务') }}
            </button>
          </div>
        </div>
        <label v-if="status.id !== 'default'" class="field">
          {{ uiText('服务名称') }}
          <input
            v-model="status.name"
            :aria-label="uiText('服务名称')"
            maxlength="80"
            :disabled="busy"
          />
        </label>
        <div class="ai-settings-fields">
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
          <label v-if="status.hasKey" class="check">
            <input type="checkbox" v-model="clearKey" :disabled="busy || !!key" />
            {{ uiText('清除已保存密钥') }}
          </label>
          <div class="ai-model-discovery">
            <button
              :disabled="busy || !status.settings.baseUrl.trim()"
              @click="discoverModels"
              :title="uiText('向当前地址查询模型列表，仅发送鉴权信息')"
            >
              <RefreshCw :size="13" />
              {{ uiText(dirty || !status.settings.enabled ? '获取模型' : '刷新模型列表') }}
            </button>
            <select
              v-if="catalogDraft?.length"
              :aria-label="uiText('可用模型列表')"
              :disabled="busy"
              :value="catalogDraft.includes(status.settings.model) ? status.settings.model : ''"
              @change="status.settings.model = ($event.target as HTMLSelectElement).value"
            >
              <option value="" disabled>{{ uiText('选择 AI 模型') }}</option>
              <option v-for="id in catalogDraft" :key="id" :value="id">
                {{ id }}
              </option>
            </select>
          </div>
          <label class="field">
            {{ uiText('模型名称') }}
            <input
              v-model="status.settings.model"
              :aria-label="uiText('模型名称')"
              :disabled="busy"
              :placeholder="
                status.settings.baseUrl.trim() === 'https://api.openai.com/v1'
                  ? 'gpt-5.4-mini'
                  : 'model-id'
              "
            />
          </label>
          <small class="ai-model-hint">
            {{ uiText('支持手动填写模型 ID。更换接口地址后请重新填写密钥。') }}
          </small>
          <div class="ai-limit-fields">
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
          <label class="check">
            <input type="checkbox" v-model="status.settings.stream" :disabled="busy" />
            {{ uiText('流式输出') }}
          </label>
        </div>
        <small class="ai-config-note">
          {{ uiText('兼容 Chat Completions API，也支持本机回环地址。密钥保存在 Windows 凭据库。') }}
        </small>
      </div>
      <div v-if="confirmLeave && dirty" class="op-row ai-leave" role="alert">
        <span>{{ uiText('设置尚未保存') }}</span>
        <button @click="confirmLeave = false">{{ uiText('继续编辑') }}</button>
        <button class="danger" @click="discardAndReturn">{{ uiText('放弃并返回') }}</button>
      </div>
      <div v-else class="op-row ai-settings-actions">
        <button :disabled="busy || dirty || !status.settings.enabled" @click="prepare('test')">
          {{ uiText('测试连接') }}
        </button>
        <button v-if="dirty" :disabled="busy" @click="discardSettings">
          {{ uiText('放弃修改') }}
        </button>
        <button
          class="primary"
          :disabled="busy || (status.settings.enabled && !status.settings.model.trim())"
          @click="save"
        >
          {{ uiText('保存 AI 设置') }}
        </button>
      </div>
    </section>
    <div v-show="!configOpen" class="ai-dialogue">
      <div class="op-row ai-session-actions">
        <b v-if="!docked" class="grow ai-chat-heading">
          <Sparkles :size="17" />
          {{ uiText('AI 运维对话') }}
        </b>
        <small
          v-else-if="conversationTitle"
          class="grow conversation-title"
          :title="conversationTitle"
        >
          {{ conversationTitle }}
        </small>
        <span v-else class="grow"></span>
        <button :class="{ on: historyVisible }" @click="historyVisible = !historyVisible">
          <History :size="14" />
          {{ uiText('对话历史') }}
        </button>
        <button :disabled="busy" @click="startNew">
          <Plus :size="14" />
          {{ uiText('新对话') }}
        </button>
      </div>
      <div class="op-row ai-wrap ai-scope-row">
        <label class="check">
          <input
            type="checkbox"
            :aria-label="uiText('保存 AI 对话历史')"
            :checked="recordHistory"
            :disabled="busy || !historyReady"
            @change="changeHistoryPolicy"
          />
          {{ uiText(docked ? '保存历史' : '保存 AI 对话历史') }}
        </label>
        <select
          :value="scopeKey(scope)"
          :aria-label="uiText('对话归属')"
          :disabled="busy || !!conversationId"
          @change="selectScope(($event.target as HTMLSelectElement).value)"
        >
          <option v-for="option in scopes" :key="option.key" :value="option.key">
            {{ option.label }}
          </option>
        </select>
        <small
          v-if="!docked && conversationTitle"
          class="conversation-title"
          :title="conversationTitle"
        >
          {{ conversationTitle }}
        </small>
      </div>
      <AiHistoryPanel
        v-if="historyVisible"
        :scopes="scopes"
        :current="conversationId"
        :refresh="historyRefresh"
        :busy="busy"
        @select="restoreConversation"
        @renamed="renamedConversation"
        @deleted="deletedConversation"
        @cleared="reset"
        @close="historyVisible = false"
      />
      <div v-show="!docked || !preview" class="ai-transcript">
        <div ref="conversationBox" class="ai-conversation" @scroll.passive="chatScrolled">
          <div v-if="!dialogue.length && !answer" class="ai-welcome">
            <Sparkles :size="23" />
            <b>{{ uiText('AI 运维对话') }}</b>
            <p class="hint">
              {{ uiText('可以询问报错原因、日志含义或命令用法。发送前可以按需预览脱敏内容。') }}
            </p>
            <button v-if="status && !ready" class="primary" :disabled="busy" @click="toggleConfig">
              {{ uiText('配置 AI 服务') }}
            </button>
          </div>
          <div v-for="(msg, i) in dialogue" :key="i" class="ai-message" :data-role="msg.role">
            <strong>{{ msg.role === 'user' ? uiText('你') : uiText('AI 助手') }}</strong>
            <small v-if="msg.model" class="ai-message-model">· {{ msg.model }}</small>
            <AiMarkdown
              v-if="msg.role === 'assistant'"
              :text="msg.content"
              :allow-fill="!!msg.connection && s.active?.connectionId === msg.connection && canFill"
              @copy="copyReply"
              @fill="fill(msg.connection, $event)"
              @ready="chatBottom()"
            />
            <template v-else>
              <pre>{{ msg.text }}</pre>
              <details v-if="msg.excerpt" class="ai-excerpt">
                <summary>
                  {{ uiText('附带的上下文') }} · {{ msg.excerpt.length }} {{ uiText('字符') }}
                </summary>
                <pre>{{ msg.excerpt }}</pre>
              </details>
            </template>
            <div v-if="msg.role === 'assistant'" class="op-row ai-wrap">
              <button @click="copyReply(msg.content)">
                <Clipboard :size="13" />
                {{ uiText('复制回复') }}
              </button>
            </div>
          </div>
          <div v-if="answer || pendingQuestion" class="ai-message" data-role="assistant">
            <strong>
              {{ uiText('AI 助手') }}
              <small v-if="streaming">· {{ uiText('正在生成') }}</small>
            </strong>
            <pre v-if="answer">{{ answer }}</pre>
          </div>
        </div>
        <button
          v-if="!following && (!docked || !preview)"
          class="ghost ai-bottom"
          @click="chatBottom(true)"
        >
          {{ uiText('回到底部') }}
        </button>
      </div>
      <div v-if="testResponse && !preview" class="ai-sub-card">
        <b>{{ uiText('AI 连接测试回复') }}</b>
        <pre>{{ testResponse }}</pre>
      </div>
      <section v-show="!preview" class="ai-compose-area">
        <div class="op-row ai-wrap ai-context-tools">
          <button
            :disabled="busy"
            :aria-label="uiText('读取终端选区')"
            :title="uiText('读取终端选区')"
            @click="capture(true)"
          >
            {{ uiText(docked ? '选区' : '读取终端选区') }}
          </button>
          <button
            :disabled="busy"
            :aria-label="uiText('读取最近终端输出')"
            :title="uiText('读取最近终端输出')"
            @click="capture(false)"
          >
            {{ uiText(docked ? '最近输出' : '读取最近终端输出') }}
          </button>
          <button
            :disabled="busy || !context"
            :aria-label="uiText('移除上下文')"
            :title="uiText('移除上下文')"
            @click="removeContext"
          >
            {{ uiText(docked ? '移除' : '移除上下文') }}
          </button>

          <select
            v-if="canBind"
            :aria-label="uiText('关联终端')"
            :value="target?.connectionId || ''"
            @change="changeTarget"
          >
            <option value="">{{ uiText('通用问题') }}</option>
            <option :value="s.active?.connectionId">{{ s.active?.name }}</option>
          </select>
          <label class="check">
            <input
              type="checkbox"
              v-model="withHistory"
              :aria-label="uiText('携带对话历史')"
              :disabled="busy"
            />
            {{ uiText(docked ? '携带历史' : '携带对话历史') }}
          </label>
        </div>
        <div class="ai-quick-questions" :aria-label="uiText('AI 快捷提问')">
          <button
            v-for="item in quickQuestions"
            :key="item.label"
            :disabled="busy"
            @click="quickQuestion(item)"
          >
            {{ uiText(item.label) }}
          </button>
          <button
            v-if="docked && context && !pendingQuestion"
            :aria-label="uiText(contextExpanded ? '收起上下文' : '展开上下文')"
            :aria-expanded="contextExpanded"
            @click="contextExpanded = !contextExpanded"
          >
            {{ uiText('本次附带') }} · {{ context.length }} {{ uiText('字符') }}
          </button>
        </div>
        <textarea
          v-if="!pendingQuestion && context && (!docked || contextExpanded)"
          class="ai-context"
          :rows="docked ? 2 : 4"
          v-model="context"
          :aria-label="uiText('AI 上下文')"
          :disabled="busy"
          spellcheck="false"
        />
        <textarea
          ref="questionBox"
          data-ai-question
          v-model="questionDraft"
          :rows="docked ? 2 : 3"
          :aria-label="uiText('向 AI 提问')"
          :placeholder="uiText('向 AI 提问') + ' · ' + uiText('Enter 发送，Shift+Enter 换行')"
          :disabled="busy"
          maxlength="16384"
          @keydown="questionKey"
        />
        <div class="op-row">
          <small v-if="!docked" class="grow">{{ context.length }} {{ uiText('上下文字符') }}</small>
          <small v-else-if="notice && !configOpen" class="grow" role="status">
            {{ uiText(notice) }}
          </small>
          <span v-else class="grow"></span>
          <button v-if="requestBusy" @click="cancel">
            <Square :size="14" />
            {{ uiText('取消请求') }}
          </button>
          <template v-else>
            <button
              class="ghost ai-preview-toggle"
              :disabled="!canSubmit"
              :aria-label="uiText('预览发送内容')"
              :title="uiText('预览发送内容')"
              @click="prepare('preview')"
            >
              <Eye :size="15" />
            </button>
            <button
              class="primary"
              :disabled="!canSubmit"
              :title="uiText('Enter 发送，Shift+Enter 换行')"
              @click="prepare('send')"
            >
              <Send :size="14" />
              {{ uiText('发送') }}
            </button>
          </template>
        </div>
      </section>
      <div
        v-if="preview"
        class="ai-card ai-preview-card"
        role="region"
        :aria-label="uiText('AI 请求预览')"
      >
        <b>{{ uiText('AI 请求预览') }}</b>
        <p>
          {{ preview.endpoint }} · {{ preview.model }} · {{ preview.chars }} {{ uiText('字符') }} ·
          {{ preview.masked }}
          {{ uiText('处脱敏') }}
        </p>
        <small>{{ uiText('请检查以下将发送给所选服务的完整请求。预览有效期 120 秒。') }}</small>
        <pre class="ai-preview">{{ JSON.stringify(JSON.parse(preview.payload), null, 2) }}</pre>
        <div class="op-row">
          <button @click="cancel">{{ uiText('取消') }}</button>
          <button class="primary" @click="confirmPreview" :disabled="busy">
            {{ uiText('确认发送') }}
          </button>
        </div>
      </div>
    </div>
    <div v-if="err || historyWarning || ((!docked || configOpen) && notice)" class="ai-feedback">
      <p v-if="err" role="alert">{{ uiText(err) }}</p>
      <p v-if="historyWarning" role="alert">{{ uiText(historyWarning) }}</p>
      <p v-if="notice && (!docked || configOpen)" role="status">{{ uiText(notice) }}</p>
    </div>
  </section>
</template>
<style scoped>
.ai-chat {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ai-quick-questions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.ai-quick-questions button {
  padding: 4px 8px;
  border: 1px solid var(--line);
  border-radius: 6px;
  color: var(--soft);
  font-size: 12px;
  background: var(--sub);
}
.ai-quick-questions button:hover {
  color: var(--mint);
}
.ai-bottom {
  align-self: flex-end;
  font-size: 12px;
}
.ai-model-toolbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  gap: 8px;
  align-items: end;
}
.ai-model-toolbar select {
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.conversation-title,
.ai-message-model {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--soft);
}
.conversation-title {
  flex: 1 0 50px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.ai-wrap select {
  max-width: 100%;
  min-width: 0;
}
.ai-sub-card {
  margin: 8px 0;
  padding: 9px;
  background: var(--sub);
  border: 1px solid var(--line);
  border-radius: 7px;
}
.ai-docked {
  flex: 1 1 0;
  gap: 6px;
  overflow: auto;
}
.ai-docked .model-caption {
  display: none;
}
.ai-docked .ai-model-toolbar {
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr) auto;
  gap: 5px;
}
.ai-model-toolbar.configuring {
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
}
.ai-model-toolbar .field {
  min-width: 0;
}
.ai-settings-toggle {
  width: 31px;
  height: 31px;
  align-self: end;
  color: var(--soft);
  border-radius: 6px;
}
.ai-settings-toggle:hover,
.ai-back {
  color: var(--mint);
}
.ai-dialogue {
  display: flex;
  flex-direction: column;
  gap: inherit;
  min-width: 0;
  min-height: 0;
}
.ai-docked .ai-dialogue {
  flex: 1 1 auto;
}
.ai-docked .ai-dialogue > .op-row {
  flex: none;
}
.ai-docked .ai-session-actions {
  justify-content: flex-end;
}
.ai-session-actions button {
  color: var(--soft);
}
.ai-session-actions button:hover,
.ai-session-actions button.on {
  color: var(--mint);
}
.ai-welcome {
  margin: auto;
  max-width: 340px;
  padding: 14px 6px;
  display: flex;
  align-items: center;
  flex-direction: column;
  gap: 9px;
  text-align: center;
}
.ai-welcome svg {
  color: var(--mint);
}
.ai-welcome p {
  color: var(--soft);
  font-size: 12px;
  line-height: 1.7;
  margin: 0;
}
.ai-dialogue .ai-conversation:has(.ai-welcome) {
  display: flex;
  flex-direction: column;
}
.ai-docked .ai-compose-area {
  padding-top: 6px;
  border-top: 1px solid var(--line);
}
.ai-docked .ai-compose-area textarea:focus {
  outline: 1px solid var(--mint);
  outline-offset: -1px;
}
.ai-chat .check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  accent-color: var(--mint);
}
.ai-chat .check input {
  flex: none;
}
.ai-docked .ai-model-toolbar select,
.ai-docked .ai-scope-row select,
.ai-docked .ai-context-tools select {
  padding: 4px 6px;
  max-height: 31px;
}
.ai-docked .ai-scope-row select {
  flex: 1;
  max-width: 100%;
}
.ai-docked .ai-context-tools {
  gap: 2px;
}
.ai-docked .ai-context-tools select {
  max-width: 112px;
  flex: 0 1 112px;
}
.ai-docked .ai-context-tools button {
  padding: 3px 5px;
  min-height: 25px;
}
.ai-docked .ai-context-tools label {
  white-space: nowrap;
}
.ai-docked .ai-quick-questions button {
  padding: 3px 6px;
  min-height: 25px;
}
.ai-transcript {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  position: relative;
}
.ai-docked .ai-transcript {
  flex: 1 1 0;
  min-height: 90px;
}
.ai-docked .ai-transcript .ai-bottom {
  position: absolute;
  bottom: 4px;
  right: 8px;
  padding: 3px 6px;
  background: var(--sub);
  box-shadow: 0 2px 5px #0004;
}
.ai-docked textarea {
  min-height: 48px;
  max-height: 104px;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--sub);
  resize: vertical;
}
.ai-docked .ai-conversation {
  flex: 1 1 0;
  min-height: 0;
  max-height: none;
  padding: 8px;
}
.ai-chat-heading {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ai-compose-area {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}
.ai-docked .ai-compose-area {
  flex: none;
  order: 20;
  gap: 4px;
}
.ai-docked .ai-context {
  min-height: 38px;
  max-height: 75px;
}
.ai-docked .ai-model-toolbar {
  flex: none;
}
.ai-settings {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  gap: 0;
  container-type: inline-size;
  overflow-wrap: anywhere;
}
.ai-docked .ai-settings {
  flex: 1 1 0;
}
.ai-settings-scroll {
  min-width: 0;
  min-height: 0;
  padding: 10px 9px 14px 3px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  outline: none;
  scrollbar-gutter: stable;
}
.ai-settings-scroll > * {
  flex: none;
}
.ai-docked .ai-settings-scroll {
  flex: 1 1 0;
}
.ai-chat .ai-config-heading {
  justify-content: space-between;
  padding: 8px 2px;
  border-bottom: 1px solid var(--line);
  flex: none;
}
.ai-config-heading b {
  font-size: 14px;
}
.ai-chat .ai-config-heading .check {
  color: var(--mint);
  font-size: 12px;
}
.ai-settings-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}
.ai-settings .field {
  color: var(--soft);
  font-size: 12px;
}
.ai-settings .field input {
  width: 100%;
  min-width: 0;
  min-height: 32px;
  padding: 6px 9px;
  color: light-dark(#233448, #d7dfeb);
}
.ai-settings .check {
  min-width: 0;
}
.ai-settings small {
  font-size: 12px;
  line-height: 1.6;
  color: var(--soft);
}
.ai-settings .ai-model-hint {
  margin-top: -6px;
}
.ai-model-discovery {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.ai-model-discovery select {
  flex: 1 1 104px;
  min-width: 0;
  max-width: 100%;
  text-overflow: ellipsis;
  padding: 5px 7px;
}
.ai-limit-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 128px), 1fr));
  gap: 10px;
  border-top: 1px solid var(--line);
  padding-top: 12px;
}
.ai-chat .ai-settings-actions,
.ai-chat .ai-leave {
  border-top: 1px solid var(--line);
  padding: 9px 0 1px;
  justify-content: flex-end;
  flex: none;
  gap: 6px;
}
.ai-chat .ai-settings-actions > :first-child {
  margin-right: auto;
}
.ai-chat .ai-settings button {
  white-space: normal;
  overflow-wrap: anywhere;
  max-width: 100%;
}
.ai-docked .ai-settings .ai-sub-card {
  margin: 0;
  max-height: none;
  overflow: visible;
}
.ai-docked {
  overflow-wrap: anywhere;
}
.ai-docked .ai-dialogue > .op-row {
  min-width: 0;
}
@container (max-width: 310px) {
  .ai-docked .ai-model-toolbar:not(.configuring) {
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .ai-docked .ai-model-toolbar:not(.configuring) .field:first-child {
    grid-column: 1 / -1;
  }
  .ai-docked .ai-settings-actions > button {
    flex: 1 0 auto;
  }
  .ai-docked .ai-context-tools select {
    max-width: 100%;
    flex: 1 1 90px;
  }
}
@container (max-height: 310px) {
  .ai-docked .ai-settings {
    flex: none;
  }
  .ai-docked .ai-settings-scroll {
    flex: none;
    overflow: visible;
  }
}
.ai-docked :deep(.ai-history-card) {
  flex: none;
  max-height: min(230px, 34%);
  overflow: auto;
}
.ai-docked .ai-sub-card {
  max-height: 105px;
  overflow: auto;
  margin: 0;
}
.ai-docked .ai-preview-card {
  order: 10;
  flex: 1 1 0;
  min-height: 90px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ai-docked .ai-preview-card .ai-preview {
  flex: 1 1 0;
  min-height: 35px;
  max-height: none;
}
.ai-docked .ai-preview-card > .op-row {
  flex: none;
}
.ai-feedback p {
  margin: 0;
}
.ai-docked .ai-feedback {
  flex: none;
  order: 21;
  font-size: 11px;
  max-height: 60px;
  overflow: auto;
}
@container (max-height: 430px) {
  .ai-docked {
    overflow: auto;
  }
  .ai-docked .ai-transcript {
    flex: 0 0 155px;
  }
  .ai-docked :deep(.ai-history-card) {
    max-height: 230px;
  }
  .ai-docked .ai-preview-card {
    flex: 0 0 220px;
  }
}
.op-row {
  flex-wrap: wrap;
}
.ai-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 12px;
  display: block;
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
.ai-excerpt {
  color: var(--soft);
  font-size: 12px;
}
.ai-excerpt summary {
  cursor: pointer;
}
.ai-excerpt pre {
  max-height: 180px;
  overflow: auto;
}
.ai-preview-toggle {
  color: var(--soft);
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
