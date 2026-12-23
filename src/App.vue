<script setup lang="ts">
import { uiText, uiMessage } from './i18n'
import { version as appVersion } from '../package.json'
import { displayTabName } from './sessions/navigation'
import {
  defineAsyncComponent,
  provide,
  computed,
  nextTick,
  ref,
  shallowRef,
  watch,
  onMounted,
  onUnmounted,
} from 'vue'
import {
  Plus,
  Ellipsis,
  ArrowLeftRight,
  Undo2,
  Settings2,
  History,
  ListTree,
  X,
  ListFilter,
  LocateFixed,
  LockKeyhole,
  LockKeyholeOpen,
  PanelLeft,
  ArrowRightLeft,
  PanelsTopLeft,
  Search,
  Eraser,
  Minus,
  Monitor,
  ChevronUp,
  ChevronDown,
  SquareTerminal,
  Cable,
  Activity,
  Gauge,
  Highlighter,
  Braces,
  Columns2,
  LayoutGrid,
  Link2,
  PanelsLeftBottom,
  Rows2,
  Maximize2,
  Minimize2,
  ArrowUpCircle,
  Fullscreen,
  Shrink,
  Expand,
  Keyboard,
  RotateCcw,
  Star,
  Pencil,
  Trash2,
  Pin,
  Server,
  FolderOpen,
  Clock3,
  Bookmark,
  Pause,
  Play,
  EyeOff,
  Eye,
  Sparkles,
} from 'lucide-vue-next'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { NButton } from 'naive-ui/es/button'
import type { Profile } from './ipc'
import { isReadOnly, profileBlocked, proxyName } from './ipc'
import { resolveHops } from './sessions/route'
import { mergeRestores, type TunnelInfo } from './terminal/tunnelModel'
import { riskyCommand } from './terminal/risk'
import { isLocked, securityStatus, lockApplication } from './stability/security'
import { copyText, setClipboardExpiry } from './stability/clipboard'
import { useUiTheme } from './stability/theme'
import { setLanguage } from './i18n'
import { refreshTerminalViewport } from './stability/terminalViewport'
import { ReleaseNotice } from './stability/releaseNotice'
const RemoteEditor = defineAsyncComponent(() => import('./files/RemoteEditor.vue'))
import type { Id, LocalShell } from './ipc'
import Files from './files/Files.vue'
const TransferCenter = defineAsyncComponent(() => import('./files/TransferCenter.vue'))
const ExternalEditCenter = defineAsyncComponent(() => import('./files/ExternalEditCenter.vue'))
import {
  useExternalEdits,
  editError,
  type EditDocument,
  type ExternalEdit,
} from './files/externalEdits'
import { layouts } from './ops/layout'
import { captureKey } from './ops/analysis'
import { useOps } from './ops/store'
import Center from './ops/Center.vue'
import Assistant from './ops/Assistant.vue'
import { useMonitor } from './monitor/store'
import type { MonitorSettings } from './monitor/model'
import type { ProfileBatchKind, ProfileBatchStart } from './ops/profileBatch'
import { maintenanceError, type MaintenanceRequest } from './ops/versionManagement'
import Library from './sessions/Library.vue'
import {
  accounts,
  tree,
  findProfile,
  expired,
  dropped,
  quickProfiles,
  changed,
  copyProfile,
  identity,
  visibleTreeOrder,
} from './sessions/catalog'
import { useProfileSelection } from './sessions/selection'
import ContextMenu, { type MenuEntry } from './workspace/ContextMenu.vue'
import { useWorkspace } from './workspace/useWorkspace'
import DockFrame from './workspace/DockFrame.vue'
import ResizeHandle from './workspace/ResizeHandle.vue'
import { dockLayout, clamp } from './workspace/layout'
import type { PanelName, DockSide } from './workspace/model'
import GroupBranch from './sessions/GroupBranch.vue'
import Environment from './sessions/Environment.vue'
import Editor from './sessions/Editor.vue'
import { useSessions, uid, type Tab } from './sessions/store'
import { tabAddress, tabStatus, useTabNavigation, visibleOverlay } from './sessions/navigation'
import { useTabDrag } from './sessions/tabDrag'
import TabPicker from './sessions/TabPicker.vue'
import CloseGuard from './sessions/CloseGuard.vue'
import Tunnel from './terminal/Tunnel.vue'
import Metrics from './terminal/Metrics.vue'
import type { TargetLink } from './terminal/links'
import HistoryCenter from './terminal/HistoryCenter.vue'
import { historyPolicies, journals, keyFor, syncHints } from './terminal/journal'
import Composer from './terminal/Composer.vue'
import Snippets, { type Snippet } from './terminal/Snippets.vue'
import { actionFor, label as keyLabel, type Action } from './terminal/shortcuts'
import type { FindOptions } from './terminal/finder'
import type { ExternalEditor } from './files/external-editor'
import PreferencesDialog from './terminal/PreferencesDialog.vue'
import {
  defaults,
  parsePreferences,
  type DesktopStatus,
  type Preferences,
  type ToolbarItem,
  type StatusItem,
} from './terminal/preferences'
import Pane from './terminal/Pane.vue'
import SplitDialog from './terminal/SplitDialog.vue'
import { useSplit } from './terminal/split'
import './workspace.css'
import TabActions from './sessions/TabActions.vue'
import {
  tabTitle,
  tabLatency,
  requiresCloseGuard,
  hasCloseRisk,
  retained,
  candidates,
  bulkCloseLabels,
  type CloseScope,
  adjacentTab,
  orderTab,
} from './sessions/tabs'
import TabPreview from './sessions/TabPreview.vue'
const historyOpen = ref(false),
  snippetsDialog = ref(false),
  composer = ref<InstanceType<typeof Composer>>()
const snippetItems = ref<Snippet[]>([])
async function refreshSnippets() {
  try {
    snippetItems.value = (await invoke<Snippet[]>('snippets')) ?? []
    syncHints(snippetItems.value)
  } catch {
    toast('无法读取快捷命令')
    throw Error('snippets')
  }
}
void refreshSnippets().catch(() => {})
function fillCommand(text: string) {
  const connection = sessions.active?.connectionId
  if (!connection) {
    toast('请先打开终端标签')
    return
  }
  historyOpen.value = false
  snippetsDialog.value = false
  composing.value = true
  void nextTick(() => {
    if (sessions.active?.connectionId === connection) composer.value?.insert(text)
  })
}
function previewSnippet(text: string) {
  const connection = sessions.active?.connectionId
  if (!connection) {
    toast('请先打开终端标签')
    return
  }
  snippetsDialog.value = false
  composing.value = true
  void nextTick(() => {
    if (sessions.active?.connectionId === connection) composer.value?.previewSnippet(text)
  })
}
const composing = ref(false),
  monitorId = ref(''),
  tunnelId = ref('')
import { useNetwork } from './stability/network'
import { ReconnectQueue, recoveryLabel } from './stability/reconnect'
const { now, offline, probe, wakeRevision } = useNetwork()
const sessions = useSessions()
const monitor = useMonitor()
function tabForGeneration(id: Id) {
  return sessions.tabs.find((t) => t.tabId === id.tabId && t.connectionId === id.connectionId)
}
const reconnectQueue = new ReconnectQueue(
  (id, notice) => {
    const tab = tabForGeneration(id)
    if (tab) tab.recovery = notice
  },
  (id, attempt) => {
    const tab = tabForGeneration(id)
    if (!tab) return
    if (tab.phase !== 'offline' || tab.dormant || tab.target.type !== 'ssh') {
      tab.recovery = undefined
      return
    }
    tab.retries = attempt
    void reconnect(tab, true)
  },
)
watch(offline, (down) => reconnectQueue.setOffline(down), { immediate: true })
watch(wakeRevision, () => reconnectQueue.wake())
watch(
  () => sessions.tabs.map((t) => [t.tabId, t.connectionId] as const),
  (rows) => reconnectQueue.retain(new Map(rows)),
)
onUnmounted(() => reconnectQueue.dispose())
const workspace = useWorkspace(toast)
const workspaceState = workspace.state
watch(
  () => sessions.active?.connectionId,
  () => {
    snippetsDialog.value = false
  },
)
import { useLag } from './stability/lag'
const isolated = ref(false)
if (isTauri())
  void invoke<boolean>('isolated_storage')
    .then((v) => (isolated.value = v))
    .catch(() => toast('无法检查数据库状态'))
const healthOpen = ref(false),
  delays = useLag(() => sessions.tabs.length)
function togglePrediction(id: string) {
  const t = sessions.active
  if (t && t.connectionId === id && t.phase === 'online' && t.target.type === 'ssh') {
    t.predictInput = !t.predictInput
    if (!t.predictInput) t.predictAuto = false
  }
}
function toggleAutoPrediction(id: string) {
  const t = sessions.active
  if (
    t &&
    t.connectionId === id &&
    t.phase === 'online' &&
    t.target.type === 'ssh' &&
    t.predictInput
  )
    t.predictAuto = !t.predictAuto
}
const Health = defineAsyncComponent(() => import('./stability/Health.vue'))
function loadMetrics(id: string) {
  return paneForTab(id)?.metrics()
}
const center = ref(false),
  ops = useOps()
const centerBatch = ref<ProfileBatchStart>()
const centerReleaseVersion = ref<string>()
const centerMonitorStart = ref(false)
const centerAssistant = ref('')
const workspaceAssistantDraft = ref('')
const workspaceAssistantVersion = ref(0)
const workspaceAssistantTarget = ref<Id>()
const assistantOpen = computed(() => workspaceState.value.assistant.open && !isLocked.value)
const assistantFloating = computed(
  () => workspaceState.value.assistant.side === 'dialog' || !!sessions.active?.fileManager,
)
function openWorkspaceAssistant(text = '', target?: Id) {
  if (isLocked.value) return
  if (text.trim()) {
    workspaceAssistantDraft.value = text.slice(-65536)
    workspaceAssistantTarget.value = target
    workspaceAssistantVersion.value++
  }
  if (!workspaceState.value.assistant.open)
    workspace.change({ op: 'dock', panel: 'assistant', open: true })
  focusDock('assistant')
  void nextTick(() =>
    document
      .querySelector<HTMLElement>('[data-docked-panel="assistant"] [data-ai-question]')
      ?.focus(),
  )
}
function closeWorkspaceAssistant() {
  workspaceAssistantDraft.value = ''
  workspaceAssistantTarget.value = undefined
  workspace.change({ op: 'dock', panel: 'assistant', open: false })
}
function toggleWorkspaceAssistant() {
  if (assistantOpen.value && (assistantFloating.value || dockProperties('assistant').visible))
    closeWorkspaceAssistant()
  else openWorkspaceAssistant()
}
function dockAssistant(text: string) {
  closeCenter()
  openWorkspaceAssistant(text)
}
function openAssistant(text: string) {
  if (!text.trim() || isLocked.value) return
  centerBatch.value = undefined
  centerReleaseVersion.value = undefined
  centerMonitorStart.value = false
  centerAssistant.value = text
  center.value = true
}
function closeCenter() {
  center.value = false
  centerBatch.value = undefined
  centerReleaseVersion.value = undefined
  centerMonitorStart.value = false
  centerAssistant.value = ''
}
function attachMultiplexer(connection: string, command: string) {
  const tab = sessions.active
  if (
    !tab ||
    tab.connectionId !== connection ||
    tab.phase !== 'online' ||
    tab.target.type !== 'ssh' ||
    isReadOnly(tab.target) ||
    tab.masked ||
    isLocked.value
  ) {
    toast('连接已变化，请重新检测复用会话。')
    return
  }
  closeCenter()
  fillCommand(command)
}
function attachAssistant(connection: string, command: string) {
  const tab = sessions.active
  if (
    !tab ||
    tab.connectionId !== connection ||
    tab.phase !== 'online' ||
    tab.target.type !== 'ssh' ||
    isReadOnly(tab.target) ||
    tab.masked ||
    isLocked.value
  ) {
    toast('连接已变化，请重新关联终端')
    return
  }
  fillCommand(command)
}
function openMonitoring() {
  if (isLocked.value) return
  centerBatch.value = undefined
  centerReleaseVersion.value = undefined
  centerMonitorStart.value = true
  monitor.markRead()
  center.value = true
}
function startBatch(profiles: readonly Profile[], kind: ProfileBatchKind) {
  if (!profiles.length || isLocked.value) return
  library.value = false
  centerReleaseVersion.value = undefined
  centerMonitorStart.value = false
  centerBatch.value = { ids: profiles.map((p) => p.id), kind }
  center.value = true
}

const shells: Record<LocalShell, string> = { powershell: 'PowerShell', cmd: 'CMD', wsl: 'WSL' }
function openLocal(event: Event) {
  const select = event.target as HTMLSelectElement
  const shell = select.value as LocalShell
  select.value = ''
  if (shell) sessions.open({ type: 'local', shell }, shells[shell])
}
function dispatch(ids: string[], text: string, run: boolean) {
  const chosen = ids.map((id) =>
    sessions.tabs.find((t) => t.connectionId === id && t.phase === 'online'),
  )
  if (
    isLocked.value ||
    !ids.length ||
    chosen.some((t) => !t || t.masked || isReadOnly(t.target) || !panes.has(t.connectionId))
  )
    return false
  for (const t of chosen) {
    if (
      t!.target.type === 'ssh' &&
      t!.target.profile.meta?.env === '生产' &&
      riskyCommand(text) &&
      (run || /[\r\n]/.test(text))
    ) {
      void invoke('audit_risk', {
        id: { tabId: t!.tabId, connectionId: t!.connectionId },
        approved: true,
      }).catch(() => {})
    }
    panes.get(t!.connectionId)!.command(text, run)
  }
  return true
}
const view = useSplit()
const customSplit = ref(false)
const { linked, secondary } = view
function chooseSplit(ids: string[]) {
  customSplit.value = false
  zoomed.value = false
  view.choose(ids)
  void nextTick(() => current()?.focus())
}
function syncScroll(position: number) {
  if (!linked.value || !divided.value) return
  for (const key of slots.value)
    if (key !== sessions.activeId) paneForTab(key)?.syncScroll(position)
}
const { axis, slots, split, ratio, visible, arrange, close, exit, drag } = view
const zoomed = ref(false),
  fullscreen = ref(false)
const divided = computed(() => split.value && !zoomed.value)
const displayed = (t: Tab) => (zoomed.value ? t.tabId === sessions.activeId : visible(t))
watch([axis, split], () => (zoomed.value = false))
function zoomPane() {
  zoomed.value = !zoomed.value
  void nextTick(() => current()?.focus())
}
let changingWindow = false
async function toggleFullscreen() {
  if (changingWindow) return
  changingWindow = true
  try {
    const next = !fullscreen.value
    if (isTauri()) await getCurrentWindow().setFullscreen(next)
    fullscreen.value = next
    await nextTick()
    current()?.focus()
  } catch {
    toast('未能切换全屏模式')
  } finally {
    changingWindow = false
  }
}
import { useRecovery } from './stability/recovery'
const restoreLayout = layouts(view)
const recovery = useRecovery(restoreLayout, toast)
const editing = ref(false)
const initial = ref<Profile>()
const filter = ref(''),
  exactHost = ref('')
