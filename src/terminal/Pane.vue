<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { displayTabName } from '../sessions/navigation'
import { displayHintHelp } from './catalog'
import { computed, ref, shallowRef, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { InputTiming } from '../stability/inputTiming'
import { isLocked } from '../stability/security'
import { copyText } from '../stability/clipboard'
import { ChevronRight, EyeOff } from 'lucide-vue-next'
import { AdaptivePrediction } from '../stability/adaptivePrediction'
import { frameTask } from '../stability/frameTask'
import { lineBudget, OutputQueue } from '../stability/output'
import { observeTerminalHost, watchTerminalVisibility } from '../stability/terminalViewport'
import { cwd, takePath } from '../files/paths'
import {
  terminalOptions,
  terminalColors,
  terminalBackground,
  colorValue,
  type Preferences,
} from './preferences'
import { loadJournal } from './journal'
import { bashSetup, localSetup, useShell } from './shell'
import Environment from '../sessions/Environment.vue'
import RemoteHints from './RemoteHints.vue'
import ScrollHistory from '../stability/ScrollHistory.vue'
const scrollHistory = ref<InstanceType<typeof ScrollHistory>>()
import CommandBlocks from './CommandBlocks.vue'
import { invoke } from '@tauri-apps/api/core'
import { provideLinks, type TargetLink } from './links'
import MouseMenu from './MouseMenu.vue'
import { visibleOverlay } from '../sessions/navigation'
import { Terminal, type IDisposable } from '@xterm/xterm'
import type { WebglAddon } from '@xterm/addon-webgl'
import { capture } from '../ops/analysis'
import { highlight } from './highlight'
import {
  LineTimeline,
  displayTime,
  lineNumberDigits,
  gutterColumns,
  type LineMetadata,
} from './lineTimeline'
import { recentOutput, outputFrom, type RecentOutput } from './outputLines'
import { commandPrompt, type ViewRow } from './outputViewModel'
import OutputView from './OutputView.vue'
import { FitAddon } from '@xterm/addon-fit'
import { createFinder, containsText, type FindOptions } from './finder'
import { Connection, explain, isReadOnly, type Prompt, type Event } from '../ipc'
import { mergeRestores } from './tunnelModel'
import { useSessions, type Tab } from '../sessions/store'
const sessions = useSessions()
const remoteOpen = ref(false)
function closeRemote() {
  remoteOpen.value = false
  void nextTick(() => focus())
}

const props = defineProps<{
  tab: Tab
  active: boolean
  visible: boolean
  split: boolean
  index: number
  fontSize: number
  preferences: Preferences
  accelerate: boolean
}>()
const emit = defineEmits<{
  notify: [message: string]
  paste: [text: string]
  scrollRatio: [ratio: number]
  matches: [message: string]
  search: []
  locate: [link: TargetLink]
  fill: [text: string]
  analyze: [text: string]
  connectionState: [generation: string, phase: string, retry: boolean, reason: string]
  reconnect: []
  fallback: []
}>()
const host = ref<HTMLDivElement>()
const colors = computed(() => terminalColors(props.preferences))
const backdrop = computed(() => terminalBackground(props.preferences))
const readOnly = computed(() => isReadOnly(props.tab.target))
const hidden = computed(() => !!props.tab.masked || isLocked.value)
const riskLine = ref(''),
  riskBox = ref<HTMLDialogElement>(),
  riskCancel = ref<HTMLButtonElement>()
const term = new Terminal({
  ...terminalOptions(props.preferences),
  allowProposedApi: true,
  fontSize: props.fontSize,
  disableStdin: readOnly.value || hidden.value,
})
watch(
  hidden,
  (masked) => {
    term.options.disableStdin = readOnly.value || masked
    if (masked) term.clearSelection()
  },
  { flush: 'sync' },
)
const shell = useShell(
  term,
  props,
  (message) => emit('notify', message),
  (text) => emit('fill', text),
  (line) => {
    riskLine.value = line
    void nextTick(() => {
      riskBox.value?.showModal()
      riskCancel.value?.focus()
    })
  },
)
const {
  blocks,
  running,
  list,
  argumentHelp,
  index: choice,
  expanded,
  tabAccept,
  compactList,
  previewText,
  ghostStyle,
  listStyle,
  ghost,
  accept,
} = shell
const checkUrl = ref<HTMLDialogElement>(),
  url = ref('')
function linkClicked(link: TargetLink) {
  if (disposed || !props.active || !props.visible || visibleOverlay(true)) return
  if (link.kind !== 'url') {
    emit('locate', link)
    return
  }
  url.value = link.value
  void nextTick(() => checkUrl.value?.showModal())
}
function openBrowser() {
  checkUrl.value?.close()
  if (url.value && !disposed && props.active)
    void invoke('open_http', { value: url.value }).catch(() => emit('notify', '无法打开此链接'))
}
const askShell = ref(false),
  showBlocks = ref(false),
  integration = ref<HTMLDialogElement>()
const setupLine = props.tab.target.type === 'local' ? localSetup : bashSetup
function setupBash() {
  integration.value?.close()
  if (
    disposed ||
    readOnly.value ||
    !props.active ||
    props.tab.phase !== 'online' ||
    props.tab.shellReady ||
    term.buffer.active.type !== 'normal' ||
    question.value
  )
    return
  shell.forget()
  term.paste(setupLine)
  conn?.send(new Uint8Array([13]))
  focus()
}
let highlights: IDisposable | undefined
function syncHighlight() {
  highlights?.dispose()
  highlights =
    term.element &&
    props.visible &&
    !hidden.value &&
    (props.tab.highlight || props.preferences.jsonHighlight || props.preferences.commandHighlight)
      ? highlight(term, props.preferences.keywords, props.preferences.accent, {
          words: !!props.tab.highlight,
          json: props.preferences.jsonHighlight,
          commands: props.preferences.commandHighlight,
          theme: colors.value,
          inputAnchor: shell.inputAnchor,
        })
      : undefined
}
watch(() => [props.visible, hidden.value, props.tab.highlight], syncHighlight)
const fit = new FitAddon()
const search = createFinder(term, (text) => {
  if (props.active) emit('matches', text)
})
let conn: Connection | undefined
function answerRisk(approved: boolean) {
  const line = riskLine.value
  if (!line) return
  riskLine.value = ''
  riskBox.value?.close()
  if (approved) {
    if (
      disposed ||
      isLocked.value ||
      !props.active ||
      props.tab.phase !== 'online' ||
      !shell.confirmRisk(line)
    ) {
      emit('notify', '输入行或连接已变化，请重新核对命令')
      return
    }
    conn?.send(Uint8Array.of(13))
  }
  if (conn) void invoke('audit_risk', { id: conn.id, approved }).catch(() => {})
  void nextTick(focus)
}
let removeHostObserver: (() => void) | undefined
let removeVisibility: (() => void) | undefined
let releaseHistory: (() => void) | undefined
const connectionGeneration = props.tab.connectionId
watch(hidden, (masked) => {
  if (masked)
    void invoke('log_stop_connection', {
      id: { tabId: props.tab.tabId, connectionId: connectionGeneration },
    }).catch(() => {})
})
let disposed = false,
  frame = 0
let expected = 0
const subs: IDisposable[] = []
let timeline: LineTimeline | undefined
type GutterRow = { row: number; meta?: LineMetadata; fold: boolean }
const gutterDigits = ref(2)
const gutter = computed(() =>
  gutterColumns(
    props.preferences.showLineTimestamps,
    props.preferences.showLineNumbers,
    gutterDigits.value,
  ),
)
const gutterWidth = computed(() => gutter.value.width)
const gutterRows = shallowRef<GutterRow[]>([])
const gutterGeometry = shallowRef({ top: 0, rowHeight: 0 })
let gutterDirty = true,
  gutterSignature = ''
const gutterWork = frameTask(() => {
  if (
    disposed ||
    !props.visible ||
    hidden.value ||
    document.hidden ||
    !gutterWidth.value ||
    !timeline
  )
    return
  if (gutterDirty) {
    const screen = host.value?.querySelector<HTMLElement>('.xterm-screen')
    if (!host.value || !screen?.clientHeight || !term.rows) return
    gutterGeometry.value = {
      top: host.value.offsetTop + screen.offsetTop,
      rowHeight: screen.clientHeight / term.rows,
    }
    gutterDirty = false
  }
  const buffer = term.buffer.active,
    cursor = buffer.baseY + buffer.cursorY
  // Grow only when a connection crosses a digit boundary. Scrolling back to
  // smaller numbers keeps its terminal columns and gutter width stable.
  const digits = lineNumberDigits(timeline.lastNumber)
  if (digits > gutterDigits.value) gutterDigits.value = digits
  const rows = timeline.visible().map((meta, index) => {
    const row = buffer.viewportY + index
    let fold = false
    if (meta && !meta.continuation && row < cursor) {
      const text = buffer.getLine(row)?.translateToString(true) ?? ''
      const prompt = commandPrompt(text)
      fold = !!prompt && !!text.slice(prompt.length).trim()
    }
    return { row, meta, fold }
  })
  const signature = JSON.stringify(rows)
  if (signature !== gutterSignature) {
    gutterSignature = signature
    gutterRows.value = rows
  }
})
function scheduleGutter(geometry = false) {
  if (geometry) gutterDirty = true
  if (props.visible && gutterWidth.value && !hidden.value) gutterWork.schedule()
}

const outputRows = shallowRef<ViewRow[]>([])
const outputLimited = ref(false),
  outputFollowing = ref(true),
  outputSelection = ref(false)
const initialFold = ref<string>()
let outputTimer: ReturnType<typeof setTimeout> | undefined
function assignOutput(sample: RecentOutput) {
  const previous = new Map(outputRows.value.map((row) => [row.key, row]))
  const seen = new Set<string>()
  const rows = sample.lines.map(({ first, text }) => {
    const meta = timeline?.metadata(first)
    let key = meta ? 'line-' + meta.number : 'row-' + first
    if (seen.has(key)) key += '-' + first
    seen.add(key)
    const old = previous.get(key)
    if (
      old &&
      old.text === text &&
      old.meta?.number === meta?.number &&
      old.meta?.time === meta?.time &&
      old.meta?.continuation === meta?.continuation
    )
      return old
    return { key, text, meta }
  })
  if (rows.length !== outputRows.value.length || rows.some((row, i) => row !== outputRows.value[i]))
    outputRows.value = rows
  outputLimited.value = sample.limited
}
function refreshOutput() {
  if (!props.tab.outputView || !outputFollowing.value || hidden.value || disposed) return
  assignOutput(recentOutput(term))
}
function scheduleOutput() {
  if (
    !props.tab.outputView ||
    !outputFollowing.value ||
    !props.visible ||
    document.hidden ||
    outputTimer
  )
    return
  outputTimer = setTimeout(() => {
    outputTimer = undefined
    refreshOutput()
  }, 240)
}
function closeOutput(restoreFocus = true) {
  clearTimeout(outputTimer)
  outputTimer = undefined
  props.tab.outputView = false
  outputRows.value = []
  initialFold.value = undefined
  if (restoreFocus) void nextTick(focus)
}
function openOutput(row?: number) {
  if (disposed || hidden.value || !props.active || term.buffer.active.type !== 'normal') return
  if (props.tab.outputView) return closeOutput()
  outputFollowing.value = row === undefined
  outputSelection.value = false
  initialFold.value = undefined
  props.tab.outputView = true
  if (row !== undefined) {
    assignOutput(outputFrom(term, row))
    initialFold.value = outputRows.value[0]?.key
    return
  }
  const selection = term.getSelection()
  if (selection) {
    const selected = selection.slice(-256 * 1024).split(/\r?\n/)
    outputRows.value = selected
      .slice(-500)
      .map((text, index) => ({ key: 'selection-' + index, text }))
    outputLimited.value = selection.length > 256 * 1024 || selected.length > 500
    outputSelection.value = true
    outputFollowing.value = false
  } else refreshOutput()
}
function followOutput(following: boolean) {
  outputFollowing.value = following
  if (following) {
    outputSelection.value = false
    refreshOutput()
  }
}
watch(
  () => [props.active, props.visible, hidden.value],
  () => {
    if (!props.active || !props.visible || hidden.value) {
      if (props.tab.outputView) closeOutput(false)
    }
    if (!props.visible || hidden.value) {
      gutterWork.clear()
      gutterRows.value = []
      gutterSignature = ''
    } else scheduleGutter(true)
  },
)
watch(
  gutterWidth,
  () => {
    scheduleGutter(true)
    measure()
  },
  { flush: 'post' },
)
const syncScrollWork = frameTask(() => {
  if (!props.active || !props.visible || !props.split || disposed) return
  const b = term.buffer.active
  if (b.type === 'normal' && b.baseY > 0) emit('scrollRatio', b.viewportY / b.baseY)
})
const question = ref<Prompt>()
const values = ref<string[]>([])
const answerForm = ref<HTMLFormElement>()
async function reply(accept: boolean) {
  if (hidden.value) return
  const q = question.value
  if (!q) return
  const data = accept ? (q.kind === 'host' ? ['trust'] : values.value.slice()) : null
  question.value = undefined
  values.value = []
  try {
    await conn?.reply(q.request, data)
  } catch {
    emit('notify', '提示已过期')
  }
  focus()
}
function paste(text: string) {
  if (
    !disposed &&
    !hidden.value &&
    !props.tab.outputView &&
    !readOnly.value &&
    props.active &&
    props.tab.phase === 'online'
  ) {
    if (props.tab.nativeReady && /[\r\n]/.test(text)) shell.forget()
    term.paste(text)
    focus()
  }
}
function dropPath(event: DragEvent) {
  const path = takePath(event, props.tab.connectionId)
  if (!path || !props.active || term.buffer.active.type !== 'normal' || visibleOverlay(true)) return
  checkPaste(path)
}
function onPaste(e: ClipboardEvent) {
  e.stopImmediatePropagation()
  e.preventDefault()
  if (!props.active || props.tab.phase !== 'online') return
  checkPaste(e.clipboardData?.getData('text/plain') ?? '')
}
function checkPaste(text: string) {
  if (
    !text ||
    disposed ||
    hidden.value ||
    props.tab.outputView ||
    !props.active ||
    props.tab.phase !== 'online'
  )
    return
  if (readOnly.value) {
    emit('notify', '当前连接已启用只读保护')
    return
  }
  if (new TextEncoder().encode(text).length > 1024 * 1000) {
    emit('notify', '粘贴过长，请分段或上传文件')
    return
  }
  if (
    (props.tab.target.type === 'ssh' && props.tab.target.profile.meta?.env === '生产') ||
    /[\x00-\x1f\x7f]/.test(text)
  )
    emit('paste', text)
  else paste(text)
}
const menu = ref<{ x: number; y: number; selected: boolean }>()
let readGeneration = 0
function closeMenu() {
  menu.value = undefined
  void nextTick(focus)
}
function menuAction(action: 'copy' | 'paste' | 'select' | 'clear' | 'search' | 'analyze') {
  if (action === 'analyze') {
    menu.value = undefined
    if (props.active && !disposed && !hidden.value) {
      const selected = term.getSelection().slice(-65536)
      if (selected.trim()) emit('analyze', selected)
    }
    return
  }
  if (action === 'search') {
    menu.value = undefined
    emit('search')
    return
  }
  if (action === 'copy') copySelection()
  if (action === 'select') term.selectAll()
  if (action === 'clear') term.clear()
  closeMenu()
  if (action === 'paste') void clipboardPaste()
}
function copySelection() {
  const text = term.getSelection()
  if (!text || disposed || hidden.value || !props.active) return
  try {
    void copyText(text).catch(() => emit('notify', '无法写入剪贴板'))
  } catch {
    emit('notify', '无法写入剪贴板')
  }
}
async function clipboardPaste() {
  if (disposed || props.tab.outputView || !props.active || props.tab.phase !== 'online') return
  if (readOnly.value) {
    emit('notify', '当前连接已启用只读保护')
    return
  }
  const turn = ++readGeneration
  try {
    const text = await navigator.clipboard.readText()
    await nextTick()
    if (disposed || turn !== readGeneration || props.tab.fileManager || visibleOverlay(true)) return
    checkPaste(text)
  } catch {
    if (!disposed && turn === readGeneration) emit('notify', '无法读取剪贴板，请用 Ctrl+V 粘贴')
  }
}
function context(e: MouseEvent) {
  if (!e.shiftKey && term.modes.mouseTrackingMode !== 'none') return
  e.preventDefault()
  e.stopImmediatePropagation()
  if (!props.active || disposed || hidden.value || visibleOverlay(true)) return
  const selected = term.hasSelection()
  if (e.shiftKey || props.preferences.right === 'menu')
    menu.value = { x: e.clientX, y: e.clientY, selected }
  else if (props.preferences.right === 'smart' && selected) {
    copySelection()
    term.clearSelection()
  } else void clipboardPaste()
}
function selectedByMouse(e: MouseEvent) {
  if (
    e.button === 0 &&
    props.active &&
    !disposed &&
    props.preferences.autoCopy &&
    !visibleOverlay(true)
  )
    copySelection()
}
function beginSelect(e: MouseEvent) {
  if (e.button === 0 && props.preferences.autoCopy)
    window.addEventListener('mouseup', selectedByMouse, { once: true })
}
watch(
  () => [props.active, props.tab.phase, props.tab.fileManager, hidden.value],
  () => {
    ++readGeneration
    menu.value = undefined
    if (hidden.value) values.value = []
    if (riskLine.value && (!props.active || props.tab.phase !== 'online' || hidden.value)) {
      riskLine.value = ''
      riskBox.value?.close()
    }
    window.removeEventListener('mouseup', selectedByMouse)
  },
  { flush: 'sync' },
)
const encoder = new TextEncoder()
const timing = new InputTiming()
const adaptive = new AdaptivePrediction()
const automatic = () => props.tab.predictInput && props.tab.predictAuto
watch(
  () => [props.tab.connectionId, props.tab.predictInput, props.tab.predictAuto],
  () => {
    adaptive.reset(automatic() ? props.tab.ping : undefined)
    props.tab.predicting = !!automatic() && adaptive.active
  },
  { flush: 'sync' },
)
const writer = new OutputQueue(
  () => props.visible && !document.hidden,
  (bytes, done) => term.write(bytes, done),
  (end) => {
    timing.parsed(end)
    conn?.ack(end)
    if (host.value?.hasAttribute('data-measure'))
      host.value.dispatchEvent(new CustomEvent('parsed', { detail: end }))
  },
)
function adjustHistory() {
  const lines = lineBudget(props.preferences.scroll, sessions.liveCount, term.cols)
  if (term.options.scrollback !== lines) term.options.scrollback = lines
}
watch(() => sessions.liveCount, adjustHistory)
function handle(e: Event) {
  if (disposed || props.tab.connectionId !== connectionGeneration) return
  if (e.type === 'route') {
    props.tab.jumpProfile = e.jump
    props.tab.routeHops = e.hops ?? (e.jump ? [e.jump] : [])
    props.tab.routeIndex = undefined
  } else if (e.type === 'routeProgress') {
    props.tab.routeIndex = e.index
  } else if (e.type === 'tunnelRecovery') {
    if (props.tab.tunnelRecovery) props.tab.tunnelRecovery.running = false
    props.tab.pendingTunnels = e.retry
      ? mergeRestores(props.tab.pendingTunnels ?? [], e.tunnels)
      : []
  } else if (e.type === 'health') {
    if (props.tab.phase !== 'online') return
    props.tab.missed = e.misses
    if (!e.misses) {
      props.tab.ping = e.elapsed
      if (automatic()) props.tab.predicting = adaptive.heartbeat(e.elapsed)
    }
  } else if (e.type === 'prompt') {
    question.value = e
    values.value = e.fields.map(() => '')
    void nextTick(() => {
      if (props.active) answerForm.value?.querySelector('input')?.focus()
    })
  } else if (e.type === 'state') {
    if (e.phase === 'offline') {
      timing.clear()
      props.tab.forward = undefined
      props.tab.tunnels = undefined
      if (props.tab.tunnelRecovery) props.tab.tunnelRecovery.running = false
      question.value = undefined
      values.value = []
    }
    if (
      props.tab.target.type === 'ssh' &&
      props.tab.phase !== e.phase &&
      (e.phase === 'online' || (e.phase === 'offline' && e.reason && e.reason !== 'cancel'))
    ) {
      void sessions
        .statistics(props.tab.target.profile.id, e.phase === 'online' ? '' : e.reason)
        .catch(() => {})
    }
    props.tab.phase = e.phase
    props.tab.reason = e.reason ? explain(e.reason) : ''
    if (e.phase === 'online') {
      if (!hidden.value && props.tab.target.type === 'ssh' && !props.tab.temporary) {
        void invoke('log_start', {
          id: { tabId: props.tab.tabId, connectionId: connectionGeneration },
          kind: { kind: 'terminal' },
          automatic: true,
        }).catch(() => {})
      }
      props.tab.ping = undefined
      props.tab.missed = 0
      props.tab.activity = Date.now()
      measure()
      focus()
    }
    emit('connectionState', connectionGeneration, e.phase, e.retry, e.reason)
  } else if (e.type === 'output') {
    if (expected + e.data.length !== e.end) {
      fail('order')
      void conn?.close()
      return
    }
    if (!props.active) props.tab.unread = true
    if (Date.now() - (props.tab.activity || 0) > 1000) props.tab.activity = Date.now()
    expected = e.end
    const chunk = new Uint8Array(e.data)
    if (props.tab.rolling) scrollHistory.value?.feed(chunk)
    if (host.value?.dataset.measure === 'sequence')
      host.value.dispatchEvent(new CustomEvent('replay-chunk', { detail: chunk }))
    timing.received(e.end, chunk.length)
    writer.push(chunk)
  }
}
function fail(reason: unknown) {
  if (disposed || props.tab.connectionId !== connectionGeneration) return
  if (reason === 'tooLarge') {
    emit('notify', '输入超出队列限制，请分段发送')
    return
  }
  props.tab.phase = 'offline'
  props.tab.reason = reason === 'order' ? '数据序号不连续' : '连接已结束'
  emit('connectionState', connectionGeneration, 'offline', false, String(reason))
}
let lastCols = 0,
  lastRows = 0
function measure() {
  if (frame || disposed || !props.visible || !host.value) return
  frame = requestAnimationFrame(() => {
    frame = 0
    if (!props.visible || !host.value?.clientWidth || !host.value.clientHeight || disposed) return
    fit.fit()
    adjustHistory()
    scheduleGutter(true)
    props.tab.cols = term.cols
    props.tab.rows = term.rows
    shell.layout()
    if (
      conn &&
      props.tab.phase === 'online' &&
      (term.cols !== lastCols || term.rows !== lastRows)
    ) {
      lastCols = term.cols
      lastRows = term.rows
      void conn.resize(term.cols, term.rows)
    }
  })
}
function syncHostObserver() {
  removeHostObserver?.()
  removeHostObserver = undefined
  if (props.visible && host.value && !disposed) {
    removeHostObserver = observeTerminalHost(host.value, measure)
  } else if (frame) {
    cancelAnimationFrame(frame)
    frame = 0
  }
}
let generation = 0
let gpu: WebglAddon | undefined
let loss: IDisposable | undefined
function disableGpu() {
  loss?.dispose()
  loss = undefined
  gpu?.dispose()
  gpu = undefined
  props.tab.renderer = 'DOM'
}
function fallback() {
  disableGpu()
  emit('fallback')
  emit('notify', '图形加速不可用，已恢复默认渲染')
  measure()
}
async function syncRenderer() {
  const turn = ++generation
  disableGpu()
  if (!props.active || !props.accelerate || disposed) return
  try {
    const { WebglAddon } = await import('@xterm/addon-webgl')
    if (disposed || turn !== generation) return
    gpu = new WebglAddon()
    loss = gpu.onContextLoss(fallback)
    term.loadAddon(gpu)
    props.tab.renderer = 'WebGL'
    measure()
  } catch {
    if (turn === generation && !disposed) fallback()
  }
}
watch(() => props.active && props.accelerate, syncRenderer, { flush: 'post' })
const focus = () => {
  if (
    disposed ||
    hidden.value ||
    props.tab.outputView ||
    !props.active ||
    document.querySelector('dialog[open]')
  )
    return
  if (question.value) answerForm.value?.querySelector<HTMLElement>('input,button')?.focus()
  else term.focus()
}
function revealTerminal() {
  props.tab.masked = false
  void nextTick(focus)
}
watch(
  () => props.active,
  async (visible) => {
    if (!visible) {
      syncScrollWork.clear()
      timing.cancel()
      search.suspend()
    }
    if (visible) {
      await nextTick()
      measure()
      focus()
    }
  },
)
watch(
  () => props.visible,
  () => {
    syncHostObserver()
    if (props.visible) writer.foreground()
    measure()
  },
  { flush: 'post' },
)
watch(
  () => props.fontSize,
  (val) => {
    term.options.fontSize = val
    measure()
  },
)
watch(
  () => props.preferences,
  (model) => {
    term.options = terminalOptions(model)
    adjustHistory()
    syncHighlight()
    measure()
  },
)
watch(
  () => props.active,
  (active) => {
    if (!active) remoteOpen.value = false
  },
)
function wakeOutput() {
  if (document.hidden) {
    timing.cancel()
    gutterWork.clear()
  } else if (props.visible) {
    writer.foreground()
    scheduleGutter(true)
    scheduleOutput()
  }
}
onMounted(() => {
  removeVisibility = watchTerminalVisibility(wakeOutput)
  releaseHistory = loadJournal(props.tab.target)
  term.loadAddon(fit)
  term.open(host.value!)
  adjustHistory()
  timeline = new LineTimeline(term)
  props.tab.outputView = false
  shell.mount()
  props.tab.cwd = undefined
  subs.push(
    term.parser.registerOscHandler(7, (value) => {
      if (!disposed && props.tab.target.type === 'ssh' && term.buffer.active.type === 'normal') {
        const path = cwd(value, props.tab.target.profile.host)
        shell.reportCwd(path)
        if (path) props.tab.cwd = path
      }
      return true
    }),
  )
  subs.push(provideLinks(term, props.tab.target.type === 'ssh', linkClicked))
  syncHighlight()
  void syncRenderer()
  measure()
  const { tabId, connectionId, target } = props.tab
  const connectionTarget =
    target.type === 'ssh' && props.tab.autoRecovering
      ? {
          ...target,
          recovery: {
            saved: !props.tab.temporary,
            jump: props.tab.jumpProfile ?? null,
            hops: props.tab.routeHops,
          },
        }
      : target
  conn = new Connection({ tabId, connectionId }, connectionTarget, handle, fail)
  subs.push(
    term.onScroll(() => {
      if (props.active && props.visible && props.split && !disposed) syncScrollWork.schedule()
      scheduleGutter()
    }),
    term.onWriteParsed(() => {
      scheduleGutter()
      scheduleOutput()
    }),
    term.onResize(() => scheduleGutter(true)),
    term.buffer.onBufferChange(() => {
      if (term.buffer.active.type !== 'normal' && props.tab.outputView) closeOutput()
      scheduleGutter(true)
    }),
    term.onKey(({ domEvent: e }) => {
      if (
        props.active &&
        props.visible &&
        !document.hidden &&
        props.tab.phase === 'online' &&
        term.buffer.active.type === 'normal' &&
        (props.tab.nativeReady || props.tab.shellReady || props.tab.target.type === 'echo') &&
        !writer.queued &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        !e.isComposing &&
        e.key.length === 1
      )
        timing.begin()
      else timing.cancel()
    }),
    term.onRender(() => {
      const sample = timing.rendered()
      if (sample && automatic()) props.tab.predicting = adaptive.sample(sample.first)
    }),
    term.onData((data) => {
      if (
        !hidden.value &&
        !props.tab.outputView &&
        !readOnly.value &&
        props.tab.phase === 'online'
      ) {
        if (Date.now() - (props.tab.activity || 0) > 500) props.tab.activity = Date.now()
        conn?.send(encoder.encode(data))
      }
    }),
  )
  subs.push(
    term.onBinary((data) => {
      if (!hidden.value && !props.tab.outputView && !readOnly.value && props.tab.phase === 'online')
        conn?.send(Uint8Array.from(data, (c) => c.charCodeAt(0)))
    }),
  )
  syncHostObserver()
  focus()
})
onBeforeUnmount(() => {
  disposed = true
  removeVisibility?.()
  releaseHistory?.()
  writer.dispose()
  gutterWork.clear()
  closeOutput(false)
  timeline?.dispose()
  syncScrollWork.clear()
  window.removeEventListener('mouseup', selectedByMouse)
  removeHostObserver?.()
  cancelAnimationFrame(frame)
  subs.forEach((s) => s.dispose())
  void conn?.close().catch(() => emit('notify', '会话清理失败'))
  values.value = []
  disableGpu()
  highlights?.dispose()
  search.dispose()
  term.dispose()
})
defineExpose({
  toggleOutput: () => openOutput(),
  showRemote: () => {
    remoteOpen.value = true
  },
  showScroll: () => scrollHistory.value?.open(),
  metrics: () => ({
    response: timing.snapshot(),
    queued: writer.queued,
    peak: writer.peak,
    parse: writer.latency,
    lines: term.options.scrollback || 0,
    input: conn?.waiting ?? 0,
  }),
  syncScroll: (ratio: number) => {
    if (disposed || props.active || !props.visible) return
    const b = term.buffer.active
    if (b.type === 'normal') {
      const line = Math.round(b.baseY * ratio)
      if (b.viewportY !== line) term.scrollToLine(line)
    }
  },
  integration: () => {
    askShell.value = true
    void nextTick(() => integration.value?.showModal())
  },
  showBlocks: () => (showBlocks.value = true),
  snapshot: () => (hidden.value ? undefined : capture(term)),
  copySelection,
  clipboardPaste,
  focus,
  paste,
  command: (text: string, run: boolean) => {
    if (disposed || hidden.value || props.tab.phase !== 'online' || readOnly.value) return
    if (props.tab.outputView) closeOutput()
    if (props.tab.nativeReady && (run || /[\r\n]/.test(text))) shell.forget()
    term.paste(text)
    if (run && (term.modes.bracketedPasteMode || !/[\n\r]$/.test(text)))
      conn?.send(new Uint8Array([13]))
  },
  disconnect: () => conn?.close(),
  clear: () => {
    term.clear()
    scheduleGutter(true)
    scheduleOutput()
    focus()
  },
  contains: (word: string, options: FindOptions, cancelled: () => boolean) =>
    containsText(term, word, options, () => disposed || hidden.value || cancelled()),
  find: search.find,
  clearFind: search.clear,
})
</script>
<template>
  <div
    class="pane"
    :class="{ 'privacy-masked': tab.masked }"
    :style="{
      '--terminal-bg': colors.background,
      '--viewport-bg': preferences.opacity < 100 ? 'transparent' : colors.background,
      '--terminal-left': (gutterWidth ? gutterWidth + 12 : 20) + 'px',
      '--terminal-split-left': (gutterWidth ? gutterWidth + 8 : 10) + 'px',
      '--gutter-time-width': gutter.time + 'px',
      '--gutter-number-width': gutter.number + 'px',
      '--gutter-fold-width': gutter.fold + 'px',
      '--gutter-muted': colorValue(preferences, 'brightBlack'),
      '--gutter-number': colorValue(preferences, 'cyan'),
      backgroundColor: backdrop,
    }"
  >
    <RemoteHints
      v-if="remoteOpen && active && tab.phase === 'online'"
      :tab="tab"
      :enabled="preferences.autoComplete && (preferences.inlineHint || preferences.suggestList)"
      :controller="shell.remote"
      @close="closeRemote"
    />
    <ScrollHistory
      v-if="tab.target.type === 'ssh' && !tab.temporary && tab.phase === 'online'"
      ref="scrollHistory"
      :tab="tab"
      @warn="(s) => emit('notify', s)"
    />
    <button v-if="split" class="split-head" @click="focus">
      <small>#{{ index }}</small>
      <Environment v-if="tab.target.type === 'ssh'" :profile="tab.target.profile" />
      <i class="dot" :class="tab.phase"></i>
      <span class="truncate">{{ displayTabName(tab) }}</span>
      <span class="grow"></span>
      <small>{{ tab.cols }} × {{ tab.rows }}</small>
    </button>
    <div v-if="tab.masked" class="privacy-mask">
      <EyeOff :size="30" />
      <strong>{{ uiText('终端内容已遮罩') }}</strong>
      <span>{{ uiText('SSH 连接与输出接收继续运行。') }}</span>
      <button class="ghost" @click="revealTerminal">{{ uiText('显示终端') }}</button>
    </div>
    <div
      v-if="gutterWidth && visible && !hidden && gutterRows.length"
      class="terminal-gutter"
      :style="{ top: gutterGeometry.top + 'px', width: gutterWidth + 'px' }"
      :aria-label="uiText('终端时间与行号')"
    >
      <div
        v-for="item in gutterRows"
        :key="item.row"
        class="terminal-gutter-row"
        :style="{
          height: gutterGeometry.rowHeight + 'px',
          lineHeight: gutterGeometry.rowHeight + 'px',
        }"
        :data-output-line="item.meta?.number"
        :data-continuation="item.meta?.continuation || undefined"
      >
        <span v-if="preferences.showLineTimestamps" class="gutter-time">
          {{ item.meta ? displayTime(item.meta.time) : '' }}
        </span>
        <span v-if="preferences.showLineNumbers" class="gutter-number">
          {{ item.meta ? (item.meta.continuation ? '↳' : item.meta.number) : '' }}
        </span>
        <button
          v-if="item.fold"
          class="gutter-fold"
          :aria-label="uiText('折叠命令输出')"
          :title="uiText('在输出视图中折叠此命令')"
          @click="openOutput(item.row)"
        >
          <ChevronRight :size="13" />
        </button>
        <span v-else class="gutter-fold-placeholder"></span>
      </div>
    </div>
    <div
      ref="host"
      @mousedown.capture="beginSelect"
      @contextmenu.capture="context"
      @dragover.prevent
      @drop.prevent.stop.capture="dropPath"
      @paste.capture="onPaste"
      class="terminal-host"
      :inert="hidden || tab.outputView"
      :aria-label="displayTabName(tab)"
    />
    <OutputView
      v-if="tab.outputView && visible && active && !hidden"
      :class="{ 'output-in-split': split }"
      :rows="outputRows"
      :limited="outputLimited"
      :following="outputFollowing"
      :selection="outputSelection"
      :numbers="preferences.showLineNumbers"
      :timestamps="preferences.showLineTimestamps"
      :initial-fold="initialFold"
      @close="closeOutput()"
      @follow="followOutput"
      @notify="emit('notify', $event)"
    />
    <span v-if="previewText" class="ghost-hint echo-preview" :style="ghostStyle" aria-hidden="true">
      {{ previewText }}
    </span>
    <span v-else-if="ghost" class="ghost-hint" :style="ghostStyle" aria-hidden="true">
      {{ ghost }}
    </span>
    <div
      v-if="preferences.suggestList && list.length"
      class="live-hints"
      :class="{ compact: compactList }"
      :aria-label="uiText('命令候选')"
      role="listbox"
      :style="listStyle"
      @mousedown.prevent
    >
      <button
        v-for="(item, i) in list"
        :key="item.text"
        :class="{ selected: choice === i }"
        role="option"
        tabindex="-1"
        :aria-selected="choice === i"
        :title="item.text + ' · ' + displayHintHelp(item)"
        @mousedown.left.prevent="accept(i)"
      >
        <code>
          <bdi
            v-for="(part, n) in shell.displayParts(item.text)"
            :key="n"
            class="truncate"
            dir="ltr"
          >
            {{ part }}
          </bdi>
        </code>
        <span class="truncate">{{ displayHintHelp(item) }}</span>
        <small>
          {{ item.star ? '★ ' : '' }}{{ uiMessage(item.source)
          }}{{ item.count ? ' · ' + item.count : '' }}
        </small>
      </button>
      <div v-if="argumentHelp" class="parameter-help">
        <strong>{{ uiMessage(argumentHelp.label) }}</strong>
        <span>{{ uiMessage(argumentHelp.detail) }}</span>
      </div>
      <div>
        {{ list.length }} {{ uiText('项 ·') }}
        {{ expanded ? uiText('↑ ↓ 选择') : uiText('Ctrl+Space 选择') }}　
        {{
          tabAccept
            ? uiText('Tab 填入')
            : preferences.hintTab === 'shell'
              ? uiText('Tab 由 Shell 补全')
              : ''
        }}　
        <span v-if="ghost && preferences.hintRight !== 'shell'">
          → {{ preferences.hintRight === 'all' ? uiText('续写') : uiText('逐词') }}　
        </span>
        {{ uiText('Esc 收起') }}
      </div>
    </div>
    <div
      v-else-if="argumentHelp && preferences.suggestList"
      class="parameter-help parameter-only"
      :style="listStyle"
      :aria-label="uiText('参数用途')"
    >
      <strong>{{ uiMessage(argumentHelp.label) }}</strong>
      <span>{{ uiMessage(argumentHelp.detail) }}</span>
    </div>
    <CommandBlocks
      v-if="showBlocks"
      :blocks="blocks"
      :running="running"
      :tab="tab"
      @close="showBlocks = false"
    />
    <dialog
      v-if="askShell"
      @close="askShell = false"
      ref="integration"
      class="panel integrate"
      :aria-label="uiText('启用 Shell 集成')"
    >
      <h2>{{ uiText('启用 Shell 集成') }}</h2>
      <p>
        {{ uiText('仅在') }} {{ displayTabName(tab) }}
        {{
          uiText(
            '的 Bash 4.4 或更高版本空白提示符下使用。请确认当前不在密码输入、编辑器、交互程序或命令执行中。',
          )
        }}
      </p>
      <p>
        {{
          uiText(
            '将发送并执行以下一行来标记命令边界，修改当前 Shell 的提示符和钩子，退出后失效。不会编辑启动文件，Shell 自己可能记录本行。支持 OSC 133 的 Shell 可自动识别。',
          )
        }}
      </p>
      <p v-if="tab.target.type === 'local'">
        {{ uiText('本机 Bash 将使用 TideTerm> 提示符，便于在 Windows 画面刷新后核对命令起点。') }}
      </p>
      <pre class="detail">{{ setupLine }}</pre>
      <p>
        {{
          uiText(
            '普通 SSH 提示符已支持自动补全。此处可额外启用命令块和退出码，历史保存另行开启。不要在含敏感数据的会话中开启记录。',
          )
        }}
      </p>
      <div class="actions">
        <button class="ghost" @click="integration?.close()">{{ uiText('取消') }}</button>
        <button
          class="primary"
          :disabled="tab.phase !== 'online' || tab.shellReady"
          @click="setupBash"
        >
          {{ uiText('仅在本次 Bash 启用') }}
        </button>
      </div>
    </dialog>
    <dialog
      v-if="url"
      ref="checkUrl"
      @close="url = ''"
      class="panel integrate"
      :aria-label="uiText('打开网址')"
    >
      <h2>{{ uiText('在系统浏览器中打开网址') }}</h2>
      <p>{{ uiText('网址来自终端输出，请确认域名和路径可信。') }}</p>
      <pre class="detail">{{ url }}</pre>
      <div class="actions">
        <button class="ghost" @click="checkUrl?.close()">{{ uiText('取消') }}</button>
        <button class="primary" @click="openBrowser">{{ uiText('打开网址') }}</button>
      </div>
    </dialog>
    <MouseMenu
      v-if="menu"
      v-bind="menu"
      :online="tab.phase === 'online'"
      @close="closeMenu"
      @copy="menuAction('copy')"
      @paste="menuAction('paste')"
      @select="menuAction('select')"
      @clear="menuAction('clear')"
      @search="menuAction('search')"
      @analyze="menuAction('analyze')"
    />
    <div v-if="question && tab.target.type === 'ssh'" class="veil">
      <form
        ref="answerForm"
        class="panel"
        @submit.prevent="reply(true)"
        @keydown.esc="reply(false)"
        autocomplete="off"
      >
        <h2>
          {{
            question.kind === 'host'
              ? uiText('核验服务器指纹')
              : question.kind === 'interactive'
                ? uiText('键盘交互认证')
                : question.kind === 'agent'
                  ? uiText('选择 SSH Agent 公钥')
                  : question.kind === 'proxy'
                    ? uiText('代理身份验证')
                    : uiText('身份验证')
          }}
        </h2>
        <div class="endpoint">
          {{
            question.endpoint ||
            tab.target.profile.user + '@' + tab.target.profile.host + ':' + tab.target.profile.port
          }}
        </div>
        <p v-if="question.kind === 'host'">
          {{ uiText('首次连接这台服务器。请通过可信渠道核对以下指纹，再保存并连接。') }}
        </p>
        <pre v-if="question.detail" class="detail">{{ question.detail }}</pre>
        <Environment v-if="tab.target.type === 'ssh'" :profile="tab.target.profile" />
        <label v-for="([title, echo], i) in question.fields" :key="i">
          {{ question.kind === 'interactive' ? title : uiText(title) }}
          <input
            v-model="values[i]"
            :type="echo ? 'text' : 'password'"
            :aria-label="question.kind === 'interactive' ? title : uiText(title)"
            autocomplete="off"
          />
        </label>
        <div class="actions">
          <button type="button" class="ghost" @click="reply(false)">{{ uiText('取消') }}</button>
          <button class="primary" type="submit">
            {{ question.kind === 'host' ? uiText('信任并保存') : uiText('登录') }}
          </button>
        </div>
      </form>
    </div>
    <div class="empty" v-else-if="tab.phase === 'offline' && !expected">
      <b>{{ uiText('连接已结束') }}</b>
      <span>{{ uiMessage(tab.reason) }}</span>
      <button class="primary" @click="emit('reconnect')">{{ uiText('重试连接') }}</button>
      <small>{{ uiText('也可按 Enter 重连') }}</small>
    </div>
    <dialog
      v-if="riskLine"
      ref="riskBox"
      class="panel risk-dialog"
      :aria-label="uiText('生产环境风险操作确认')"
      @cancel.prevent="answerRisk(false)"
    >
      <h2>{{ uiText('确认生产环境风险命令') }}</h2>
      <div v-if="tab.target.type === 'ssh'" class="endpoint">
        {{ displayTabName(tab) }} · {{ tab.target.profile.user }}@{{ tab.target.profile.host }}:{{
          tab.target.profile.port
        }}
      </div>
      <pre class="detail">{{ riskLine }}</pre>
      <p>{{ uiText('该命令可能影响文件、服务或系统状态。确认后向当前命令行发送回车。') }}</p>
      <div class="actions">
        <button ref="riskCancel" class="ghost" @click="answerRisk(false)">
          {{ uiText('取消') }}
        </button>
        <button class="primary" @click="answerRisk(true)">{{ uiText('确认执行风险命令') }}</button>
      </div>
    </dialog>
  </div>