watch(
  filter,
  (q) => {
    if (exactHost.value !== q) exactHost.value = ''
  },
  { flush: 'sync' },
)
const library = ref(false)
const moving = ref('')
const dropTarget = ref<HTMLElement>()
function clearDrop() {
  dropTarget.value?.classList.remove('drop-before', 'drop-after')
  dropTarget.value = undefined
}
function endMove() {
  moving.value = ''
  clearDrop()
}
function dragProfile(e: DragEvent, p: Profile) {
  profileSelection.set([p.id])
  moving.value = p.id
  e.dataTransfer?.setData('application/x-tideterm-session', p.id)
}
function dragOver(e: DragEvent) {
  if (!moving.value) return
  const el = (e.target as HTMLElement).closest<HTMLElement>('.profile,summary')
  clearDrop()
  if (!el) return
  e.preventDefault()
  const box = el.getBoundingClientRect()
  el.classList.add(e.clientY > box.top + box.height / 2 ? 'drop-after' : 'drop-before')
  dropTarget.value = el
}
async function dropProfile(e: DragEvent) {
  const id = moving.value
  const el = dropTarget.value
  const after = el?.classList.contains('drop-after')
  moving.value = ''
  clearDrop()
  if (!id || !el || e.dataTransfer?.getData('application/x-tideterm-session') !== id) return
  const group = el.closest('details')?.dataset.group
  if (group === undefined) return
  try {
    const changes = dropped(sessions.profiles, id, group, el.dataset.profile, after)
    if (!changes.length) return
    await sessions.arrange(changes)
    toast('会话位置已保存')
  } catch (err) {
    toast(err instanceof Error ? err.message : '会话已变化，请重试')
    await sessions.refresh()
  }
}
function editFromManager(p: Profile) {
  library.value = false
  edit(p)
}
function connectFromManager(p: Profile) {
  library.value = false
  void connect(p)
}
const removing = ref<Profile>()
const paste = ref<{ text: string; name: string; id: string }>()
function matchesFilter(p: Profile) {
  if (exactHost.value) return p.host === exactHost.value
  return findProfile(p, filter.value)
}
const alternatives = computed(() =>
  sessions.active?.target.type === 'ssh'
    ? accounts(sessions.active.target.profile, sessions.profiles)
    : [],
)
function openIdentity(e: Event) {
  const select = e.target as HTMLSelectElement
  const profile = alternatives.value.find((t) => t.id === select.value)
  select.value = ''
  if (profile) void connect(profile)
}
const sourceId = computed(() =>
  sessions.active?.target.type === 'ssh' ? sessions.active.target.profile.id : '',
)
async function locateSource() {
  const profile = sessions.profiles.find((p) => p.id === sourceId.value)
  if (!profile) {
    toast('当前标签没有对应的已保存会话')
    return
  }
  await locateProfile(profile, true)
}
async function locateProfile(profile: Profile, focusTerminal = false) {
  const cleared: string[] = []
  if (!matchesFilter(profile)) {
    filter.value = ''
    cleared.push('搜索')
  }
  if (ops.project && !ops.project.detail.members.includes(profile.id)) {
    ops.projectId = ''
    cleared.push('项目')
  }
  side.value = true
  await nextTick()
  const row = document.getElementById('profile-' + profile.id)
  for (
    let folder = row?.closest('details');
    folder;
    folder = folder.parentElement?.closest('details')
  )
    if (workspaceState.value.closedGroups.includes(folder.dataset.group ?? ''))
      workspace.change({ op: 'group', path: folder.dataset.group ?? '', collapsed: false })
  await nextTick()
  row?.scrollIntoView({ block: 'center', inline: 'nearest' })
  profileSelection.set([profile.id])
  if (cleared.length) toast('已定位会话，已清除' + cleared.join('和') + '筛选')
  if (focusTerminal) current()?.focus()
  else row?.querySelector<HTMLButtonElement>('button')?.focus()
}
const filteredProfiles = computed(() =>
  sessions.profiles.filter(
    (p) => matchesFilter(p) && (!ops.project || ops.project.detail.members.includes(p.id)),
  ),
)
const groups = computed(() => tree(filteredProfiles.value))
const quick = computed(() => quickProfiles(filteredProfiles.value, sessions.stats))
const quickSections = [
  { key: 'pinned', label: '置顶会话', icon: Pin },
  { key: 'recent', label: '最近使用', icon: Clock3 },
] as const
type QuickSection = (typeof quickSections)[number]['key']
const profileSelection = useProfileSelection()
const selectedProfileIds = computed(() => new Set(profileSelection.ids.value))
const selectedProfiles = computed(() => {
  const byId = new Map(filteredProfiles.value.map((p) => [p.id, p]))
  return profileSelection.ids.value.flatMap((id) => byId.get(id) ?? [])
})
const savedOrder = computed(() =>
  visibleTreeOrder(
    groups.value,
    workspaceState.value.closedGroups,
    !!(filter.value.trim() || ops.project),
  ),
)
function profileOrder(section?: QuickSection) {
  return section ? quick.value[section].map((p) => p.id) : savedOrder.value
}
watch(
  () =>
    new Set([
      ...savedOrder.value,
      ...quickSections.flatMap(({ key }) =>
        workspaceState.value.closedQuick.includes(key) ? [] : profileOrder(key),
      ),
    ]),
  (visible) => profileSelection.prune(visible),
)
function selectProfile(p: Profile, e: MouseEvent, section?: QuickSection) {
  profileSelection.select(p.id, profileOrder(section), e)
}
function openProfile(p: Profile, e?: MouseEvent) {
  if (e && (e.ctrlKey || e.shiftKey || e.metaKey || e.altKey)) return
  profileSelection.set([p.id])
  void connect(p)
}
function openProfileSelection(p: Profile) {
  profileSelection.context(p.id)
  const selected = selectedProfiles.value
  if (selected.length > 1) startBatch(selected, 'connect')
  else void connect(selected[0] ?? p)
}
const sessionMenu = ref<{
  profile: Profile
  selection: Profile[]
  x: number
  y: number
  library?: boolean
}>()
const menuEntries = computed<MenuEntry[]>(() => {
  const menu = sessionMenu.value
  if (!menu) return []
  if (menu.selection.length > 1)
    return [
      { id: 'connect', label: '批量打开连接' },
      { id: 'readOnly', label: '批量打开只读连接' },
      { id: 'group', label: '批量移动分组' },
      { id: 'star', label: '批量收藏' },
      { id: 'unstar', label: '批量取消收藏' },
      { id: 'pin', label: '批量置顶' },
      { id: 'unpin', label: '批量取消置顶' },
      { id: 'address', label: '批量复制主机地址' },
      { id: 'remove', label: '批量删除会话', danger: true },
    ]
  const p = menu.profile
  return [
    { id: 'connect', label: '新建连接' },
    { id: 'readOnly', label: '打开只读连接' },
    { id: 'switch', label: '切换到已打开标签', disabled: !openTabs.value.has(p.id) },
    { id: 'window', label: '在独立窗口打开离线副本' },
    { id: 'locate', label: '在会话树中定位' },
    { id: 'pin', label: p.meta?.pin ? '取消置顶' : '置顶会话' },
    { id: 'star', label: p.favorite ? '取消收藏' : '收藏会话' },
    { id: 'edit', label: '编辑会话' },
    { id: 'duplicate', label: '复制为新会话' },
    { id: 'address', label: '复制主机地址' },
    { id: 'remove', label: '删除会话', danger: true },
  ]
})
function openProfileMenu(p: Profile, x: number, y: number, fromLibrary?: Profile[]) {
  if (!fromLibrary) profileSelection.context(p.id)
  const selection = fromLibrary ?? selectedProfiles.value
  sessionMenu.value = {
    profile: JSON.parse(JSON.stringify(p)) as Profile,
    selection: JSON.parse(JSON.stringify(selection.length ? selection : [p])) as Profile[],
    x,
    y,
    library: !!fromLibrary,
  }
}
function profileKey(e: KeyboardEvent, p: Profile, section?: QuickSection) {
  if (e.isComposing || e.altKey) return
  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
    e.preventDefault()
    e.stopPropagation()
    const bounds = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openProfileMenu(p, bounds.left, bounds.bottom)
    return
  }
  const order = profileOrder(section)
  if (e.key === 'Enter' && !e.ctrlKey && !e.shiftKey && !e.metaKey) {
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat) openProfileSelection(p)
    return
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
    e.preventDefault()
    e.stopPropagation()
    profileSelection.set(order)
    return
  }
  if (e.key === ' ' || e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') profileSelection.set([])
    else profileSelection.select(p.id, order, { ctrlKey: true })
    return
  }
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
  e.preventDefault()
  e.stopPropagation()
  const index = order.indexOf(p.id)
  const next =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? order.length - 1
        : Math.max(0, Math.min(order.length - 1, index + (e.key === 'ArrowUp' ? -1 : 1)))
  const id = order[next]
  if (!id) return
  if (e.shiftKey || !(e.ctrlKey || e.metaKey)) profileSelection.select(id, order, e)
  const target = section
    ? Array.from(
        (e.currentTarget as HTMLElement)
          .closest('.quick-list')
          ?.querySelectorAll<HTMLButtonElement>('[data-quick-profile]') ?? [],
      ).find((el) => el.dataset.quickProfile === id)
    : document.getElementById('profile-' + id)?.querySelector<HTMLButtonElement>('button')
  target?.focus()
}
const profileAddress = (p: Profile) =>
  (p.host.includes(':') ? '[' + p.host + ']' : p.host) + ':' + p.port
async function profileAction(id: string) {
  const requested = sessionMenu.value
  sessionMenu.value = undefined
  if (!requested) return
  const p = sessions.profiles.find((row) => row.id === requested.profile.id)
  const selected = requested.selection.flatMap((spec) => {
    const match = sessions.profiles.find((row) => row.id === spec.id)
    return match && JSON.stringify(match) === JSON.stringify(spec) ? [match] : []
  })
  if (
    !p ||
    selected.length !== requested.selection.length ||
    JSON.stringify(p) !== JSON.stringify(requested.profile)
  ) {
    toast('会话已变化，请重新打开菜单')
    return
  }
  try {
    if (selected.length > 1) {
      const batchActions: ProfileBatchKind[] = [
        'connect',
        'readOnly',
        'group',
        'star',
        'unstar',
        'pin',
        'unpin',
        'remove',
      ]
      if (batchActions.includes(id as ProfileBatchKind))
        startBatch(selected, id as ProfileBatchKind)
      else if (id === 'address') {
        await copyText(selected.map(profileAddress).join('\n'))
        toast('已复制 ' + selected.length + ' 个主机地址')
      }
      return
    }
    if (
      requested.library &&
      ['connect', 'readOnly', 'switch', 'locate', 'edit', 'duplicate', 'remove'].includes(id)
    )
      library.value = false
    if (id === 'connect') await connect(p)
    else if (id === 'readOnly') await connect(p, false, true, true)
    else if (id === 'switch') nav.cycle(openTabs.value.get(p.id) ?? [], 1)
    else if (id === 'window') await invoke('open_window', { id: p.id })
    else if (id === 'locate') await locateProfile(p)
    else if (id === 'pin') await sessions.arrange([changed(p, p.group, { pin: !p.meta?.pin })])
    else if (id === 'star') await sessions.save({ ...p, favorite: !p.favorite }, p)
    else if (id === 'edit') edit(p)
    else if (id === 'duplicate') edit(copyProfile(p, uid()))
    else if (id === 'remove') removing.value = p
    else if (id === 'address') {
      await copyText(profileAddress(p))
      toast('已复制主机地址')
    }
  } catch {
    toast('会话操作失败，请重新核对会话')
    void sessions.refresh().catch(() => {})
  }
}
watch([filter, () => ops.projectId], () => {
  sessionMenu.value = undefined
})
watch(library, (open) => {
  if (!open && sessionMenu.value?.library) sessionMenu.value = undefined
})
async function connect(p: Profile, save = false, open = true, readOnly = false) {
  try {
    if (save) await sessions.save(p, editingSource)
    editing.value = false
    if (open) {
      if (profileBlocked(p) || !p.user || (p.auth === 'key' && !p.keyPath)) {
        edit(p)
        toast('请先核对登录或代理设置')
        return
      }
      sessions.open(
        { type: 'ssh', profile: p, readOnly },
        (p.name || p.host) + (readOnly ? ' · 只读' : ''),
      )
    }
  } catch (error) {
    if (error === 'stale') {
      await sessions.refresh().catch(() => {})
      toast('其他窗口已修改会话，请取消并重新打开编辑')
      return
    }
    toast('无法保存会话，请检查凭据库和本地存储')
  }
}
let editingSource: Profile | undefined
function edit(p?: Profile) {
  editingSource = p && sessions.profiles.some((row) => row.id === p.id) ? p : undefined
  initial.value = p
  editing.value = true
}
async function remove() {
  if (!removing.value) return
  try {
    await sessions.remove(removing.value)
    removing.value = undefined
  } catch {
    toast('删除失败，请刷新会话或检查凭据库')
  }
}
function recoveryRequest(t: Tab) {
  return {
    tabId: t.tabId,
    connectionId: t.connectionId,
    attempts: t.retries,
    established: !!t.everOnline,
  }
}
function loginIdentity(p: Profile) {
  return JSON.stringify([identity(p), p.auth, p.keyPath, profileBlocked(p), p.meta?.env || ''])
}
function sameJump(t: Tab, p: Profile) {
  const route = resolveHops(p, sessions.profiles)
  const before = t.routeHops ?? (t.jumpProfile ? [t.jumpProfile] : [])
  return (
    !!route &&
    route.length === before.length &&
    route.every((hop, index) => loginIdentity(hop) === loginIdentity(before[index]!))
  )
}
function routeLabel(t: Tab) {
  if (t.target.type !== 'ssh') return ''
  const hops = t.routeHops ?? resolveHops(t.target.profile, sessions.profiles)
  const proxies = [...(hops ?? []), t.target.profile].filter((p) => p.proxy).length
  const proxy = proxies ? ' · ' + uiText('代理') + ' × ' + proxies : ''
  if (!hops?.length) return (t.target.profile.jumpId ? uiText(' · 经跳板机') : '') + proxy
  const position =
    t.phase !== 'online' && t.phase !== 'offline' && t.routeIndex !== undefined
      ? ' ' + Math.min(t.routeIndex + 1, hops.length + 1) + '/' + (hops.length + 1)
      : ''
  return ' · ' + uiText('跳板机') + ' × ' + hops.length + position + proxy
}
function routeTitle(t: Tab) {
  const address = (p: Profile) =>
    (p.proxy ? proxyName(p) + ' → ' : '') + p.user + '@' + p.host + ':' + p.port
  return t.target.type === 'ssh'
    ? [...(t.routeHops ?? []), t.target.profile].map(address).join(' → ')
    : uiMessage(tabAddress(t))
}
async function restoreTunnels(t: Tab, generation: string) {
  const current = () =>
    sessions.tabs.includes(t) && t.connectionId === generation && t.phase === 'online'
  if (!current() || isLocked.value || !t.pendingTunnels?.length || t.tunnelRecovery?.running) return
  t.tunnelRecovery = { running: true, restored: 0, failures: [] }
  const status = t.tunnelRecovery
  const restoring = () => current() && t.tunnelRecovery === status && status.running
  const id = { tabId: t.tabId, connectionId: generation }
  try {
    for (const restore of [...t.pendingTunnels]) {
      if (!restoring() || isLocked.value) return
      try {
        const row = await invoke<TunnelInfo>('tunnel_restore', { id, restore })
        if (!restoring()) return
        t.tunnels = [...(t.tunnels ?? []).filter((r) => r.id !== row.id), row]
        status.restored++
      } catch (e) {
        if (!restoring() || isLocked.value) return
        status.failures.push({ port: restore.port, code: String(e) })
        // An ambiguous remote listener closes this generation. Wait for the
        // native disconnect event before deciding whether anything can recover.
        if (e === 'closed' || e === 'tunnelUnknown') return
      }
      t.pendingTunnels = (t.pendingTunnels ?? []).filter(
        (r) => r.template.id !== restore.template.id,
      )
    }
    if (status.failures.length) toast('部分隧道恢复失败，请打开 SSH 隧道查看')
  } finally {
    if (t.tunnelRecovery === status) status.running = false
  }
}
function connectionState(t: Tab, generation: string, phase: string, retry: boolean) {
  if (t.connectionId !== generation || !sessions.tabs.includes(t) || t.target.type !== 'ssh') return
  if (phase === 'online') {
    reconnectQueue.cancel(t.tabId)
    t.recovery = undefined
    t.everOnline = true
    t.onlineSince = Date.now()
    t.autoRecovering = false
    void restoreTunnels(t, generation)
  } else if (phase === 'offline') {
    if (t.onlineSince != null && Date.now() - t.onlineSince >= 30000) t.retries = 0
    t.onlineSince = undefined
    if (retry) reconnectQueue.schedule(recoveryRequest(t))
    else {
      reconnectQueue.cancel(t.tabId)
      t.recovery = undefined
    }
  }
}
let refreshingForRecovery: Promise<void> | undefined
function refreshRecoveryProfiles() {
  if (!refreshingForRecovery)
    refreshingForRecovery = sessions.refresh().finally(() => {
      refreshingForRecovery = undefined
    })
  return refreshingForRecovery
}
async function reconnect(t: Tab, automatic = false) {
  if (t.phase === 'closing' || isLocked.value) return
  const wasOnline = t.phase === 'online'
  if (!automatic) {
    if (t.phase === 'online') monitor.intentionalClose(t)
    reconnectQueue.cancel(t.tabId)
    t.recovery = undefined
    t.retries = 0
  } else if (t.phase !== 'offline' || t.dormant) return
  if (t.dormant) {
    if (t.target.type === 'ssh') {
      const target = t.target
      const profile = t.temporary
        ? target.profile
        : sessions.profiles.find((p) => p.id === target.profile.id)
      if (!profile) {
        toast('会话已删除，请重新选择')
        return
      }
      if (
        profileBlocked(profile) ||
        !profile.user ||
        (profile.auth === 'key' && !profile.keyPath)
      ) {
        edit(profile)
        return
      }
      const old = target.profile
      t.target = { ...t.target, profile }
      if (t.name === old.name) t.name = profile.name
      if (loginIdentity(old) !== loginIdentity(profile)) {
        toast('登录目标已更新，请重新核对后连接')
        return
      }
    }
    t.dormant = false
    t.autoRecovering = false
    t.phase = 'connecting'
    t.connectionId = uid()
    return
  }
  const generation = t.connectionId
  const same = () => sessions.tabs.includes(t) && t.connectionId === generation
  const defer = () => {
    t.phase = 'offline'
    t.retries = Math.max(0, t.retries - 1)
    reconnectQueue.schedule(recoveryRequest(t))
  }
  if (automatic && (offline.value || !preferences.value.autoReconnect || isLocked.value)) {
    defer()
    return
  }
  t.phase = 'closing'
  if (paste.value?.id === generation) paste.value = undefined
  try {
    if (automatic && t.target.type === 'ssh' && !t.temporary) {
      const before = t.target.profile
      const expected = loginIdentity(before)
      await refreshRecoveryProfiles()
      if (!same()) return
      const latest = sessions.profiles.find((p) => p.id === before.id)
      if (
        !latest ||
        profileBlocked(latest) ||
        loginIdentity(latest) !== expected ||
        !sameJump(t, latest)
      ) {
        t.phase = 'offline'
        t.recovery = undefined
        t.reason = '已保存的登录目标或身份配置发生变化，请核对后手动连接'
        return
      }
      t.target = { ...t.target, profile: latest }
    }
    if (!automatic && wasOnline && t.target.type === 'ssh') {
      try {
        const rows = await invoke<TunnelInfo[]>('tunnel_list', {
          id: { tabId: t.tabId, connectionId: generation },
        })
        if (same())
          t.pendingTunnels = mergeRestores(
            t.pendingTunnels ?? [],
            rows.filter((r) => r.status === 'listening' && r.restore).map((r) => r.restore!),
          )
      } catch {
        // A transport that has just failed publishes its own recovery snapshot.
      }
    }
    const pane = panes.get(generation)
    if (pane) await pane.disconnect()
    else await invoke('close_session', { id: { tabId: t.tabId, connectionId: generation } })
  } catch {
    if (same()) {
      t.phase = 'offline'
      t.recovery = undefined
      t.reason = '无法核对会话或清理旧连接，请重试'
      toast(t.reason)
    }
    return
  }
  if (!same()) return
  if (automatic && (offline.value || !preferences.value.autoReconnect || isLocked.value)) {
    defer()
    return
  }
  t.onlineSince = undefined
  t.forward = undefined
  t.tunnels = undefined
  t.tunnelRecovery = undefined
  t.transfer = undefined
  t.ping = undefined
  t.missed = 0
  t.autoRecovering = automatic
  t.connectionId = uid()
  t.phase = 'connecting'
  t.reason = ''
}
function preview(t: Tab, text: string) {
  if (t.tabId !== sessions.activeId || isLocked.value) return
  paste.value = { text, name: t.name, id: t.connectionId }
  void nextTick(() => {
    if (paste.value?.id === t.connectionId && paste.value.text === text)
      (/\r|\n/.test(text) ? confirmPaste.value : cancelPaste.value)?.focus()
  })
}
function approve(yes: boolean) {
  const p = paste.value
  paste.value = undefined
  if (p && sessions.active?.connectionId === p.id) {
    const tab = sessions.active
    if (
      tab.target.type === 'ssh' &&
      tab.target.profile.meta?.env === '生产' &&
      riskyCommand(p.text)
    )
      void invoke('audit_risk', {
        id: { tabId: tab.tabId, connectionId: tab.connectionId },
        approved: yes,
      }).catch(() => {})
    if (yes && !isLocked.value) current()?.paste(p.text)
  }
  void nextTick(() => current()?.focus())
}

const documentOpen = ref<EditDocument>()
const savedFile = ref('')
const filesByConnection = new Map<string, InstanceType<typeof Files>>()
const externalEdits = useExternalEdits((row) => {
  void filesByConnection.get(row.target.connectionId)?.refreshEditedFile(row.path)
})
const externalRows = externalEdits.rows
const showExternalEdits = ref(false)
function locateExternalEdit(row: ExternalEdit) {
  const tab = sessions.tabs.find((item) => item.tabId === row.target.tabId)
  if (!tab) {
    toast('原编辑标签已关闭')
    return
  }
  showExternalEdits.value = false
  nav.select(tab.tabId)
  if (tab.phase === 'online') {
    filePanels.value.add(tab.tabId)
    focusDock('files')
  }
}
const draftPrompt = ref<{ doc: EditDocument; editor: ExternalEditor }>()
const draftCancel = ref<HTMLButtonElement>()
const externalConnections = computed(() =>
  sessions.tabs.flatMap((t) => {
    if (t.phase !== 'online' || t.target.type !== 'ssh' || t.target.readOnly) return []
    const { host, user, port } = t.target.profile
    return [
      {
        id: { tabId: t.tabId, connectionId: t.connectionId },
        label: `${user}@${host}:${port}`,
        name: t.name,
      },
    ]
  }),
)
const editorConnections = computed(() => [
  ...(documentOpen.value ? [documentOpen.value.connectionId] : []),
  ...externalRows.value.map((row) => row.target.connectionId),
])
async function openAutomaticEdit(doc: EditDocument, editor: ExternalEditor, restore = false) {
  try {
    const row = await externalEdits.open(doc, editor, restore)
    if (row.status === 'conflict') showExternalEdits.value = true
  } catch (reason) {
    if (String(reason) === 'draftAvailable' && !restore) {
      draftPrompt.value = { doc, editor: { ...editor } }
      void nextTick(() => draftCancel.value?.focus())
      return
    }
    throw reason
  }
  toast('已在本地编辑器打开，保存后自动回传。')
  await rememberExternalEditor(editor).catch(() => toast('已打开本地副本，无法记住编辑器选择。'))
}
async function restoreExternalDraft() {
  const target = draftPrompt.value
  draftPrompt.value = undefined
  if (
    !target ||
    isLocked.value ||
    sessions.active?.connectionId !== target.doc.connectionId ||
    !tabForGeneration(target.doc)
  )
    return
  try {
    await openAutomaticEdit(target.doc, target.editor, true)
  } catch (reason) {
    toast(editError(reason))
  }
}
async function openDocument(doc: EditDocument) {
  const tab = tabForGeneration(doc)
  if (!tab || tab.phase !== 'online' || isLocked.value) return
  if (doc.external && preferences.value.autoUploadExternalEdits && !isReadOnly(tab.target)) {
    try {
      await openAutomaticEdit(doc, preferences.value.externalEditor)
    } catch (reason) {
      toast(editError(reason))
      if (reason === 'editOffline') showExternalEdits.value = true
      else if (
        ['busy', 'editorUnavailable', 'editorLaunch', 'large', 'binary'].includes(String(reason))
      )
        documentOpen.value = { ...doc, external: false }
    }
    return
  }
  documentOpen.value = { ...doc, external: doc.external && !isReadOnly(tab.target) }
}
async function locateLink(t: Tab, link: TargetLink) {
  if (t !== sessions.active) return
  if (link.kind === 'ip') {
    side.value = true
    ops.projectId = ''
    filter.value = exactHost.value = link.value
    await nextTick()
    toast('已按主机地址筛选，请自行选择会话和端口')
  } else if (link.kind === 'path') {
    if (t.target.type !== 'ssh' || t.phase !== 'online') {
      toast('连接已失效')
      return
    }
    const connection = t.connectionId
    filePanels.value.add(t.tabId)
    focusDock('files')
    await nextTick()
    if (t === sessions.active && connection === t.connectionId)
      void filesByConnection.get(connection)?.locate(link.value)
  }
}
const showTransfers = ref(false)
function locateTransfer(t: Tab) {
  showTransfers.value = false
  nav.select(t.tabId)
  if (t.phase === 'online') {
    filePanels.value.add(t.tabId)
    focusDock('files')
  }
}
function queueFor(t: Tab) {
  return filesByConnection.get(t.connectionId)?.q
}
const filePanels = ref(new Set<string>())
const dockPriority = ref<PanelName[]>(['assistant', 'history', 'snippets', 'files'])
const draftSizes = ref<Partial<Record<'sidebar' | PanelName, { width?: number; height?: number }>>>(
  {},
)
const workArea = ref<HTMLElement>()
const workExtent = ref({ width: 950, height: 600 })
const viewportWidth = ref(window.innerWidth)
let workObserver: ResizeObserver | undefined
let scaleFrame = 0
let scaleListener: Promise<(() => void) | undefined> | undefined
function measureWorkspace() {
  const area = workArea.value
  if (area?.clientWidth && area.clientHeight) {
    const { clientWidth: width, clientHeight: height } = area
    if (width !== workExtent.value.width || height !== workExtent.value.height)
      workExtent.value = { width, height }
  }
}
function measureViewport() {
  viewportWidth.value = window.innerWidth
  measureWorkspace()
}
onMounted(() => {
  measureViewport()
  if (workArea.value) {
    workObserver = new ResizeObserver(measureWorkspace)
    workObserver.observe(workArea.value)
  }
  window.addEventListener('resize', measureViewport)
  if (isTauri()) {
    scaleListener = getCurrentWindow()
      .onScaleChanged(() => {
        cancelAnimationFrame(scaleFrame)
        scaleFrame = requestAnimationFrame(() => {
          scaleFrame = 0
          measureViewport()
          refreshTerminalViewport()
        })
      })
      .catch(() => undefined)
  }
})
onUnmounted(() => {
  workObserver?.disconnect()
  window.removeEventListener('resize', measureViewport)
  cancelAnimationFrame(scaleFrame)
  void scaleListener?.then((unlisten) => unlisten?.())
})
const historyDocked = computed(
  () => workspaceState.value.history.side !== 'dialog' && workspaceState.value.history.open,
)
const snippetsDocked = computed(
  () => workspaceState.value.snippets.side !== 'dialog' && workspaceState.value.snippets.open,
)
const activeFile = computed(
  () =>
    !!sessions.active &&
    sessions.active.phase === 'online' &&
    filePanels.value.has(sessions.activeId),
)
const activeDocks = computed<PanelName[]>(() => {
  const names: PanelName[] = []
  if (historyDocked.value) names.push('history')
  if (snippetsDocked.value) names.push('snippets')
  if (activeFile.value && !sessions.active?.fileManager) names.push('files')
  if (assistantOpen.value && !assistantFloating.value) names.push('assistant')
  return names
})
const displayLayout = computed(() => {
  const configured = workspaceState.value
  const state = {
    ...configured,
    history: { ...configured.history, ...draftSizes.value.history },
    snippets: { ...configured.snippets, ...draftSizes.value.snippets },
    files: { ...configured.files, ...draftSizes.value.files },
    assistant: { ...configured.assistant, ...draftSizes.value.assistant },
  }
  return dockLayout(
    state,
    activeDocks.value,
    dockPriority.value,
    workExtent.value.width,
    workExtent.value.height,
    {
      columns: divided.value && (axis.value === 'vertical' || slots.value.length > 2) ? 2 : 1,
      rows: divided.value && (axis.value === 'horizontal' || slots.value.length > 2) ? 2 : 1,
    },
  )
})
const sidebarLimit = computed(() =>
  clamp(Math.floor(viewportWidth.value / (preferences.value.zoom / 100)) - 300, 180, 480),
)
const sidebarWidth = computed(() =>
  clamp(
    draftSizes.value.sidebar?.width ?? workspaceState.value.sidebarWidth,
    180,
    sidebarLimit.value,
  ),
)
function focusDock(panel: PanelName) {
  dockPriority.value = [panel, ...dockPriority.value.filter((name) => name !== panel)]
}
function previewSize(panel: 'sidebar' | PanelName, axis: 'width' | 'height', value: number) {
  draftSizes.value = { ...draftSizes.value, [panel]: { [axis]: value } }
}
function cancelSize(panel: 'sidebar' | PanelName) {
  const draft = { ...draftSizes.value }
  delete draft[panel]
  draftSizes.value = draft
}
function commitSize(panel: PanelName, axis: 'width' | 'height', value: number) {
  workspace.change({ op: 'dock', panel, [axis]: value })
  cancelSize(panel)
}
function commitSidebar(width: number) {
  workspace.change({ op: 'sidebar', width })
  cancelSize('sidebar')
}
function dockProperties(panel: PanelName) {
  const layout = displayLayout.value
  const zone = layout.zoneFor[panel]
  return {
    panel,
    side: workspaceState.value[panel].side,
    zone,
    members: zone ? layout.zones[zone] : [],
    visible: !!zone && layout.selected[zone] === panel,
    value: zone ? layout.sizes[zone] : 0,
    limit: zone ? layout.limits[zone] : 0,
    zoom: preferences.value.zoom / 100,
  }
}
function openHistory() {
  if (workspaceState.value.history.side === 'dialog') historyOpen.value = true
  else {
    workspace.change({ op: 'dock', panel: 'history', open: true })
    focusDock('history')
  }
}
function closeHistory() {
  historyOpen.value = false
  if (historyDocked.value) workspace.change({ op: 'dock', panel: 'history', open: false })
}
function openSnippets() {
  if (workspaceState.value.snippets.side === 'dialog') snippetsDialog.value = true
  else {
    workspace.change({ op: 'dock', panel: 'snippets', open: true })
    focusDock('snippets')
  }
  void refreshSnippets().catch(() => {})
}
function closeSnippets() {
  snippetsDialog.value = false
  if (snippetsDocked.value) workspace.change({ op: 'dock', panel: 'snippets', open: false })
}
function changeDockSide(panel: PanelName, side: DockSide) {
  if (panel === 'assistant') {
    workspace.change({ op: 'dock', panel, side })
  } else if (panel === 'files') {
    if (side !== 'dialog') workspace.change({ op: 'dock', panel, side })
  } else {
    const modal = panel === 'history' ? historyOpen : snippetsDialog
    const wasOpen = modal.value || workspaceState.value[panel].open
    modal.value = wasOpen && side === 'dialog'
    workspace.change({ op: 'dock', panel, side, open: wasOpen && side !== 'dialog' })
  }
  focusDock(panel)
}
function restoreDockLayout() {
  draftSizes.value = {}
  workspace.change({ op: 'resetLayout' })
  toast('已恢复面板的默认位置和尺寸')
}