</template>
<style scoped>
.terminal-gutter {
  position: absolute;
  left: 8px;
  font:
    12px Consolas,
    'Microsoft YaHei UI',
    monospace;
  font-variant-numeric: tabular-nums;
  color: var(--gutter-muted);
  border-right: 1px solid color-mix(in srgb, var(--gutter-muted) 22%, transparent);
  pointer-events: none;
  user-select: none;
  overflow: hidden;
}
.divided .terminal-gutter {
  left: 4px;
}
.terminal-gutter-row {
  display: flex;
  align-items: center;
  white-space: nowrap;
  overflow: hidden;
}
.gutter-time {
  flex: none;
  width: var(--gutter-time-width);
}
.gutter-number {
  flex: none;
  width: var(--gutter-number-width);
  padding-right: 2px;
  text-align: right;
  color: var(--gutter-number);
}
.gutter-fold,
.gutter-fold-placeholder {
  flex: none;
  width: var(--gutter-fold-width);
}
.gutter-fold {
  height: 100%;
  display: grid;
  place-items: center;
  pointer-events: auto;
  color: var(--gutter-number);
  border-radius: 4px;
}
.gutter-fold:hover {
  background: color-mix(in srgb, var(--gutter-number) 17%, transparent);
}
.output-in-split {
  top: 29px;
}
.privacy-masked > :not(.privacy-mask):not(.split-head),
.privacy-masked > :not(.privacy-mask):not(.split-head) * {
  visibility: hidden !important;
  pointer-events: none !important;
}
.privacy-mask {
  position: absolute;
  inset: 0;
  z-index: 8;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--soft);
  background: var(--bg);
}
.privacy-mask > strong {
  font-size: 17px;
  color: var(--mint);
}
.risk-dialog {
  margin: auto;
  max-width: 560px;
  width: 90%;
}
.ghost-hint,
.live-hints {
  position: absolute;
  z-index: 6;
}
.ghost-hint {
  white-space: pre;
  pointer-events: none;
  overflow: hidden;
  color: light-dark(#526579, #8591a3);
}
.ghost-hint.echo-preview {
  color: var(--mint);
  text-decoration: underline dotted;
  transform: translateX(-1px);
  box-shadow: 1px 0 0 currentColor;
  background: var(--terminal-bg);
}
.live-hints {
  box-sizing: border-box;
  overscroll-behavior: contain;
  background: light-dark(#f4f7fa, #111b28);
  border: 1px solid light-dark(#c7d4e1, #34455d);
  padding: 4px;
  box-shadow: 0 12px 24px #0105096b;
  border-radius: 8px;
  font-size: 12px;
  color: light-dark(#225b83, #dbe4f2);
  overflow: auto;
}
.live-hints button {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 6px 9px;
  border-radius: 4px;
  text-align: left;
}
.live-hints button.selected {
  background: light-dark(#dce7f1, #23424e);
  box-shadow: inset 3px 0 var(--mint);
}
.live-hints button:hover {
  background: light-dark(#dce7f1, #284651);
}
.live-hints.compact button {
  gap: 5px;
  padding-inline: 7px;
}
.live-hints.compact button > span {
  display: none;
}
.live-hints.compact code {
  flex: 1;
}
.live-hints small {
  white-space: nowrap;
}
.live-hints code {
  display: flex;
  min-width: 0;
  flex: 1.4;
  font-size: 13px;
  color: light-dark(#14654d, #93f0d3);
}
.live-hints code bdi {
  white-space: pre;
}
.live-hints code bdi + bdi {
  flex-shrink: 0;
  max-width: 85%;
}
.live-hints span {
  flex: 1;
}
.live-hints small,
.live-hints div {
  color: light-dark(#33485d, #a2b3c9);
}
.live-hints div {
  border-top: 1px solid light-dark(#c7d4e1, #26354a);
  padding: 6px 8px 2px;
}
.parameter-help {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 5px 10px;
  font-size: 12px;
}
.parameter-help strong {
  color: var(--mint);
  font-family: Consolas, monospace;
}
.parameter-only {
  position: absolute;
  z-index: 6;
  box-sizing: border-box;
  overflow-y: auto;
  padding: 8px 10px;
  border: 1px solid light-dark(#c7d4e1, #34455d);
  border-radius: 6px;
  background: light-dark(#f4f7fa, #111b28);
  color: light-dark(#33485d, #b3c4d8);
  pointer-events: none;
}
.integrate {
  width: min(650px, 92vw);
  margin: auto;
  color: light-dark(#225b83, #dbe4f2);
}
.integrate::backdrop {
  background: #050913bd;
}
.integrate pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  font-size: 12px;
}
</style>