const interrupted = ref<string[]>([])
function report(message: string) {
  interrupted.value = [...interrupted.value.slice(-4), message]
}
const closeRequest = ref<Id | 'window'>()
const closingExternalEdit = computed(() => {
  const target = closeRequest.value
  return target === 'window'
    ? !!externalRows.value.length
    : !!target && externalRows.value.some((row) => row.target.connectionId === target.connectionId)
})
const startupReady = ref(false)
const rememberingClose = ref(false)
const pendingMaintenance = ref<MaintenanceRequest>()
const maintenanceBusy = ref(false)
function closeTarget(request: Id | 'window' | undefined) {
  if (!request || request === 'window') return
  return tabForGeneration(request)
}
function hasEditor(t: Tab) {
  return editorConnections.value.includes(t.connectionId)
}
const rememberableClose = computed(() => {
  const t = closeTarget(closeRequest.value)
  return !!(
    t &&
    settingsReady.value &&
    preferences.value.confirmTabClose &&
    !hasCloseRisk(t) &&
    !hasEditor(t)
  )
})
const windowRisk = computed(
  () =>
    sessions.tabs.length > 1 ||
    sessions.tabs.some((t) => t.protected || t.target.type !== 'echo') ||
    editing.value ||
    library.value ||
    !!documentOpen.value ||
    !!externalRows.value.length ||
    center.value ||
    composing.value ||
    snippetsDialog.value,
)
const exiting = ref(false)
async function exitWindow() {
  if (exiting.value) return
  exiting.value = true
  try {
    await rememberWindowLayout()
    // Active workers have a bounded opportunity to save transfer checkpoints.
    await monitor.stop().catch(() => {})
    await invoke('shutdown_sessions').catch(() => {})
    await getCurrentWindow().destroy()
  } catch {
    exiting.value = false
    toast('窗口关闭失败，请重试')
  }
}
async function rememberWindowLayout() {
  await workspace.flush()
  if (!isTauri() || !startupReady.value) return
  try {
    const layout = preferences.value.restoreLastTabs
      ? restoreLayout.snapshotLast(filePanels.value)
      : null
    await invoke('remember_window_layout', { layout })
  } catch {
    toast('无法保存上次窗口布局')
  }
}
defineExpose({ rememberWindowLayout })
if (isTauri()) {
  const listener = getCurrentWindow()
    .onCloseRequested((event) => {
      event.preventDefault()
      if (exiting.value) return
      if (isLocked.value) {
        if (!windowRisk.value && !closeRequest.value) void exitWindow()
        else window.dispatchEvent(new Event('tideterm-locked-close'))
        return
      }
      if (closeRequest.value) return
      if (!windowRisk.value) void exitWindow()
      else closeRequest.value = 'window'
    })
    .catch(() => toast('退出保护无法启用，请先保存工作'))
  onUnmounted(() => void listener.then((off) => off?.()))
}
function requestClose(t: Tab) {
  hideTabPreview()
  if (t.protected || closeRequest.value) return
  if (
    hasEditor(t) ||
    requiresCloseGuard(
      t,
      sessions.activeId,
      preferences.value.confirmInactiveClose,
      preferences.value.confirmTabClose,
    )
  )
    closeRequest.value = { tabId: t.tabId, connectionId: t.connectionId }
  else closeTab(t)
}
function requestMaintenance(plan: MaintenanceRequest) {
  if (closeRequest.value || exiting.value || isLocked.value) return
  pendingMaintenance.value = plan
  closeRequest.value = 'window'
}
async function answerClose(approved: boolean, remember = false) {
  if (rememberingClose.value || maintenanceBusy.value) return
  const target = closeRequest.value
  if (!target) return
  if (target === 'window') {
    const plan = pendingMaintenance.value
    if (approved && plan) {
      maintenanceBusy.value = true
      try {
        await invoke('maintenance_run', { token: plan.token })
        closeRequest.value = undefined
        pendingMaintenance.value = undefined
        await exitWindow()
      } catch (reason) {
        closeRequest.value = undefined
        pendingMaintenance.value = undefined
        toast(maintenanceError(reason))
      } finally {
        maintenanceBusy.value = false
      }
      return
    }
    pendingMaintenance.value = undefined
    closeRequest.value = undefined
    if (approved) void exitWindow()
    return
  }
  if (approved && remember && rememberableClose.value) {
    rememberingClose.value = true
    try {
      await invoke('set_tab_close_confirmation', { enabled: false })
      preferences.value = { ...preferences.value, confirmTabClose: false }
    } catch {
      toast('本次关闭已确认，无法记住设置，下次仍会提示')
    } finally {
      rememberingClose.value = false
    }
  }
  closeRequest.value = undefined
  const t = closeTarget(target)
  if (approved && t && !t.protected) closeTab(t)
  else if (approved) toast('连接已变化，请重新核对')
  void nextTick(() => current()?.focus())
}
function closeTab(t: Tab) {
  monitor.intentionalClose(t)
  reconnectQueue.cancel(t.tabId)
  filePanels.value.delete(t.tabId)
  close(t)
}
function toggleFiles(t: Tab) {
  if (filePanels.value.has(t.tabId) && !t.fileManager && !dockProperties('files').visible) {
    focusDock('files')
    return
  }
  if (t.transfer && filePanels.value.has(t.tabId)) {
    toast('文件传输中，请等待完成或先取消传输')
    return
  }
  if (filePanels.value.has(t.tabId)) filePanels.value.delete(t.tabId)
  else {
    filePanels.value.add(t.tabId)
    focusDock('files')
  }
}
const side = ref(true),
  fontSize = ref(15),
  query = ref(''),
  searching = ref(false),
  notice = ref('')
const cancelPaste = ref<HTMLButtonElement>()
const confirmPaste = ref<HTMLButtonElement>()
const accelerated = ref(false)
const preferences = ref(defaults()),
  showPreferences = ref(false),
  settingsReady = ref(false)
const desktopStatus = ref<DesktopStatus>({
  trayEnabled: false,
  wakeShortcut: '',
  trayFailed: false,
  shortcutFailed: false,
})
const releaseAvailable = ref('')
const releaseNotice = new ReleaseNotice(
  () => invoke<{ available: boolean; version?: string }>('check_release'),
  (version) => (releaseAvailable.value = version),
)
watch(
  [
    () => preferences.value.checkUpdatesOnStart,
    () =>
      isTauri() &&
      settingsReady.value &&
      !isLocked.value &&
      !offline.value &&
      !exiting.value &&
      closeRequest.value !== 'window',
  ],
  ([enabled, eligible]) => releaseNotice.configure(enabled, eligible),
  { immediate: true, flush: 'sync' },
)
onUnmounted(() => releaseNotice.dispose())
function openReleaseCenter() {
  if (!releaseAvailable.value) return
  centerBatch.value = undefined
  centerMonitorStart.value = false
  centerReleaseVersion.value = releaseAvailable.value
  center.value = true
}
let desktopConfig = Promise.resolve()
let desktopGeneration = 0
watch(
  [
    settingsReady,
    isLocked,
    () => preferences.value.trayEnabled,
    () => preferences.value.wakeShortcut,
  ],
  ([ready, locked, tray, shortcut]) => {
    const generation = ++desktopGeneration
    if (!ready || locked || !isTauri()) return
    desktopConfig = desktopConfig
      .then(async () => {
        if (generation !== desktopGeneration || isLocked.value) return
        const status = await invoke<DesktopStatus>('desktop_configure', { tray, shortcut })
        if (generation !== desktopGeneration) return
        desktopStatus.value = status
        if (status.trayFailed || status.shortcutFailed)
          toast(
            status.trayFailed
              ? '系统托盘暂不可用，请检查桌面设置'
              : '全局唤起快捷键注册失败，请更换组合',
          )
      })
      .catch(() => {
        if (generation === desktopGeneration) toast('无法应用桌面设置')
      })
  },
)
async function hideToTray() {
  try {
    await invoke('desktop_hide')
  } catch {
    toast('收起到托盘失败，请检查桌面设置')
  }
}
useUiTheme(() => preferences.value.uiTheme)
watch(() => preferences.value.clipboardExpiry, setClipboardExpiry, { immediate: true })
watch(
  () => preferences.value.autoReconnect && !isLocked.value,
  (enabled) => reconnectQueue.setEnabled(enabled),
  { immediate: true },
)
const toolVisible = (item: ToolbarItem) => !preferences.value.hiddenToolbar.includes(item)
const statusVisible = (item: StatusItem) => !preferences.value.hiddenStatus.includes(item)
watch(
  () => preferences.value.opacity,
  (opacity) => {
    if (opacity < 100) accelerated.value = false
  },
  { flush: 'sync' },
)
const preferencesLoad = invoke<string | null>('terminal_preferences')
  .then((raw) => {
    preferences.value = parsePreferences(raw)
    setLanguage(preferences.value.uiLanguage)
  })
  .catch(() => toast('无法读取终端偏好，使用默认值'))
  .finally(() => (settingsReady.value = true))
async function savePreferences(model: Preferences, size: number) {
  await saved
  await invoke('save_settings', {
    settings: { font: size, sidebar: side.value },
    terminal: JSON.stringify(model),
  })
  preferences.value = model
  setLanguage(model.uiLanguage)
  // The transaction already includes the size. Suppress the toolbar-only save.
  if (fontSize.value !== size) persistedSize = size
  fontSize.value = size
}
watch(
  () => preferences.value.monitor,
  (value) => monitor.configure(value),
  { immediate: true },
)
watch(
  () => monitor.alertRevision,
  () => {
    if (!isLocked.value) toast('收到监控告警，请在综合监控查看。')
  },
)
async function saveMonitorSettings(value: MonitorSettings) {
  await savePreferences({ ...preferences.value, monitor: { ...value } }, fontSize.value)
}
async function rememberExternalEditor(value: ExternalEditor) {
  const currentEditor = preferences.value.externalEditor
  if (currentEditor.kind === value.kind && currentEditor.path === value.path) return
  await savePreferences({ ...preferences.value, externalEditor: { ...value } }, fontSize.value)
}
function closePreferences() {
  showPreferences.value = false
  void nextTick(() => current()?.focus())
}
let persistedSize: number | undefined
let saved = Promise.resolve()
const ready = ref(false)
void invoke<{ font: number; sidebar: boolean } | null>('settings')
  .then((value) => {
    if (value) {
      fontSize.value = value.font
      side.value = value.sidebar
    }
  })
  .catch(() => toast('无法读取界面设置'))
  .finally(() => {
    ready.value = true
  })
watch([fontSize, side], ([font, sidebar]) => {
  if (!ready.value) return
  if (font === persistedSize) {
    persistedSize = undefined
    return
  }
  saved = saved
    .then(() => invoke<void>('save_settings', { settings: { font, sidebar } }))
    .catch(() => toast('无法保存界面设置'))
})
const findBox = ref<HTMLInputElement>()
const findStatus = ref('')
const findOptions = ref<FindOptions>({ regex: false, wholeWord: false, caseSensitive: false })
const allResults = ref<{ tab: string; connection: string; label: string }[]>(),
  scanning = ref(false)
const searchError = ref('')
let scan = 0
function stopScan() {
  searchError.value = ''
  scan++
  scanning.value = false
  allResults.value = undefined
}
watch([query, findOptions, searching], stopScan, { deep: true, flush: 'sync' })
async function searchTabs() {
  if (allResults.value) {
    stopScan()
    return
  }
  if (!query.value) return
  current()?.clearFind()
  const ticket = ++scan
  allResults.value = []
  scanning.value = true
  try {
    for (const [i, t] of sessions.tabs.slice().entries()) {
      const connection = t.connectionId
      const pane = panes.get(connection)
      if (!pane) continue
      const match = await pane.contains(
        query.value,
        findOptions.value,
        () => ticket !== scan || t.connectionId !== connection,
      )
      if (ticket !== scan) return
      if (match && connection === t.connectionId && panes.get(connection) === pane)
        allResults.value?.push({
          tab: t.tabId,
          connection,
          label: '#' + (i + 1) + ' ' + t.name + ' ' + tabAddress(t),
        })
    }
  } catch (error) {
    if (ticket === scan) {
      allResults.value = []
      searchError.value = error instanceof Error ? error.message : '跨标签查找不可用'
    }
  } finally {
    if (ticket === scan) scanning.value = false
  }
}
async function jumpMatch(tabId: string, connection: string) {
  const text = query.value
  stopScan()
  if (
    !sessions.tabs.some((t) => t.tabId === tabId && t.connectionId === connection && !t.fileManager)
  ) {
    toast('目标已变化或正在双栏管理文件')
    return
  }
  nav.select(tabId)
  await nextTick()
  if (sessions.active?.connectionId !== connection) return
  searching.value = true
  query.value = text
  await nextTick()
  if (sessions.active?.connectionId !== connection) return
  findBox.value?.focus()
  find()
}
const findFlags = [
  ['caseSensitive', 'Aa', '区分大小写'],
  ['wholeWord', 'ab', '整词匹配'],
  ['regex', '.*', '正则表达式'],
] as const
function flipFlag(flag: keyof FindOptions) {
  findOptions.value[flag] = !findOptions.value[flag]
  findBox.value?.focus()
  if (query.value) find()
}
watch(
  query,
  () => {
    findStatus.value = ''
    if (searching.value) current()?.clearFind()
  },
  { flush: 'sync' },
)
const panes = new Map<string, InstanceType<typeof Pane>>()
function paneForTab(tabId: string) {
  const tab = sessions.tabs.find((item) => item.tabId === tabId)
  return tab && panes.get(tab.connectionId)
}
function bindGeneration<T>(map: Map<string, T>, generation: string) {
  return (el: unknown) => {
    if (el) map.set(generation, el as T)
    else map.delete(generation)
  }
}
const current = () => sessions.active && panes.get(sessions.active.connectionId)
function focusActivePane() {
  const pane = current()
  if (pane) pane.focus()
  else if (sessions.active?.dormant) document.getElementById('pane-' + sessions.activeId)?.focus()
}
const nav = useTabNavigation(focusActivePane)
const { picking, strip, openTabs } = nav
const tabMenu = ref<Tab>(),
  tabMenuScope = ref<CloseScope>(),
  previous = ref<string>()
const tabContext = ref<{ id: Id; x: number; y: number }>()
const tabContextTarget = computed(() => tabContext.value && tabForGeneration(tabContext.value.id))
const tabContextEntries = computed<MenuEntry[]>(() => {
  const t = tabContextTarget.value
  if (!t) return []
  const bulk = (Object.keys(bulkCloseLabels) as CloseScope[]).map((scope) => ({
    id: scope,
    label: bulkCloseLabels[scope],
    disabled: !candidates(sessions.tabs, t.tabId, scope, editorConnections.value).length,
  }))
  return [
    { id: 'reconnect', label: '重新连接', disabled: t.phase !== 'offline' },
    { id: 'manage', label: '标签管理' },
    { id: 'window', label: '在独立窗口打开' },
    { id: 'close', label: '关闭当前标签', disabled: !!t.protected },
    ...bulk,
  ]
})
watch(tabContextTarget, (t) => {
  if (!t) tabContext.value = undefined
})
const tabDrag = useTabDrag(strip, hideTabPreview, () => void nextTick(() => current()?.focus()))
const { dragged, dropTarget: tabDropTarget } = tabDrag
const hoveredTab = shallowRef<{ id: string; anchor: HTMLElement }>()
let tabPreviewTimer: ReturnType<typeof setTimeout> | undefined
const previewTab = computed(() => sessions.tabs.find((t) => t.tabId === hoveredTab.value?.id))
function hideTabPreview() {
  clearTimeout(tabPreviewTimer)
  hoveredTab.value = undefined
}
function showTabPreview(t: Tab, e: Event) {
  hideTabPreview()
  if (!preferences.value.tabPreview || visibleOverlay(true) || dragged.value) return
  const anchor = e.currentTarget as HTMLElement
  tabPreviewTimer = setTimeout(() => {
    if (anchor.isConnected && !visibleOverlay(true) && !dragged.value)
      hoveredTab.value = { id: t.tabId, anchor }
  }, 280)
}
function selectTab(t: Tab, e: MouseEvent) {
  if (tabDrag.suppressClick(t, e)) return
  hideTabPreview()
  nav.select(t.tabId)
}
function cancelTabInteraction() {
  tabDrag.cancel()
  hideTabPreview()
}
function tabOrderKey(t: Tab, e: KeyboardEvent, canOrder = true) {
  if (e.isComposing || e.defaultPrevented) return
  if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
    e.preventDefault()
    e.stopPropagation()
    const bounds = (e.currentTarget as HTMLElement).getBoundingClientRect()
    showTabContext(t, bounds.left, bounds.bottom)
    return
  }
  if (
    e.key === 'Enter' &&
    t.phase === 'offline' &&
    !e.altKey &&
    !e.ctrlKey &&
    !e.shiftKey &&
    !e.metaKey
  ) {
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat) {
      nav.select(t.tabId)
      void reconnect(t)
    }
    return
  }
  if (
    !canOrder ||
    !e.altKey ||
    !e.shiftKey ||
    e.ctrlKey ||
    e.metaKey ||
    e.isComposing ||
    !['ArrowLeft', 'ArrowRight'].includes(e.key)
  )
    return
  e.preventDefault()
  e.stopPropagation()
  const neighbor = adjacentTab(sessions.tabs, t.tabId, e.key === 'ArrowLeft' ? -1 : 1)
  if (!neighbor) return
  hideTabPreview()
  const element = e.currentTarget as HTMLElement
  if (orderTab(sessions.tabs, t.tabId, neighbor.tabId)) {
    void nextTick(() => {
      if (!element.isConnected) return
      element.focus({ preventScroll: true })
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }
}
function openTabMenu(t: Tab, scope?: CloseScope) {
  hideTabPreview()
  tabMenuScope.value = scope
  tabMenu.value = t
}
function showTabContext(t: Tab, x: number, y: number) {
  hideTabPreview()
  tabContext.value = { id: { tabId: t.tabId, connectionId: t.connectionId }, x, y }
}
function tabContextAction(id: string) {
  const t = tabContextTarget.value
  tabContext.value = undefined
  if (!t) return
  if (id === 'close') requestClose(t)
  else if (id === 'reconnect' && t.phase === 'offline') {
    nav.select(t.tabId)
    void reconnect(t)
  } else if (id === 'manage') openTabMenu(t)
  else if (id === 'window') void detach(t)
  else if (Object.hasOwn(bulkCloseLabels, id)) openTabMenu(t, id as CloseScope)
}
window.addEventListener('resize', hideTabPreview)
window.addEventListener('blur', hideTabPreview)
onUnmounted(() => {
  hideTabPreview()
  window.removeEventListener('resize', hideTabPreview)
  window.removeEventListener('blur', hideTabPreview)
})
watch(
  () => preferences.value.tabPreview,
  (on) => {
    if (!on) hideTabPreview()
  },
)
watch(
  () => sessions.activeId,
  (id, old) => {
    if (sessions.active) sessions.active.unread = false
    if (old && sessions.tabs.some((t) => t.tabId === old)) previous.value = old
    else if (previous.value === id) previous.value = undefined
  },
  { flush: 'sync' },
)
function dismissMenu() {
  tabMenu.value = undefined
  tabMenuScope.value = undefined
  void nextTick(focusActivePane)
}
async function detach(t: Tab) {
  const target = t.target
  const id =
    target.type === 'ssh' && sessions.profiles.some((p) => p.id === target.profile.id)
      ? target.profile.id
      : null
  dismissMenu()
  try {
    await invoke('open_window', { id })
    toast('已打开独立窗口，原标签保持不变')
  } catch {
    toast('无法打开新窗口，请检查原会话是否仍存在')
  }
}
function closeMany(tabs: Tab[]) {
  const anchor = tabMenu.value
  if (!anchor || !tabs.length) return
  const targets = tabs.flatMap((t) => {
    const current = tabForGeneration(t)
    return current && !retained(current) && !hasEditor(current) ? [current] : []
  })
  if (targets.length !== tabs.length) {
    toast('标签或活动任务已变化，请重新核对')
    return
  }
  if (!targets.some((t) => t.tabId === anchor.tabId)) nav.select(anchor.tabId)
  for (const t of targets) closeTab(t)
}
provide(captureKey, () => current()?.snapshot())
let timer: ReturnType<typeof setTimeout>
function toast(text: string) {
  notice.value = text
  clearTimeout(timer)
  timer = setTimeout(() => (notice.value = ''), 3000)
}
async function toggleSearch() {
  searching.value = !searching.value
  await nextTick()
  if (searching.value) findBox.value?.focus()
  else {
    current()?.clearFind()
    findStatus.value = ''
    current()?.focus()
  }
}
function find(prev = false) {
  if (!query.value) return
  current()?.find(query.value, findOptions.value, prev)
}
const hint = (name: Action) => keyLabel(preferences.value.keys[name])
function shortcut(e: KeyboardEvent) {
  if (
    isLocked.value ||
    e.defaultPrevented ||
    e.isComposing ||
    document.querySelector('dialog[open]')
  )
    return
  const target = e.target as HTMLElement | null
  if (
    (e.ctrlKey || e.metaKey) &&
    e.key.toLowerCase() === 'a' &&
    target?.closest?.('.profile, .quick-profile')
  )
    return
  const offlineTab = sessions.active
  if (
    offlineTab &&
    offlineTab.phase === 'offline' &&
    !offlineTab.masked &&
    e.key === 'Enter' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.shiftKey &&
    !visibleOverlay(true)
  ) {
    const pane = target?.closest?.('.pane')
    if (
      target === document.body ||
      (pane?.id === 'pane-' + offlineTab.tabId &&
        (target?.closest('.terminal-host') ||
          !target?.closest('button,input,textarea,select,.veil')))
    ) {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) void reconnect(offlineTab)
      return
    }
  }
  if (
    e.code === 'F11' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !e.shiftKey &&
    !visibleOverlay(true)
  ) {
    e.preventDefault()
    e.stopPropagation()
    if (!e.repeat) void toggleFullscreen()
    return
  }
  const action = actionFor(e, preferences.value.keys)
  if (!action) return
  if (
    (action === 'copy' || action === 'paste') &&
    !(e.target as HTMLElement | null)?.closest?.('.terminal-host')
  )
    return
  e.preventDefault()
  e.stopPropagation()
  if (e.repeat || center.value || picking.value || visibleOverlay(action === 'picker')) return
  if (action === 'picker') picking.value = true
  else if (action === 'settings' && ready.value && settingsReady.value) showPreferences.value = true
  else if (action === 'ops') center.value = true
  else if (action === 'assistant') toggleWorkspaceAssistant()
  else if (!sessions.active || sessions.active.fileManager) return
  else if (action === 'history') openHistory()
  else if (action === 'compose') {
    composing.value = !composing.value
    if (!composing.value) void nextTick(() => current()?.focus())
  } else if (action === 'search') void toggleSearch()
  else if (action === 'copy') current()?.copySelection()
  else if (action === 'paste') void current()?.clipboardPaste()
}
function keydown(e: KeyboardEvent) {
  if (
    isLocked.value ||
    center.value ||
    picking.value ||
    e.isComposing ||
    document.querySelector('dialog[open]')
  )
    return
  if (paste.value && e.key === 'Escape') {
    approve(false)
    return
  }
  if (e.key === 'Escape' && searching.value) void toggleSearch()
}
window.addEventListener('keydown', shortcut, true)
window.addEventListener('keydown', keydown)
onUnmounted(() => {
  clearTimeout(timer)
  window.removeEventListener('keydown', shortcut, true)
  window.removeEventListener('keydown', keydown)
})
watch(
  () => sessions.active?.connectionId,
  async () => {
    searching.value = false
    query.value = ''
    findStatus.value = ''
    paste.value = undefined
    draftPrompt.value = undefined
    await nextTick()
    document.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    document.querySelector('.session-row.chosen')?.scrollIntoView({ block: 'nearest' })
  },
)
async function refreshRestored() {
  try {
    await Promise.all([sessions.refresh(), ops.refresh(), sessions.templates()])
  } catch {
    toast('配置已恢复，请重启以刷新目录')
  }
}
function refreshOnFocus() {
  if (isLocked.value || editing.value || visibleOverlay(true)) return
  const profiles = sessions.refresh().then(async () => {
    const scopes = sessions.profiles
      .map((profile) => keyFor({ type: 'ssh', profile }))
      .filter((scope) => journals[scope])
    if (scopes.length) await historyPolicies(scopes).catch(() => {})
  })
  void Promise.all([profiles, sessions.templates(), sessions.statistics()]).catch(() =>
    toast('无法刷新会话目录'),
  )
}
window.addEventListener('focus', refreshOnFocus)
watch(isLocked, (locked) => {
  if (locked) {
    workspaceAssistantDraft.value = ''
    workspaceAssistantTarget.value = undefined
    monitor.resetOnLock()
    paste.value = undefined
    draftPrompt.value = undefined
    showExternalEdits.value = false
    healthOpen.value = false
    closeRequest.value = undefined
    pendingMaintenance.value = undefined
    sessionMenu.value = undefined
    tabContext.value = undefined
    tabMenu.value = undefined
    tabMenuScope.value = undefined
    hideTabPreview()
    composing.value = false
  } else {
    for (const tab of sessions.tabs) void restoreTunnels(tab, tab.connectionId)
  }
})
onUnmounted(() => window.removeEventListener('focus', refreshOnFocus))
void sessions.templates().catch(() => toast('会话模板读取失败'))
void sessions.statistics().catch(() => toast('近期连接记录读取失败'))
void Promise.all([
  sessions.refresh(),
  ops.refresh(),
  ops.readStartup(),
  isTauri() ? invoke<string | null>('window_entry') : null,
  preferencesLoad,
])
  .then(async ([, , , entry]) => {
    if (sessions.tabs.length) return
    if (entry != null) {
      const profile = sessions.profiles.find((p) => p.id === entry)
      if (profile) sessions.open({ type: 'ssh', profile }, profile.name, true)
      else {
        sessions.open()
        if (entry) toast('原会话已删除，请重新选择')
      }
      return
    }
    if (isTauri()) await recovery.check()
    if (sessions.tabs.length) return
    const boot = ops.items.find((i) => i.id === ops.startup)
    if (boot?.detail.kind === 'layout') {
      const count = restoreLayout(boot.detail)
      if (count < boot.detail.tabs.length) toast('部分会话已删除，已跳过')
      if (count) return
    }
    if (isTauri() && preferences.value.restoreLastTabs && !recovery.windows.value.length) {
      const last = await invoke<import('./ops/layout').LastWindow | null>(
        'last_window_layout',
      ).catch(() => {
        toast('无法读取上次窗口布局')
        return null
      })
      if (last && !sessions.tabs.length) {
        const count = restoreLayout.restoreLast(last, filePanels.value)
        if (count < last.layout.tabs.length) toast('部分会话已删除，已跳过')
        if (count) return
      }
    }
    if (!sessions.tabs.length) sessions.open()
  })
  .catch(() => {
    toast('启动布局或会话读取失败')
    if (!sessions.tabs.length) sessions.open()
  })
  .finally(() => (startupReady.value = true))
</script>

<template>
  <div
    class="shell"
    :class="{ compact: !side || fullscreen, fullscreen, translucent: preferences.opacity < 100 }"
    :style="{
      zoom: preferences.zoom / 100,
      '--ui-zoom': preferences.zoom / 100,
      '--sidebar-width': sidebarWidth + 'px',
      width: 10000 / preferences.zoom + 'vw',
      height: 10000 / preferences.zoom + 'vh',
    }"
  >
    <button
      v-if="fullscreen"
      class="leave-full"
      :aria-label="uiText('退出全屏')"
      @click="toggleFullscreen"
    >
      <Shrink :size="14" />
      F11
    </button>
    <aside v-show="side" class="sidebar">
      <div class="brand">
        <div class="brand-main">
          <span class="brand-name">
            <img src="../src-tauri/icons/mark.svg" width="24" height="24" alt="" />
            TideTerm
          </span>
          <span class="brand-release">
            <small class="brand-version">{{ appVersion }}</small>
            <button
              v-if="releaseAvailable"
              class="brand-update"
              :title="uiText('可用新版本 ') + releaseAvailable"
              :aria-label="uiText('可用新版本 ') + releaseAvailable"
              @click="openReleaseCenter"
            >
              {{ uiText('新版本') }}
            </button>
          </span>
        </div>
        <button
          v-if="securityStatus?.enabled"
          class="icon brand-lock"
          :aria-label="uiText('锁定应用')"
          :title="uiText('锁定应用')"
          @click="lockApplication().catch(() => toast('无法锁定应用'))"
        >
          <LockKeyhole :size="16" />
        </button>
      </div>
      <button class="primary wide" @click="edit()">
        <Plus :size="17" />
        {{ uiText('新建 SSH 连接') }}
      </button>
      <button class="ops-entry" :title="uiText('运维中心 · ') + hint('ops')" @click="center = true">
        <PanelsTopLeft :size="16" />
        {{ uiText('运维中心') }}
      </button>
      <button class="ops-entry" :aria-label="uiText('打开综合监控')" @click="openMonitoring">
        <Activity :size="16" />
        {{ uiText('综合监控') }}
        <span v-if="monitor.unread || monitor.running" class="monitor-indicator">
          {{ monitor.unread ? monitor.unread : '●' }}
        </span>
      </button>
      <button class="ops-entry" @click="showTransfers = true">
        <ArrowRightLeft :size="16" />
        {{ uiText('传输中心') }}
      </button>
      <button
        v-if="externalRows.length"
        class="ops-entry external-edits-entry"
        :aria-label="uiText('外部编辑')"
        @click="showExternalEdits = true"
      >
        <Pencil :size="16" />
        {{ uiText('外部编辑') }}
        <span class="monitor-indicator">{{ externalRows.length }}</span>
      </button>
      <select
        class="project-filter"
        v-if="ops.projects.length"
        :aria-label="uiText('项目筛选')"
        v-model="ops.projectId"
      >
        <option value="">{{ uiText('所有项目') }}</option>
        <option v-for="p in ops.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <div class="profile-filter">
        <Search :size="14" />
        <input v-model="filter" :placeholder="uiText('搜索会话、地址或分组')" />
      </div>
      <div v-if="quick.pinned.length || quick.recent.length" class="quick-profiles">
        <template v-for="section in quickSections" :key="section.key">
          <details
            v-if="quick[section.key].length"
            :open="!workspaceState.closedQuick.includes(section.key)"
            :data-quick-section="section.key"
          >
            <summary
              @click.prevent="
                workspace.change({
                  op: 'quick',
                  section: section.key,
                  collapsed: !workspaceState.closedQuick.includes(section.key),
                })
              "
            >
              <component :is="section.icon" :size="13" />
              <span>{{ uiMessage(section.label) }}</span>
              <small>{{ quick[section.key].length }}</small>
            </summary>
            <div class="quick-list">
              <button
                v-for="p in quick[section.key]"
                :key="p.id"
                :data-quick-profile="p.id"
                class="quick-profile"
                :class="{ selected: selectedProfileIds.has(p.id) }"
                :aria-pressed="selectedProfileIds.has(p.id)"
                :title="p.name + ' · ' + (p.group || uiText('未分组')) + uiText(' · 双击连接')"
                @click="selectProfile(p, $event, section.key)"
                @dblclick="openProfile(p, $event)"
                @contextmenu.prevent.stop="openProfileMenu(p, $event.clientX, $event.clientY)"
                @keydown="profileKey($event, p, section.key)"
              >
                <Server :size="12" />
                <span class="truncate">{{ p.name }}</span>
                <small v-if="openTabs.has(p.id)">{{ openTabs.get(p.id)!.length }}</small>
              </button>
            </div>
          </details>
        </template>
      </div>
      <div class="section-label">
        {{ uiText('我的会话') }}
        <button
          class="manage-sessions"
          @click="library = true"
          :aria-label="uiText('会话管理')"
          :title="uiText('批量整理、查重与恢复')"
        >
          {{ uiText('会话管理') }}
        </button>
        <span
          :class="{ 'selection-count': selectedProfileIds.size }"
          :aria-label="
            selectedProfileIds.size
              ? uiText('已选 ') + selectedProfileIds.size + uiText(' 个会话')
              : undefined
          "
        >
          {{
            selectedProfileIds.size
              ? uiText('已选 ') + selectedProfileIds.size + ' / '
              : ops.project || filter
                ? filteredProfiles.length + ' / '
                : ''
          }}{{ sessions.profiles.length }}
        </span>
      </div>
      <div class="saved" @dragover="dragOver" @drop.prevent="dropProfile" @dragend="endMove">
        <div v-if="!groups.length" class="no-saved">
          {{ filter ? uiText('没有匹配的会话') : uiText('还没有保存的会话') }}
        </div>
        <GroupBranch
          v-for="node in groups"
          :key="node.path"
          :node="node"
          :collapsed="workspaceState.closedGroups"
          :force-open="!!(filter.trim() || ops.project)"
          @toggle="(path, collapsed) => workspace.change({ op: 'group', path, collapsed })"
          v-slot="{ p }"
        >
          <div
            class="profile"
            :key="p.id"
            draggable="true"
            :data-profile="p.id"
            @dragstart="dragProfile($event, p)"
            @contextmenu.prevent.stop="openProfileMenu(p, $event.clientX, $event.clientY)"
            :id="'profile-' + p.id"
            :class="{ located: p.id === sourceId, selected: selectedProfileIds.has(p.id) }"
          >
            <button
              class="flex-1 min-w-0 justify-start!"
              :title="
                p.user +
                '@' +
                p.host +
                ':' +
                p.port +
                uiText(' · 双击连接，Ctrl/Shift 多选') +
                (p.meta?.note ? ' · ' + p.meta.note : '')
              "
              :aria-pressed="selectedProfileIds.has(p.id)"
              @click="selectProfile(p, $event)"
              @dblclick="openProfile(p, $event)"
              @keydown="profileKey($event, p)"
            >
              <Pin v-if="p.meta?.pin" :size="13" color="var(--mint)" />
              <Star v-else-if="p.favorite" :size="13" color="#f6c774" />
              <Server v-else :size="13" />
              <span class="truncate">{{ p.name }}</span>
              <Environment :profile="p" />
              <small v-if="expired(p)" style="color: #ffb190">{{ uiText('到期') }}</small>
            </button>
            <button
              v-if="openTabs.has(p.id)"
              class="open-badge"
              :aria-label="uiText('切换到 ') + p.name + uiText(' 的已打开标签')"
              :title="
                uiText('已打开 ') + openTabs.get(p.id)!.length + uiText(' 个标签，点击循环切换')
              "
              @click="nav.cycle(openTabs.get(p.id)!, 1)"
            >
              <PanelsTopLeft :size="12" />
              {{ openTabs.get(p.id)!.length }}
            </button>
            <div class="profile-actions">
              <button
                class="icon tiny"
                :title="uiText('切换收藏')"
                @click="
                  sessions.save({ ...p, favorite: !p.favorite }, p).catch(() => toast('保存失败'))
                "
              >
                <Star />
              </button>
              <button
                class="icon tiny"
                :title="p.meta?.pin ? uiText('取消置顶') : uiText('置顶')"
                :aria-label="(p.meta?.pin ? uiText('取消置顶 ') : uiText('置顶 ')) + p.name"
                @click="
                  sessions
                    .arrange([changed(p, p.group, { pin: !p.meta?.pin })])
                    .catch(() => toast('置顶失败'))
                "
              >
                <Pin />
              </button>
              <button class="icon tiny" :title="uiText('编辑')" @click="edit(p)"><Pencil /></button>
              <button class="icon tiny" :title="uiText('删除')" @click="removing = p">
                <Trash2 />
              </button>
            </div>
          </div>
        </GroupBranch>
      </div>
      <div class="section-label">
        {{ uiText('已打开') }}
        <span>{{ sessions.tabs.length }}</span>
      </div>
      <div class="session-list">
        <button
          v-for="(t, i) in sessions.tabs"
          :key="t.tabId"
          class="session-row"
          :class="{ chosen: t.tabId === sessions.activeId }"
          :title="
            uiMessage(
              tabAddress(t) + ' · ' + tabStatus(t) + (tabTitle(t) ? ' · ' + tabTitle(t) : ''),
            )
          "
          @click="nav.select(t.tabId)"
          @dblclick="t.phase === 'offline' && reconnect(t)"
          @contextmenu.prevent="showTabContext(t, $event.clientX, $event.clientY)"
          @keydown="tabOrderKey(t, $event, false)"
        >
          <small class="tab-number" aria-hidden="true">{{ i + 1 }}</small>
          <span class="truncate">{{ displayTabName(t) }}</span>
          <i class="dot" :class="t.dormant ? 'idle' : t.phase"></i>
        </button>
      </div>
      <ResizeHandle
        edge="right"
        :label="uiText('调整侧栏尺寸')"
        :value="sidebarWidth"
        :min="180"
        :max="sidebarLimit"
        :zoom="preferences.zoom / 100"
        @preview="previewSize('sidebar', 'width', $event)"
        @commit="commitSidebar"
        @cancel="cancelSize('sidebar')"
      />
    </aside>
    <main class="main">
      <header class="tabs flex items-center">
        <button class="icon" :aria-label="uiText('展开或收起侧栏')" @click="side = !side">
          <PanelLeft />
        </button>
        <div class="strip" ref="strip" @wheel="nav.wheel" @scroll="hideTabPreview">
          <div
            v-for="(t, i) in sessions.tabs"
            :key="t.tabId"
            class="tab"
            :data-tab-id="t.tabId"
            :style="t.color ? { boxShadow: 'inset 0 3px ' + t.color } : undefined"
            @contextmenu.prevent="showTabContext(t, $event.clientX, $event.clientY)"
            @auxclick.middle.prevent="requestClose(t)"
            :class="{
              active: t.tabId === sessions.activeId,
              'always-close': preferences.closeButton === 'always',
              'tab-dragging': dragged === t.tabId,
              'tab-drop-before': tabDropTarget?.id === t.tabId && tabDropTarget.edge === 'before',
              'tab-drop-after': tabDropTarget?.id === t.tabId && tabDropTarget.edge === 'after',
            }"
          >
            <button
              class="tab-label"
              :aria-label="
                displayTabName(t) +
                ' · ' +
                uiMessage(tabStatus(t)) +
                uiMessage(tabLatency(t) ? ' · ' + tabLatency(t) : '')
              "
              :aria-describedby="
                previewTab?.tabId === t.tabId ? 'tab-preview-' + t.tabId : undefined
              "
              aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Shift+F10 Enter"
              @pointerdown="tabDrag.down(t, $event)"
              @pointermove="tabDrag.move"
              @pointerup="tabDrag.up"
              @pointercancel="tabDrag.lost"
              @lostpointercapture="tabDrag.lost"
              @dragstart.prevent
              @pointerenter="showTabPreview(t, $event)"
              @pointerleave="hideTabPreview"
              @focus="showTabPreview(t, $event)"
              @blur="hideTabPreview"
              @keydown.esc="cancelTabInteraction"
              @keydown="tabOrderKey(t, $event)"
              @click="selectTab(t, $event)"
              @dblclick="t.phase === 'offline' && reconnect(t)"
            >
              <i class="dot" :class="t.dormant ? 'idle' : t.phase"></i>
              <span class="tab-stack">
                <span class="tab-primary">
                  <Environment v-if="t.target.type === 'ssh'" :profile="t.target.profile" />
                  <Pin
                    v-if="t.pinned"
                    :size="12"
                    :aria-label="uiText('已固定')"
                    class="shrink-0 text-teal-300"
                  />
                  <small aria-hidden="true" class="tab-number">{{ i + 1 }}</small>
                  <b v-if="t.unread" class="text-amber-300" :aria-label="uiText('有新输出')">●</b>
                  <span class="truncate">{{ displayTabName(t) }}</span>
                </span>
                <small class="tab-state">
                  <span>{{ uiMessage(tabStatus(t)) }}</span>
                  <span v-if="tabLatency(t)" class="tab-latency">
                    {{ uiMessage(tabLatency(t)) }}
                  </span>
                </small>
              </span>
            </button>
            <button
              class="icon tiny tab-close"
              :aria-label="uiText('关闭 ') + displayTabName(t)"
              :disabled="t.protected"
              :title="
                t.protected ? uiText('此标签已保护，选中后可在顶部解除保护') : uiText('关闭标签')
              "
              @pointerdown.stop
              @dragstart.prevent.stop
              @click.stop="requestClose(t)"
            >
              <LockKeyhole v-if="t.protected" class="text-amber-300" />
              <X v-else />
            </button>
          </div>
        </div>
        <button
          v-if="previous && sessions.tabs.some((t) => t.tabId === previous)"
          class="icon"
          :aria-label="uiText('切换到上一个标签')"
          :title="uiText('切换到上一个标签')"
          @click="nav.select(previous)"
        >
          <ArrowLeftRight />
        </button>
        <button
          v-if="sessions.closedTabs.length"
          class="icon"
          :aria-label="uiText('重开最近关闭的标签')"
          :title="uiText('重开最近关闭的标签 · 保持离线')"
          @click="sessions.reopen()"
        >
          <Undo2 />
        </button>
        <button
          v-if="sessions.active"
          class="icon"
          :aria-label="uiText('标签管理')"
          :title="uiText('标签管理 · 也可右键单击标签')"
          @click="openTabMenu(sessions.active)"
        >
          <Ellipsis />
        </button>
        <button
          class="tab-list-button"
          :aria-label="uiText('切换标签')"
          :aria-keyshortcuts="
            preferences.keys.picker ? hint('picker').replace('Ctrl', 'Control') : undefined
          "
          :title="
            uiText('搜索已打开的标签  ') +
            hint('picker') +
            uiText(' · 前后切换  Ctrl+Tab / Ctrl+Shift+Tab')
          "
          @click="picking = true"
        >
          <ListFilter :size="16" />
          {{ sessions.tabs.length }}
        </button>
        <select
          v-if="alternatives.length"
          class="alternate-account"
          :aria-label="uiText('切换登录账号')"
          :title="uiText('用另一账号打开新标签，保留当前连接')"
          @change="openIdentity"
        >
          <option value="">{{ uiText('其他账号') }}</option>
          <option v-for="alt in alternatives" :key="alt.id" :value="alt.id">
            {{ alt.user }} · {{ alt.name }} {{ uiMessage(alt.meta?.env) }}
          </option>
        </select>
        <button
          v-if="sourceId"
          class="icon"
          :aria-label="uiText('定位已保存会话')"
          :title="uiText('在左侧会话列表中定位当前标签')"
          @click="locateSource"
        >
          <LocateFixed />
        </button>
        <button
          v-if="sessions.active"
          class="icon"
          :class="{ on: sessions.active.protected }"
          :aria-label="sessions.active.protected ? uiText('解除标签保护') : uiText('保护当前标签')"
          :aria-pressed="!!sessions.active.protected"
          :title="
            sessions.active.protected
              ? uiText('解除当前标签的关闭保护')
              : uiText('保护当前标签，防止误关')
          "
          @click="sessions.active.protected = !sessions.active.protected"
        >
          <LockKeyhole v-if="sessions.active.protected" />
          <LockKeyholeOpen v-else />
        </button>
        <button
          class="icon"
          :title="uiText('命令历史管理  ') + hint('history')"
          :aria-label="uiText('命令历史管理')"
          :disabled="!sessions.active || !!sessions.active?.fileManager"
          @click="openHistory"
        >
          <History />
        </button>
        <button
          class="icon"
          :aria-label="uiText('终端设置')"
          :title="uiText('终端设置  ') + hint('settings')"
          :disabled="!settingsReady || !ready"
          @click="showPreferences = true"
        >
          <Settings2 />
        </button>
        <button
          class="icon"
          :class="{ on: assistantOpen }"
          :aria-label="uiText('AI 助手')"
          :aria-pressed="assistantOpen"
          :title="uiText('AI 助手') + ' · ' + hint('assistant')"
          @click="toggleWorkspaceAssistant"
        >
          <Sparkles />
        </button>
        <button
          class="icon"
          :title="uiText('稳定性诊断')"
          :aria-label="uiText('稳定性诊断')"
          @click="healthOpen = true"
        >
          <Gauge />
        </button>
        <button
          v-if="desktopStatus.trayEnabled"
          class="icon"
          :aria-label="uiText('收起到托盘')"
          :title="uiText('收起到系统托盘，保持会话')"
          @click="hideToTray"
        >
          <Minimize2 />
        </button>
        <button
          v-if="!side && externalRows.length"
          class="icon on"
          :title="uiText('外部编辑') + ' · ' + externalRows.length"
          :aria-label="uiText('外部编辑')"
          @click="showExternalEdits = true"
        >
          <Pencil />
        </button>
        <button
          v-if="releaseAvailable && !side"
          class="icon on"
          :title="uiText('可用新版本 ') + releaseAvailable"
          :aria-label="uiText('可用新版本 ') + releaseAvailable"
          @click="openReleaseCenter"
        >
          <ArrowUpCircle />
        </button>
        <label class="shell-select">
          <SquareTerminal :size="16" />
          <select
            :aria-label="uiText('本地终端')"
            :title="uiText('启动本地终端')"
            @change="openLocal"
          >
            <option value="" disabled selected>{{ uiText('本地终端') }}</option>
            <option v-for="(name, key) in shells" :key="key" :value="key">{{ name }}</option>
          </select>
          <ChevronDown :size="13" />
        </label>
        <button
          class="icon"
          :aria-label="uiText('新建回显标签')"
          :title="uiText('新建本地回显标签')"
          @click="sessions.open()"
        >
          <Plus />
        </button>
      </header>
      <div v-if="sessions.active" class="tools">
        <i class="dot" :class="sessions.active.dormant ? 'idle' : sessions.active.phase"></i>
        <span>
          {{
            sessions.active.target.type === 'echo' && !sessions.active.dormant
              ? uiText('本地回显')
              : uiMessage(tabStatus(sessions.active))
          }}
        </span>
        <small
          v-if="sessions.active.phase === 'offline'"
          class="muted retry-hint"
          :title="uiText('在终端中按 Enter 尝试连接')"
        >
          {{ uiText('Enter 重连') }}
        </small>
        <span v-if="sessions.active.target.type === 'local'" class="muted">
          {{ uiText('本机 ·') }} {{ displayTabName(sessions.active) }}
        </span>
        <span
          v-if="sessions.active.target.type === 'ssh'"
          class="muted truncate"
          :title="routeTitle(sessions.active)"
        >
          {{ uiMessage(tabAddress(sessions.active)) }}{{ routeLabel(sessions.active) }}
        </span>
        <Environment
          v-if="sessions.active.target.type === 'ssh'"
          :profile="sessions.active.target.profile"
        />
        <strong
          v-if="isReadOnly(sessions.active.target)"
          class="text-amber-300"
          :title="uiText('当前 SSH 连接仅允许浏览与下载')"
        >
          {{ uiText('只读保护') }}
        </strong>
        <span class="muted">{{ uiMessage(sessions.active.reason) }}</span>
        <span v-if="sessions.active.recovery" class="muted recovery-status" role="status">
          {{ uiMessage(recoveryLabel(sessions.active.recovery, now)) }}
        </span>
        <button
          v-if="
            sessions.active.phase === 'offline' &&
            ['scheduled', 'waiting-network'].includes(sessions.active.recovery?.state || '')
          "
          class="icon"
          :title="uiText('暂停此标签的自动重连')"
          :aria-label="uiText('暂停自动重连')"
          @click="reconnectQueue.pause(sessions.activeId)"
        >
          <Pause />
        </button>
        <button
          v-else-if="
            sessions.active.phase === 'offline' &&
            sessions.active.recovery?.state === 'paused' &&
            preferences.autoReconnect
          "
          class="icon"
          :title="uiText('恢复此标签的自动重连')"
          :aria-label="uiText('恢复自动重连')"
          @click="reconnectQueue.resume(sessions.activeId)"
        >
          <Play />
        </button>
        <div class="grow"></div>
        <button
          v-if="toolVisible('integration') && sessions.active.target.type !== 'echo'"
          class="icon"
          :class="{ on: sessions.active.shellReady }"
          :title="uiText('可选 Shell 集成 · 命令块与退出码')"
          :aria-label="uiText('Shell 集成')"
          :disabled="sessions.active.phase !== 'online'"
          @click="current()?.integration()"
        >
          <SquareTerminal />
        </button>
        <button
          v-if="toolVisible('blocks') && (sessions.active.shellReady || sessions.active.lastResult)"
          class="icon"
          :title="uiText('命令块')"
          :aria-label="uiText('查看命令块')"
          @click="current()?.showBlocks()"
        >
          <ListTree />
        </button>
        <button
          v-if="toolVisible('tunnel') && sessions.active.target.type === 'ssh'"
          class="icon"
          :disabled="sessions.active.phase !== 'online'"
          :class="{
            on: sessions.active.tunnels?.length || sessions.active.forward,
            'text-amber-300': sessions.active.tunnelRecovery?.failures.length,
          }"
          :aria-label="uiText('SSH 隧道')"
          :title="
            sessions.active.tunnelRecovery?.running
              ? uiText('隧道恢复中')
              : sessions.active.tunnelRecovery?.failures.length
                ? uiText('部分隧道恢复失败，请打开 SSH 隧道查看')
                : sessions.active.tunnels?.length
                  ? uiText('SSH 隧道') +
                    ' · ' +
                    sessions.active.tunnels.length +
                    ' ' +
                    uiText('正在监听')
                  : uiText('SSH 隧道 · 本地、远程、动态转发')
          "
          @click="tunnelId = sessions.active.connectionId"
        >
          <Cable />
        </button>
        <button
          v-if="toolVisible('monitor') && sessions.active.target.type === 'ssh'"
          :disabled="sessions.active.phase !== 'online'"
          class="icon"
          :class="{ on: monitorId === sessions.active.connectionId }"
          :aria-label="uiText('系统监控')"
          :title="uiText('Linux 系统监控 · 每 3 秒读取 CPU、内存、磁盘和网络')"
          @click="
            monitorId =
              monitorId === sessions.active.connectionId ? '' : sessions.active.connectionId
          "
        >
          <Activity />
        </button>
        <button
          v-if="toolVisible('highlight')"
          class="icon"
          :class="{ on: sessions.active.highlight }"
          :title="uiText('日志高亮 · 错误、警告、成功')"
          :aria-label="uiText('日志高亮')"
          :aria-pressed="!!sessions.active.highlight"
          @click="sessions.active.highlight = !sessions.active.highlight"
        >
          <Highlighter />
        </button>
        <button
          v-if="toolVisible('output')"
          class="icon"
          :class="{ on: sessions.active.outputView }"
          :disabled="sessions.active.dormant || sessions.active.masked"
          :title="uiText('终端输出视图 · JSON 美化与命令折叠')"
          :aria-label="uiText('终端输出视图')"
          :aria-pressed="!!sessions.active.outputView"
          @click="current()?.toggleOutput()"
        >
          <Braces />
        </button>
        <button
          v-if="toolVisible('privacy') && !sessions.active.dormant"
          class="icon"
          :class="{ on: sessions.active.masked }"
          :aria-label="sessions.active.masked ? uiText('显示终端内容') : uiText('遮罩终端内容')"
          :aria-pressed="!!sessions.active.masked"
          :title="sessions.active.masked ? uiText('显示终端内容') : uiText('遮罩终端内容')"
          @click="sessions.active.masked = !sessions.active.masked"
        >
          <Eye v-if="sessions.active.masked" />
          <EyeOff v-else />
        </button>
        <button
          v-if="toolVisible('composer')"
          class="icon"
          :class="{ on: composing }"
          :title="uiText('命令栏 · 同步输入  ') + hint('compose')"
          :aria-label="uiText('命令栏')"
          @click="composing = !composing"
        >
          <Keyboard />
        </button>
        <button
          v-if="toolVisible('quickCommands')"
          class="icon"
          :class="{ on: snippetsDocked || snippetsDialog }"
          :aria-label="uiText('快捷命令面板')"
          :title="uiText('独立打开快捷命令')"
          @click="openSnippets"
        >
          <Bookmark />
        </button>
        <button
          v-if="toolVisible('vertical')"
          class="icon"
          :class="{ on: split && axis === 'vertical' }"
          :title="uiText('垂直分屏 · 左右布局')"
          :aria-label="uiText('垂直分屏')"
          @click="arrange('vertical')"
        >
          <Columns2 />
        </button>
        <button
          v-if="toolVisible('horizontal')"
          class="icon"
          :class="{ on: split && axis === 'horizontal' }"
          :title="uiText('水平分屏 · 上下布局')"
          :aria-label="uiText('水平分屏')"
          @click="arrange('horizontal')"
        >
          <Rows2 />
        </button>
        <button
          v-if="toolVisible('customSplit')"
          class="icon"
          :title="uiText('选择 2 至 4 个标签')"
          :aria-label="uiText('自定义分屏')"
          @click="customSplit = true"
        >
          <PanelsLeftBottom />
        </button>
        <button
          v-if="toolVisible('grid')"
          class="icon"
          :title="uiText('四宫格 · 不足四项时补充本地回显')"
          :aria-label="uiText('四宫格')"
          @click="view.grid"
        >
          <LayoutGrid />
        </button>
        <button
          v-if="toolVisible('syncScroll') && divided"
          class="icon"
          :class="{ on: linked }"
          :aria-pressed="linked"
          :title="uiText('按滚动位置同步，输入保持独立')"
          :aria-label="uiText('同步滚动')"
          @click="linked = !linked"
        >
          <Link2 />
        </button>
        <button
          v-if="toolVisible('fullscreen')"
          class="icon"
          :title="uiText('全屏 F11')"
          :aria-label="uiText('全屏')"
          @click="toggleFullscreen"
        >
          <Fullscreen />
        </button>
        <button
          v-if="split"
          class="icon"
          :title="zoomed ? uiText('还原分屏') : uiText('放大当前分屏')"
          :aria-label="zoomed ? uiText('还原分屏') : uiText('放大当前分屏')"
          @click="zoomPane"
        >
          <Shrink v-if="zoomed" />
          <Expand v-else />
        </button>
        <button
          v-if="split"
          class="icon"
          :title="uiText('退出分屏')"
          :aria-label="uiText('退出分屏')"
          @click="exit"
        >
          <Maximize2 />
        </button>
        <span class="rule"></span>
        <button
          v-if="toolVisible('files') && sessions.active.target.type === 'ssh'"
          :disabled="sessions.active.phase !== 'online'"
          class="icon"
          :title="uiText('远程文件')"
          :aria-label="uiText('远程文件')"
          @click="toggleFiles(sessions.active)"
        >
          <FolderOpen />
        </button>
        <button
          v-if="toolVisible('reconnect')"
          class="icon"
          :title="uiText('重新连接')"
          :aria-label="uiText('重新连接')"
          :disabled="sessions.active.phase === 'closing'"
          @click="reconnect(sessions.active)"
        >
          <RotateCcw />
        </button>
        <button
          v-if="toolVisible('search')"
          class="icon"
          :aria-label="uiText('查找内容')"
          :title="uiText('查找内容  ') + hint('search')"
          @click="toggleSearch"
        >
          <Search />
        </button>
        <button
          v-if="toolVisible('clear')"
          class="icon"
          :aria-label="uiText('清除滚动历史')"
          :title="uiText('清除滚动历史')"
          @click="current()?.clear()"
        >
          <Eraser />
        </button>
        <div class="rule"></div>
        <button
          v-if="toolVisible('font')"
          class="icon"
          :aria-label="uiText('缩小字号')"
          @click="fontSize = Math.max(11, fontSize - 1)"
        >
          <Minus />
        </button>
        <button
          v-if="toolVisible('font')"
          class="size"
          :title="uiText('重置字号')"
          @click="fontSize = 15"
        >
          {{ fontSize }}
        </button>
        <button
          v-if="toolVisible('font')"
          class="icon"
          :aria-label="uiText('放大字号')"
          @click="fontSize = Math.min(26, fontSize + 1)"
        >
          <Plus />
        </button>
      </div>
      <Metrics
        v-if="
          sessions.active &&
          sessions.active.phase === 'online' &&
          monitorId === sessions.active.connectionId
        "
        :key="monitorId"
        :id="{ tabId: sessions.active.tabId, connectionId: monitorId }"
        @close="monitorId = ''"
      />
      <div
        ref="workArea"
        class="workspace dock-grid"
        :style="{
          gridTemplateColumns:
            displayLayout.sizes.left + 'px minmax(0, 1fr) ' + displayLayout.sizes.right + 'px',
          gridTemplateRows: 'minmax(0, 1fr) ' + displayLayout.sizes.bottom + 'px',
        }"
      >
        <div
          class="terminal-area"
          :inert="!!sessions.active?.fileManager"
          :class="divided ? ['divided', axis] : []"
          :style="{ '--ratio': ratio + '%', '--secondary': secondary + '%' }"
        >
          <div
            v-for="tab in sessions.tabs.filter((t) => t.dormant)"
            :key="tab.tabId"
            :id="'pane-' + tab.tabId"
            tabindex="-1"
            v-show="displayed(tab)"
            :style="divided ? view.cell(tab.tabId) : undefined"
            class="pane dormant"
            :class="{
              first: slots[0] === tab.tabId,
              second: slots[1] === tab.tabId,
              selected: sessions.activeId === tab.tabId,
            }"
            @pointerdown.capture="sessions.activeId = tab.tabId"
          >
            <Monitor :size="24" />
            <b>{{ displayTabName(tab) }}</b>
            <Environment v-if="tab.target.type === 'ssh'" :profile="tab.target.profile" />
            <span v-if="tab.target.type === 'ssh'">
              {{ tab.target.profile.user }}@{{ tab.target.profile.host }}:{{
                tab.target.profile.port
              }}
            </span>
            <small>{{ uiText('已恢复布局 · 尚未连接') }}</small>
            <small>{{ uiText('按 Enter 尝试连接') }}</small>
            <button class="primary" @click="reconnect(tab)">
              {{ tab.target.type === 'ssh' ? uiText('连接会话') : uiText('启动终端') }}
            </button>
          </div>
          <Pane
            v-for="tab in sessions.tabs.filter((t) => !t.dormant)"
            :key="tab.connectionId"
            :id="'pane-' + tab.tabId"
            v-show="displayed(tab)"
            :style="divided ? view.cell(tab.tabId) : undefined"
            :visible="displayed(tab)"
            :split="divided"
            :index="sessions.tabs.indexOf(tab) + 1"
            :class="{
              first: slots[0] === tab.tabId,
              second: slots[1] === tab.tabId,
              selected: sessions.activeId === tab.tabId,
            }"
            @pointerdown.capture="sessions.activeId = tab.tabId"
            @focusin="sessions.activeId = tab.tabId"
            :ref="bindGeneration(panes, tab.connectionId)"
            :tab="tab"
            :active="tab.tabId === sessions.activeId"
            :font-size="fontSize"
            :preferences="preferences"
            :accelerate="accelerated"
            @fallback="accelerated = false"
            :inert="
              Boolean(
                paste ||
                editing ||
                removing ||
                documentOpen ||
                tunnelId === sessions.active?.connectionId,
              )
            "
            @notify="toast"
            @reconnect="reconnect(tab)"
            @connection-state="
              (generation, phase, retry) => connectionState(tab, generation, phase, retry)
            "
            @paste="preview(tab, $event)"
            @search="toggleSearch"
            @scroll-ratio="syncScroll"
            @matches="findStatus = $event"
            @fill="fillCommand"
            @analyze="
              openWorkspaceAssistant($event, { tabId: tab.tabId, connectionId: tab.connectionId })
            "
            @locate="locateLink(tab, $event)"
          />
          <div
            v-if="divided"
            class="divider"
            role="separator"
            :aria-label="uiText('调整分屏比例')"
            :aria-orientation="axis"
            tabindex="0"
            @pointerdown="($event.currentTarget as HTMLElement).setPointerCapture($event.pointerId)"
            @pointermove="drag"
            @dblclick="ratio = 50"
            @keydown.up.prevent="ratio = Math.max(25, ratio - 5)"
            @keydown.down.prevent="ratio = Math.min(75, ratio + 5)"
            @keydown.left.prevent="ratio = Math.max(25, ratio - 5)"
            @keydown.right.prevent="ratio = Math.min(75, ratio + 5)"
          ></div>
          <div
            v-if="divided && slots.length >= 3"
            class="cross-divider"
            :class="{ partial: slots.length === 3 }"
            role="separator"
            :aria-label="uiText('调整副分屏比例')"
            :aria-orientation="axis === 'vertical' ? 'horizontal' : 'vertical'"
            tabindex="0"
            @pointerdown="($event.currentTarget as HTMLElement).setPointerCapture($event.pointerId)"
            @pointermove="drag"
            @dblclick="secondary = 50"
            @keydown.up.prevent="secondary = Math.max(25, secondary - 5)"
            @keydown.down.prevent="secondary = Math.min(75, secondary + 5)"
            @keydown.left.prevent="secondary = Math.max(25, secondary - 5)"
            @keydown.right.prevent="secondary = Math.min(75, secondary + 5)"
          ></div>
          <div v-if="paste" class="veil" @keydown.esc.stop.prevent="approve(false)">
            <div class="panel">
              <h2>
                {{
                  /[\r\n]/.test(paste.text)
                    ? uiText('确认多行粘贴')
                    : /[\x00-\x1f\x7f]/.test(paste.text)
                      ? uiText('确认控制字符粘贴')
                      : uiText('确认生产环境粘贴')
                }}
              </h2>
              <div class="endpoint">
                {{ uiText('目标 ·') }} {{ paste.name }}
                <Environment
                  v-if="sessions.active?.target.type === 'ssh'"
                  :profile="sessions.active.target.profile"
                />
              </div>
              <div v-if="sessions.active?.target.type === 'ssh'" class="endpoint">
                {{ sessions.active.target.profile.user }}@{{
                  sessions.active.target.profile.host
                }}:{{ sessions.active.target.profile.port }}
              </div>
              <pre class="detail"
                >{{ paste.text.slice(0, 4096)
                }}{{ paste.text.length > 4096 ? uiText('…（预览已截断）') : '' }}</pre>
              <p>
                {{ uiText('共') }} {{ paste.text.length }}
                {{ uiText('个字符。换行或控制字符可能立即执行命令。') }}
              </p>
              <div class="actions">
                <button ref="cancelPaste" class="ghost" @click="approve(false)">
                  {{ uiText('取消') }}
                </button>
                <button
                  ref="confirmPaste"
                  class="primary"
                  @keydown.enter.stop.prevent
                  @keyup.enter.stop.prevent="approve(true)"
                  @click="approve(true)"
                >
                  {{ uiText('确认粘贴') }}
                </button>
              </div>
            </div>
          </div>
          <div class="empty" v-if="!sessions.active">
            <img src="../src-tauri/icons/mark.svg" width="52" alt="" />
            <b>TideTerm</b>
            <button class="primary" @click="sessions.open()">
              <Plus :size="16" />
              {{ uiText('打开本地回显') }}
            </button>
          </div>
          <div v-if="searching" class="search-box">
            <input
              ref="findBox"
              v-model="query"
              :placeholder="uiText('查找终端内容')"
              :aria-label="uiText('查找终端内容')"
              maxlength="512"
              @keydown.enter="!$event.isComposing && find($event.shiftKey)"
            />
            <button
              v-for="[key, label, name] in findFlags"
              :key="key"
              :aria-label="name"
              :title="name"
              :aria-pressed="findOptions[key]"
              class="flag"
              @click="flipFlag(key)"
            >
              {{ uiMessage(label) }}
            </button>
            <button
              class="flag"
              :aria-label="uiText('跨标签查找')"
              :aria-pressed="!!allResults"
              :title="uiText('查找全部标签的普通缓冲区，再次点击取消')"
              :disabled="!query"
              @click="searchTabs"
            >
              {{ uiText('全部标签') }}
            </button>
            <div v-if="allResults" class="found-tabs">
              <p v-if="searchError" role="alert">{{ uiMessage(searchError) }}</p>
              <p v-else>
                {{ scanning ? uiText('正在查找…') : allResults.length + uiText(' 个匹配标签') }}
                {{ uiText('· 普通终端文本') }}
              </p>
              <button
                v-for="match in allResults"
                :key="match.connection"
                @click="jumpMatch(match.tab, match.connection)"
              >
                {{ match.label }}
              </button>
            </div>
            <span role="status" :aria-label="uiText('查找结果')" v-if="findStatus">
              {{ uiMessage(findStatus) }}
            </span>
            <button class="icon" :title="uiText('上一项')" @click="find(true)">
              <ChevronUp />
            </button>
            <button class="icon" :title="uiText('下一项')" @click="find()"><ChevronDown /></button>
            <button class="icon" :title="uiText('关闭查找')" @click="toggleSearch"><X /></button>
          </div>
        </div>
        <DockFrame
          v-if="historyDocked"
          v-bind="dockProperties('history')"
          :inert="!!sessions.active?.fileManager"
          @select="focusDock"
          @dock="changeDockSide"
          @preview="previewSize"
          @commit="commitSize"
          @cancel="cancelSize"
        >
          <HistoryCenter
            v-if="sessions.active"
            :key="sessions.active.connectionId"
            docked
            @close="closeHistory"
            @fill="fillCommand"
          />
          <div v-else class="dock-empty">
            {{ uiText('打开终端标签后查看命令历史。') }}
            <button class="ghost" @click="closeHistory">{{ uiText('关闭') }}</button>
          </div>
        </DockFrame>
        <DockFrame
          v-if="snippetsDocked"
          v-bind="dockProperties('snippets')"
          :inert="!!sessions.active?.fileManager"
          @select="focusDock"
          @dock="changeDockSide"
          @preview="previewSize"
          @commit="commitSize"
          @cancel="cancelSize"
        >
          <Snippets
            docked
            :context="sessions.active?.connectionId"
            :items="snippetItems"
            :draft="composer?.draft || ''"
            :refresh="refreshSnippets"
            @close="closeSnippets"
            @insert="fillCommand"
            @preview="previewSnippet"
          />
        </DockFrame>
        <DockFrame
          v-if="assistantOpen"
          v-bind="dockProperties('assistant')"
          :floating="assistantFloating"
          :visible="assistantFloating || dockProperties('assistant').visible"
          :members="assistantFloating ? ['assistant'] : dockProperties('assistant').members"
          @select="focusDock"
          @dock="changeDockSide"
          @preview="previewSize"
          @commit="commitSize"
          @cancel="cancelSize"
        >
          <Assistant
            docked
            :draft="workspaceAssistantDraft"
            :draft-version="workspaceAssistantVersion"
            :draft-id="workspaceAssistantTarget"
            @attach="attachAssistant"
            @close="closeWorkspaceAssistant"
          />
        </DockFrame>
        <template v-for="t in sessions.tabs" :key="t.connectionId">
          <DockFrame
            v-if="filePanels.has(t.tabId) && t.phase === 'online'"
            v-bind="dockProperties('files')"
            :full="!!t.fileManager"
            :visible="
              t.tabId === sessions.activeId && (!!t.fileManager || dockProperties('files').visible)
            "
            @select="focusDock"
            @dock="changeDockSide"
            @preview="previewSize"
            @commit="commitSize"
            @cancel="cancelSize"
          >
            <Files
              :tab="t"
              :active="
                t.tabId === sessions.activeId &&
                (!!t.fileManager || dockProperties('files').visible)
              "
              :report="report"
              :ref="bindGeneration(filesByConnection, t.connectionId)"
              :saved-file="savedFile"
              :preferences="preferences"
              :default-dual="workspaceState.filesDual"
              :default-expanded="workspaceState.filesExpanded"
              :local-directory="workspaceState.filesLocalDirectory"
              :remote-hidden="workspaceState.filesRemoteHidden"
              :local-hidden="workspaceState.filesLocalHidden"
              :remote-view="workspaceState.filesRemoteView"
              :local-view="workspaceState.filesLocalView"
              :external-edits="externalRows"
              @file-mode="workspace.change({ op: 'fileMode', dual: $event })"
              @file-expanded="workspace.change({ op: 'fileExpanded', expanded: $event })"
              @local-directory="workspace.change({ op: 'localDirectory', path: $event })"
              @hidden-items="(local, shown) => workspace.change({ op: 'fileHidden', local, shown })"
              @file-view="(local, view) => workspace.change({ op: 'fileView', local, ...view })"
              @file-width="
                (local, column, width) =>
                  workspace.change({ op: 'fileWidth', local, column, width })
              "
              @external-center="showExternalEdits = true"
              @terminal="t === sessions.active && panes.get(t.connectionId)?.paste($event)"
              @edit="openDocument"
              @notify="toast"
              @close="toggleFiles(t)"
            />
          </DockFrame>
        </template>
      </div>
      <HistoryCenter
        v-if="historyOpen && sessions.active"
        @close="closeHistory"
        @fill="fillCommand"
        @dock="changeDockSide('history', $event)"
      />
      <Snippets
        v-if="snippetsDialog"
        :items="snippetItems"
        :context="sessions.active?.connectionId"
        :draft="composer?.draft || ''"
        :refresh="refreshSnippets"
        @close="closeSnippets"
        @insert="fillCommand"
        @preview="previewSnippet"
        @dock="changeDockSide('snippets', $event)"
      />
      <Composer
        ref="composer"
        v-if="composing && sessions.active"
        :dispatch="dispatch"
        :library-open="snippetsDialog"
        @snippets="openSnippets"
        @close="composing = false"
        @notify="toast"
      />
      <footer>
        <button style="color: #ffc178" v-if="isolated" @click="healthOpen = true">
          {{ uiText('原库检查失败 · 当前为隔离库 · 配置恢复') }}
        </button>
        <template v-if="recovery.windows.value.length">
          <button
            style="color: #ffcf80"
            :disabled="recovery.busy.value"
            :aria-label="uiText('恢复离线布局')"
            :title="uiText('追加上次异常退出窗口的离线标签，不会自动登录或执行命令')"
            @click="recovery.choose(true)"
          >
            {{ uiText('异常退出 · 恢复离线布局 (')
            }}{{ recovery.windows.value[0]?.layout.tabs.length }})
          </button>
          <button
            class="ghost"
            :disabled="recovery.busy.value"
            :aria-label="uiText('忽略异常退出布局')"
            @click="recovery.choose(false)"
          >
            {{ uiText('忽略') }}
          </button>
        </template>
        <template v-if="statusVisible('name')">
          <Monitor :size="14" />
          {{ (sessions.active ? displayTabName(sessions.active) : undefined) ?? uiText('未连接') }}
        </template>
        <span
          v-if="
            statusVisible('hints') &&
            sessions.active?.nativeReady &&
            preferences.autoComplete &&
            (preferences.suggestList || preferences.inlineHint)
          "
          class="native-status"
          :title="uiText('已识别普通 SSH 提示符，可直接输入。终端设置中可调整自动补全。')"
        >
          {{ uiText('自动提示') }}
        </span>
        <button
          v-if="
            statusVisible('hints') && (sessions.active?.shellReady || sessions.active?.lastResult)
          "
          class="shell-status"
          @click="current()?.showBlocks()"
        >
          {{ sessions.active.shellReady ? uiText('Shell 已集成') : uiText('命令块') }} ·
          {{ uiMessage(sessions.active.lastResult) || uiText('命令块') }}
        </button>
        <button
          v-if="
            statusVisible('latency') &&
            sessions.active?.target.type === 'ssh' &&
            sessions.active.phase === 'online'
          "
          :aria-label="uiText('检测连接')"
          @click="probe"
          :title="uiText('检测所有在线 SSH 连接，不会发送终端命令')"
        >
          {{
            offline
              ? uiText('网络不可用')
              : sessions.active.missed
                ? uiText('心跳超时')
                : sessions.active.ping == null
                  ? uiText('检测连接')
                  : sessions.active.ping + ' ms'
          }}
          {{ uiText('· 空闲') }}
          {{ Math.max(0, Math.floor((now - (sessions.active.activity || now)) / 1000)) }}s
        </button>
        <button
          v-if="sessions.active?.predictInput"
          class="predict-toggle"
          :title="uiText('带下划线的文字尚未收到服务器确认，点击关闭本次预测回显')"
          :aria-label="uiText('关闭预测回显')"
          @click="togglePrediction(sessions.active.connectionId)"
        >
          <template v-if="sessions.active.predictAuto">
            {{
              sessions.active.predicting ? uiText('自动预显中') : uiText('自动预显 · 等待高延迟')
            }}
            ×
          </template>
          <template v-else>{{ uiText('预显中 ×') }}</template>
        </button>
        <span class="grow"></span>
        <template v-if="sessions.active">
          <button
            v-if="statusVisible('renderer')"
            :disabled="preferences.opacity < 100"
            :aria-label="uiText('切换渲染模式')"
            :aria-pressed="accelerated"
            :title="
              preferences.opacity < 100
                ? uiText('透明背景使用 DOM 渲染')
                : uiText('切换默认渲染与 WebGL 加速')
            "
            @click="accelerated = !accelerated"
          >
            {{ sessions.active.renderer || 'DOM' }}
          </button>
          <button
            v-if="
              statusVisible('scroll') &&
              sessions.active.target.type === 'ssh' &&
              !sessions.active.temporary &&
              sessions.active.phase === 'online'
            "
            :aria-label="uiText('磁盘回滚')"
            :aria-pressed="!!sessions.active.rolling"
            @click="current()?.showScroll()"
          >
            {{ sessions.active.rolling ? uiText('● 正在记录') : uiText('磁盘回滚') }}
          </button>
          <button
            v-if="
              statusVisible('remoteHints') &&
              sessions.active.target.type === 'ssh' &&
              sessions.active.phase === 'online'
            "
            :aria-label="uiText('远程补全')"
            :aria-pressed="!!sessions.active.remoteHints"
            :title="uiText('为本次 SSH 连接选择远程补全来源')"
            @click="current()?.showRemote()"
          >
            {{ sessions.active.remoteHints ? uiText('● 远程补全') : uiText('远程补全') }}
          </button>
          <span v-if="statusVisible('size')" :aria-label="uiText('终端尺寸')">
            {{ sessions.active.cols }} × {{ sessions.active.rows }}
          </span>
          <span v-if="statusVisible('encoding')">UTF-8</span>
        </template>
      </footer>
    </main>
    <TabPreview v-if="previewTab && hoveredTab" :tab="previewTab" :anchor="hoveredTab.anchor" />
    <ContextMenu
      v-if="sessionMenu"
      :key="sessionMenu.profile.id"
      :label="uiText('会话右键菜单')"
      :target="sessionMenu.library ? '#library-menu-host' : undefined"
      :items="menuEntries"
      :x="sessionMenu.x"
      :y="sessionMenu.y"
      @select="profileAction"
      @close="sessionMenu = undefined"
    />
    <ContextMenu
      v-if="tabContext && tabContextTarget"
      :key="tabContext.id.tabId"
      :label="uiText('标签右键菜单')"
      :items="tabContextEntries"
      :x="tabContext.x"
      :y="tabContext.y"
      @select="tabContextAction"
      @close="tabContext = undefined"
    />
    <div class="veil" v-if="removing">
      <div class="panel">
        <h2>{{ uiText('删除会话') }}</h2>
        <p>
          {{ uiText('将') }} {{ removing.name }}（{{ removing.user }}@{{ removing.host }}:{{
            removing.port
          }}{{
            uiText('）移入回收站？已保存的凭据会删除，恢复后需要重新登录。已打开的连接不受影响。')
          }}
        </p>
        <div class="actions">
          <button class="ghost" @click="removing = undefined">{{ uiText('取消') }}</button>
          <NButton type="error" @click="remove">{{ uiText('确认删除') }}</NButton>
        </div>
      </div>
    </div>
    <CloseGuard
      v-if="closeRequest"
      :target="closeRequest"
      :editor="!!documentOpen"
      :external-editor="closingExternalEdit"
      :operations="center"
      :rememberable="rememberableClose"
      :busy="rememberingClose || maintenanceBusy"
      :maintenance="pendingMaintenance"
      @confirm="answerClose(true, $event)"
      @cancel="answerClose(false)"
    />
    <SplitDialog
      v-if="customSplit"
      :slots="slots"
      @cancel="customSplit = false"
      @apply="chooseSplit"
    />
    <TabActions
      v-if="tabMenu"
      :tab="tabMenu"
      :scope="tabMenuScope"
      :editor-connection="editorConnections"
      @dismiss="dismissMenu"
      @close-many="closeMany"
      @detach="detach"
    />
    <TransferCenter
      v-if="showTransfers"
      :tabs="sessions.tabs"
      :queue-for="queueFor"
      @locate="locateTransfer"
      @close="showTransfers = false"
    />
    <ExternalEditCenter
      v-if="showExternalEdits"
      :rows="externalRows"
      :editor="preferences.externalEditor"
      :finish="externalEdits.finish"
      :retry="externalEdits.retry"
      :reopen="externalEdits.reopen"
      :connections="externalConnections"
      :rebind="externalEdits.rebind"
      :compare="externalEdits.compare"
      :accept="externalEdits.accept"
      @locate="locateExternalEdit"
      @notify="toast"
      @close="showExternalEdits = false"
    />
    <div v-if="draftPrompt" class="veil" @keydown.esc.stop.prevent="draftPrompt = undefined">
      <section class="panel" role="dialog" :aria-label="uiText('恢复外部草稿')">
        <h2>{{ uiText('恢复外部草稿') }}</h2>
        <p class="endpoint">{{ draftPrompt.doc.label }}</p>
        <p class="break-all">{{ draftPrompt.doc.path }}</p>
        <p>
          {{
            uiText('已找到加密保存的本地草稿。恢复到本地编辑器后会核对远程版本，若有变化请先对比。')
          }}
        </p>
        <div class="actions">
          <button ref="draftCancel" class="ghost" @click="draftPrompt = undefined">
            {{ uiText('取消') }}
          </button>
          <button class="primary" @click="restoreExternalDraft">
            {{ uiText('恢复草稿并打开') }}
          </button>
        </div>
      </section>
    </div>
    <Health
      v-if="healthOpen"
      @restored="refreshRestored"
      :active="sessions.active"
      @predict="togglePrediction"
      @auto-predict="toggleAutoPrediction"
      :read="loadMetrics"
      :tabs="sessions.tabs"
      :events="delays"
      @close="healthOpen = false"
      @probe="probe"
    />
    <TabPicker v-if="picking" @select="nav.select" @cancel="picking = false" />
    <PreferencesDialog
      v-if="showPreferences"
      :model="preferences"
      :size="fontSize"
      :desktop="desktopStatus"
      :save="savePreferences"
      @close="closePreferences"
      @restore-dock="restoreDockLayout"
    />
    <Center
      v-if="center"
      :batch-start="centerBatch"
      :release-version="centerReleaseVersion"
      :monitor-start="centerMonitorStart"
      :assistant-start="centerAssistant"
      :save-monitor-settings="saveMonitorSettings"
      @close="closeCenter"
      @maintenance="requestMaintenance"
      @attach="attachMultiplexer"
      @dock-assistant="dockAssistant"
    />
    <RemoteEditor
      v-if="documentOpen"
      :doc="documentOpen"
      :editor="preferences.externalEditor"
      :auto-external="preferences.autoUploadExternalEdits"
      :open-automatic="openAutomaticEdit"
      :remember-editor="rememberExternalEditor"
      @saved="savedFile = uid()"
      @analyze="openAssistant"
      @close="documentOpen = undefined"
    />
    <Tunnel
      v-if="sessions.active?.phase === 'online' && tunnelId === sessions.active.connectionId"
      :key="tunnelId"
      :tab="sessions.active"
      @close="tunnelId = ''"
    />
    <Library
      v-if="library"
      @close="library = false"
      @edit="editFromManager"
      @connect="connectFromManager"
      @batch="(profiles) => startBatch(profiles, 'connect')"
      @context="(p, selected, x, y) => openProfileMenu(p, x, y, selected)"
    />
    <Editor v-if="editing" :initial="initial" @cancel="editing = false" @connect="connect" />
    <aside v-if="interrupted.length" class="transfer-alert" role="status">
      <div class="flex items-center justify-between">
        <b>{{ uiText('未完成的文件传输') }}</b>
        <button class="icon" :aria-label="uiText('关闭传输提醒')" @click="interrupted = []">
          <X />
        </button>
      </div>
      <p v-for="(line, i) in interrupted" :key="i">{{ line }}</p>
    </aside>
    <div v-if="notice" class="toast" role="status">{{ uiMessage(notice) }}</div>
  </div>
</template>
