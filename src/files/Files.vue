<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { displayTabName } from '../sessions/navigation'
import { computed, watch, onMounted, onBeforeUnmount, ref } from 'vue'
import { isReadOnly } from '../ipc'
import { isLocked } from '../stability/security'
import { copyText } from '../stability/clipboard'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { Upload, Columns2, FolderOpen, X, Files, Maximize2, Minimize2 } from 'lucide-vue-next'
import type { Tab } from '../sessions/store'
import type { Preferences } from '../terminal/preferences'
import { useDirectory, type Entry } from './browser'
import { pushPath, type FileColumnKey, type FileView, type FolderPrefs } from './listing'
import type { ExternalEdit } from './externalEdits'
import { quoted, acceptable } from './paths'
import RecoveryList from './RecoveryList.vue'
import SyncDialog from './SyncDialog.vue'
import FileSearch from './FileSearch.vue'
import FileAction from './FileAction.vue'
import FileBulk from './FileBulk.vue'
import LinkTarget from './LinkTarget.vue'
import './file-tools.css'
import DirectoryPane from './DirectoryPane.vue'

import { useTransfers, type Job, describe, MAX_JOBS } from './queue'
import { recognize } from '../terminal/links'
import { tabAddress } from '../sessions/navigation'
import BatchPreview from './BatchPreview.vue'
import TransferQueue from './TransferQueue.vue'
const props = defineProps<{
  tab: Tab
  active: boolean
  savedFile: string
  report: (text: string) => void
  preferences: Preferences
  defaultDual: boolean
  defaultExpanded: boolean
  localDirectory: string
  remoteHidden: boolean
  localHidden: boolean
  remoteView: FileView
  localView: FileView
  externalEdits: ExternalEdit[]
}>()
const emit = defineEmits<{
  edit: [
    doc: {
      hit?: { offset: number; matched: string; line: number }
      external?: boolean
      path: string
      label: string
      tabId: string
      connectionId: string
    },
  ]
  terminal: [text: string]
  close: []
  notify: [message: string]
  fileMode: [dual: boolean]
  fileExpanded: [expanded: boolean]
  localDirectory: [path: string]
  hiddenItems: [local: boolean, shown: boolean]
  fileView: [local: boolean, view: Partial<FileView>]
  fileWidth: [local: boolean, column: FileColumnKey | null, width: number | null]
  externalCenter: []
}>()
const id = { tabId: props.tab.tabId, connectionId: props.tab.connectionId }
const activeEdits = computed(() =>
  props.externalEdits.filter((row) => row.target.connectionId === id.connectionId),
)
const readOnly = computed(() => isReadOnly(props.tab.target))
const remote = useDirectory(id),
  local = useDirectory(),
  dual = ref(props.tab.fileLayoutDual ?? props.defaultDual),
  expanded = ref(props.tab.fileLayoutExpanded ?? props.defaultExpanded)
props.tab.fileLayoutDual = dual.value
props.tab.fileLayoutExpanded = expanded.value
const action = ref<{
  path: string
  create: boolean
  operation?: 'rename' | 'delete' | 'touch' | 'mkdir'
}>()
const bulkAction = ref<{ paths: string[]; operation: 'rename' | 'owner' }>()
const linkPath = ref('')
function openBulk(names: string[], operation: 'rename' | 'owner') {
  if (!currentTarget() || remote.state.busy || q.current) return
  if (readOnly.value) {
    emit('notify', '当前连接已启用只读保护')
    return
  }
  if (names.length > 100) {
    emit('notify', '单次最多选择 100 个文件项目。')
    return
  }
  const paths = names.map(remote.child)
  if (paths.length && paths.every(acceptable)) bulkAction.value = { paths, operation }
}
function doneBulk(message: string) {
  bulkAction.value = undefined
  void refresh()
  emit('notify', message)
}
function openLink(name: string) {
  if (currentTarget() && !remote.state.busy && acceptable(remote.child(name)))
    linkPath.value = remote.child(name)
}
async function loadLink(path: string, dir: boolean) {
  linkPath.value = ''
  if (!currentTarget() || !acceptable(path)) return
  await remote.load(dir ? path : path.slice(0, path.lastIndexOf('/')) || '/')
  if (!dir) emit('notify', '已定位链接目标所在目录。')
}
function openActions(name = '', operation?: 'rename' | 'delete' | 'touch' | 'mkdir') {
  if (!currentTarget() || remote.state.busy || q.current) return
  if (readOnly.value && (!name || operation)) {
    emit('notify', '当前连接已启用只读保护')
    return
  }
  const path = name ? dest(name) : remote.state.listing.path
  if (acceptable(path)) action.value = { path, create: !name, operation }
}
function relay(jobs: Job[]) {
  if (currentTarget() && q.enqueue(jobs)) action.value = undefined
  else emit('notify', q.message || '连接不可用')
}
function doneAction(message?: string) {
  action.value = undefined
  void refresh()
  emit('notify', message || '远程操作已完成')
}
const editing = ref<Job>()
const cd = ref(''),
  cdTarget = ref(''),
  cdBox = ref<HTMLDialogElement>()
async function copyPath(path: string) {
  try {
    await copyText(path)
    emit('notify', '路径已复制')
  } catch {
    emit('notify', '无法访问剪贴板')
  }
}
function showCd(path = remote.state.listing.path) {
  if (!currentTarget() || !acceptable(path)) return
  cdTarget.value = path
  cd.value = 'cd -- ' + quoted(path)
}
function submitCd() {
  if (
    !currentTarget() ||
    !cd.value ||
    !acceptable(cdTarget.value) ||
    cd.value !== 'cd -- ' + quoted(cdTarget.value)
  )
    return
  emit('terminal', cd.value)
  cd.value = ''
  cdTarget.value = ''
  dual.value = false
  expanded.value = false
}
const conflictBox = ref<HTMLDialogElement>()
const transferBox = ref<HTMLDialogElement>()
for (const dialog of [conflictBox, transferBox, cdBox]) {
  watch(
    [dialog, isLocked],
    ([box, locked]) => {
      if (!box) return
      if (locked && box.open) box.close()
      else if (!locked && !box.open) box.showModal()
    },
    { flush: 'post' },
  )
}
const preview = ref<{ upload: boolean; destination: string; jobs?: Job[]; error?: string }>()
const q = useTransfers(props.tab, id, props.report, async () => {
  await Promise.all([refresh(), local.load(local.state.listing.path)])
})
watch([dual, expanded], ([two, full]) => (props.tab.fileManager = two || full), {
  flush: 'sync',
  immediate: true,
})
function toggleDual() {
  dual.value = !dual.value
  props.tab.fileLayoutDual = dual.value
  emit('fileMode', dual.value)
}
function toggleExpanded() {
  expanded.value = !expanded.value
  props.tab.fileLayoutExpanded = expanded.value
  emit('fileExpanded', expanded.value)
}
watch(
  [dual, () => props.localDirectory],
  ([on, path]) => {
    const remembered = props.tab.fileLocalDirectory || path
    if (on && remembered && !local.state.listing.path && !local.state.busy)
      void local.load(remembered)
  },
  { immediate: true },
)
watch(
  () => local.state.listing.path,
  (path) => {
    if (path) {
      props.tab.fileLocalDirectory = path
      if (path !== props.localDirectory) emit('localDirectory', path)
    }
  },
)
const panel = ref<HTMLElement>()
let off: (() => void) | undefined,
  disposed = false
const dest = remote.child
const prefs = ref<FolderPrefs>({ history: [], favorites: [], follow: false })
const saved = props.tab.target.type === 'ssh' && !props.tab.temporary
let canSave = saved
let writing = Promise.resolve()
function persist() {
  if (!canSave) return
  const save = JSON.parse(JSON.stringify(prefs.value))
  writing = writing
    .then(async () => {
      await invoke('file_folders', { id, save })
    })
    .catch(() => {
      if (!disposed) emit('notify', '无法保存目录偏好')
    })
}
watch(
  () => remote.state.listing.path,
  (path) => {
    if (!path || disposed) return
    prefs.value.history = pushPath(prefs.value.history, path)
    persist()
  },
)
function toggleFollow() {
  prefs.value.follow = !prefs.value.follow
  persist()
  if (prefs.value.follow && !props.tab.cwd)
    emit('notify', '等待 Shell 工作目录报告，可在终端工具栏启用 Bash 集成')
}
let followTimer: ReturnType<typeof setTimeout> | undefined
function follow() {
  clearTimeout(followTimer)
  followTimer = setTimeout(() => {
    const path = props.tab.cwd
    if (
      path &&
      prefs.value.follow &&
      currentTarget() &&
      !cd.value &&
      !remote.state.busy &&
      path !== remote.state.listing.path &&
      !remote.state.checked.length &&
      !document.querySelector('dialog[open]')
    )
      void remote.load(path)
  }, 160)
}
watch(() => [props.tab.cwd, prefs.value.follow, props.active], follow)
function starFolder() {
  const { favorites } = prefs.value
  const path = remote.state.listing.path
  if (favorites.includes(path)) prefs.value.favorites = favorites.filter((p) => p !== path)
  else if (favorites.length < 40) favorites.unshift(path)
  else {
    emit('notify', '最多收藏 40 个目录')
    return
  }
  persist()
}
function goFolder(e: Event) {
  const el = e.target as HTMLSelectElement
  if (el.value) void remote.load(el.value)
  el.value = ''
}
async function startDirectory() {
  if (saved)
    try {
      prefs.value = await invoke<FolderPrefs>('file_folders', { id })
    } catch {
      canSave = false
      emit('notify', '目录记录不可用，本次仅在内存中浏览')
    }
  if (disposed) return
  const requested = (prefs.value.follow && props.tab.cwd) || prefs.value.history[0] || '.'
  await remote.load(requested)
  if (remote.state.error && requested !== '.') await remote.load('.')
}
async function refresh() {
  await remote.load(remote.state.listing.path || '.')
}
async function refreshEditedFile(path: string) {
  const directory = path.slice(0, path.lastIndexOf('/')) || '/'
  if (
    remote.state.listing.path === directory &&
    !disposed &&
    props.tab.connectionId === id.connectionId
  )
    await remote.load(directory)
}
watch(
  () => props.savedFile,
  () => {
    if (props.active) void refresh()
  },
)
const comparing = ref(false)
const searchRoot = ref('')
const logSearch = ref(false)
function openSearch(path: string, logs = false) {
  searchRoot.value = path
  logSearch.value = logs
}
function editFile(name: string, external = false) {
  if (currentTarget()) viewText(dest(name), undefined, external)
}
function fillPath(path: string) {
  if (currentTarget() && acceptable(path)) {
    emit('terminal', quoted(path))
    dual.value = false
    expanded.value = false
  }
}
watch(
  () => props.active,
  (on) => {
    if (!on) {
      action.value = undefined
      bulkAction.value = undefined
      linkPath.value = ''
      cd.value = ''
      cdTarget.value = ''
    }
  },
)
function viewText(
  path: string,
  hit?: { offset: number; matched: string; line: number },
  external = false,
) {
  searchRoot.value = ''
  const target = props.tab.target
  if (target.type !== 'ssh' || props.tab.connectionId !== id.connectionId || !props.active) return
  const p = target.profile
  emit('edit', { ...id, hit, external, label: p.user + '@' + p.host + ':' + p.port, path })
}
function begin(item?: Entry, local = '') {
  if (!props.active || editing.value || q.conflict || !remote.state.listing.path.startsWith('/'))
    return
  if (!item && readOnly.value) {
    emit('notify', '当前连接已启用只读保护')
    return
  }
  q.message = ''
  editing.value = {
    upload: !item,
    local,
    remote: dest(item?.name || local.split(/[\\/]/).pop() || ''),
  }
}
function setLocal(value: string) {
  const j = editing.value
  if (!j) return
  j.local = value
  if (j.upload) j.remote = dest(value.split(/[\\/]/).pop() || '')
}
async function pick() {
  const j = editing.value
  if (!j) return
  const picked = await invoke<string | null>('choose_file', {
    download: j.upload ? null : j.remote.split('/').pop(),
  })
  if (picked && editing.value === j) setLocal(picked)
}
function transfer() {
  const j = editing.value
  if (!props.active || disposed || !j?.local || !j.remote) return
  if (q.enqueue([j])) editing.value = undefined
  else emit('notify', q.message)
}
async function batch(upload: boolean, paths?: string[]) {
  if (disposed || !props.active || preview.value || editing.value || q.conflict) return
  if (upload && readOnly.value) {
    emit('notify', '当前连接已启用只读保护')
    return
  }
  const source = upload ? local : remote
  const target = upload ? remote : local
  if (source.state.busy || target.state.busy) return
  let destination = target.state.listing.path
  const sources = paths ?? source.state.checked.map((name) => source.child(name))
  if (!sources.length) return
  if (!upload && !dual.value) {
    try {
      const picked = await invoke<string | null>('choose_directory')
      if (!picked || !currentTarget()) return
      destination = picked
    } catch {
      emit('notify', '读取所选路径失败')
      return
    }
  }
  if (!destination) {
    emit('notify', upload ? '请先打开远程目录' : '请先选择本地下载目录')
    return
  }
  preview.value = { upload, destination }
  const ticket = preview.value
  try {
    const jobs = await invoke<Job[]>('transfer_plan', { id, upload, sources, destination })
    if (q.rows.length + jobs.length > MAX_JOBS)
      ticket.error = '队列容量不足，请清理已结束的任务记录或拆分选择。'
    else ticket.jobs = jobs
  } catch (e) {
    ticket.error = describe(String(e))
  }
}
async function chooseMany() {
  try {
    await batch(true, await invoke<string[]>('choose_uploads'))
  } catch {
    emit('notify', '读取所选路径失败')
  }
}
function acceptBatch() {
  const item = preview.value
  if (!props.active || !item?.jobs || item.error) return
  if (!q.enqueue(item.jobs)) {
    item.error = q.message
    return
  }
  const source = item.upload ? local : remote
  source.state.checked = []
  preview.value = undefined
}
let firstLoad: Promise<void> | undefined
function currentTarget() {
  return (
    !disposed &&
    props.active &&
    props.tab.phase === 'online' &&
    props.tab.connectionId === id.connectionId &&
    !editing.value &&
    !preview.value &&
    !q.conflict
  )
}
async function locate(path: string) {
  if (recognize(path)?.kind !== 'path' || !currentTarget()) return
  await firstLoad
  if (!currentTarget()) return
  if (remote.state.busy) {
    emit('notify', '远程目录正在刷新，请稍后再试')
    return
  }
  if (path === '/') {
    await remote.load('/')
    return
  }
  const split = path.lastIndexOf('/'),
    parent = path.slice(0, split) || '/',
    name = path.slice(split + 1)
  await remote.load(parent)
  if (!currentTarget() || remote.state.error) return
  const item = remote.state.listing.items.find((i) => i.name === name)
  if (!item || item.special) {
    emit('notify', '路径不存在或不是普通文件及目录')
    return
  }
  if (item.dir) {
    await remote.load(remote.child(item.name))
    return
  }
  remote.state.checked = [name]
  begin(item)
}
defineExpose({ locate, q, refreshEditedFile })
onMounted(async () => {
  firstLoad = startDirectory()
  off = await getCurrentWebview().onDragDropEvent((e) => {
    if (e.payload.type !== 'drop' || !props.active || !panel.value) return
    const r = panel.value.getBoundingClientRect()
    const x = e.payload.position.x / window.devicePixelRatio,
      y = e.payload.position.y / window.devicePixelRatio
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return
    void batch(true, e.payload.paths)
  })
  if (disposed) off()
})
onBeforeUnmount(() => {
  clearTimeout(followTimer)
  disposed = true
  off?.()
  props.tab.fileManager = false
})
</script>
<template>
  <aside class="files" ref="panel" :class="{ dual, expanded }">
    <header class="flex items-center">
      <FolderOpen :size="16" class="mr-2" />
      <b class="grow truncate">
        {{ dual ? uiText('文件传输 · ') + displayTabName(tab) : uiText('远程文件') }}
      </b>
      <button
        class="icon"
        :aria-label="uiText('批量上传')"
        :title="uiText('选择多个本地文件上传')"
        @click="chooseMany"
        :disabled="readOnly || !remote.state.listing.path || remote.state.busy"
      >
        <Files />
      </button>
      <button
        class="icon"
        :aria-label="uiText('上传文件')"
        :title="uiText('上传文件')"
        :disabled="readOnly || remote.state.busy || !remote.state.listing.path"
        @click="begin()"
      >
        <Upload />
      </button>
      <button
        v-if="!dual"
        class="icon"
        :class="{ on: expanded }"
        :aria-label="expanded ? uiText('还原文件面板') : uiText('放大文件面板')"
        :title="expanded ? uiText('还原文件面板') : uiText('放大文件面板')"
        @click="toggleExpanded"
      >
        <Minimize2 v-if="expanded" />
        <Maximize2 v-else />
      </button>
      <button
        class="icon"
        :class="{ on: dual }"
        :aria-pressed="dual"
        :aria-label="uiText('双栏文件管理')"
        :title="uiText('本地与远程双栏')"
        @click="toggleDual"
      >
        <Columns2 />
      </button>
      <button class="icon" :aria-label="uiText('关闭文件面板')" @click="emit('close')">
        <X />
      </button>
    </header>
    <div class="file-bar">
      <RecoveryList v-if="saved" :queue="q" :id="id" :label="uiMessage(tabAddress(tab))" />
      <button
        v-if="dual"
        :disabled="
          !local.state.listing.path ||
          !remote.state.listing.path ||
          local.state.busy ||
          remote.state.busy ||
          !!q.current ||
          !!q.pending
        "
        @click="readOnly ? emit('notify', '当前连接已启用只读保护') : (comparing = true)"
      >
        {{ uiText('目录同步') }}
      </button>
      <button
        :aria-label="uiText('收藏当前目录')"
        :disabled="!remote.state.listing.path"
        @click="starFolder"
        :aria-pressed="prefs.favorites.includes(remote.state.listing.path)"
        :title="uiText('收藏或取消收藏当前目录')"
      >
        {{ prefs.favorites.includes(remote.state.listing.path) ? '★' : '☆' }}
      </button>
      <select :aria-label="uiText('收藏和历史目录')" @change="goFolder">
        <option value="">{{ uiText('目录记录') }}</option>
        <optgroup :label="uiText('收藏')">
          <option v-for="v in prefs.favorites" :key="v" :value="v">{{ v }}</option>
        </optgroup>
        <optgroup :label="uiText('最近访问')">
          <option v-for="v in prefs.history" :key="v" :value="v">{{ v }}</option>
        </optgroup>
      </select>
      <button
        :disabled="!remote.state.listing.path || remote.state.busy"
        @click="openSearch(remote.state.listing.path)"
        :title="uiText('查找文件内容')"
      >
        {{ uiText('内容搜索') }}
      </button>
      <button
        :aria-label="uiText('新建远程项目')"
        :disabled="!remote.state.listing.path || !!q.current || remote.state.busy"
        @click="openActions()"
      >
        {{ uiText('＋ 新建') }}
      </button>
      <button
        :aria-label="uiText('跟随终端目录')"
        :aria-pressed="prefs.follow"
        :title="uiText('根据当前 SSH 的 OSC 7 工作目录报告更新')"
        @click="toggleFollow"
      >
        {{ uiText('跟随') }}
      </button>
      <button
        :aria-label="uiText('终端切换到此目录')"
        :title="uiText('预览切换目录命令')"
        @click="showCd()"
      >
        cd
      </button>
      <button :aria-label="uiText('复制远程目录')" @click="copyPath(remote.state.listing.path)">
        {{ uiText('复制') }}
      </button>
    </div>
    <dialog v-if="active && cd" ref="cdBox" class="file-dialog panel" @cancel.prevent="cd = ''">
      <h2>{{ uiText('切换终端目录') }}</h2>
      <p>
        {{ uiMessage(tabAddress(tab)) }}
        {{ tab.target.type === 'ssh' ? tab.target.profile.meta?.env : '' }}
      </p>
      <pre class="whitespace-pre-wrap break-all my-3">{{ cd }}</pre>
      <p>
        {{ uiText('仅填入当前终端，请先确认光标位于空闲的 Shell 提示符。核对后按 Enter 执行。') }}
      </p>
      <div class="actions">
        <button autofocus class="ghost" @click="cd = ''">{{ uiText('取消') }}</button>
        <button class="primary" @click="submitCd">{{ uiText('填入终端') }}</button>
      </div>
    </dialog>
    <SyncDialog
      v-if="comparing && active"
      :queue="q"
      :label="uiMessage(tabAddress(tab))"
      :id="id"
      :local="local.state.listing.path"
      :remote="remote.state.listing.path"
      @close="comparing = false"
      @changed="refresh"
    />
    <FileSearch
      v-if="active && searchRoot"
      :root="searchRoot"
      :label="uiMessage(tabAddress(tab))"
      :id="id"
      :logs="logSearch"
      @close="searchRoot = ''"
      @open="viewText"
    />
    <FileAction
      @relay="relay"
      v-if="active && action !== undefined"
      :tab="tab"
      :path="action.path"
      :create="action.create"
      :initial-operation="action.operation"
      @close="action = undefined"
      @done="doneAction"
    />
    <FileBulk
      v-if="active && bulkAction"
      :id="id"
      :paths="bulkAction.paths"
      :operation="bulkAction.operation"
      :label="tabAddress(tab)"
      @close="bulkAction = undefined"
      @done="doneBulk"
    />
    <LinkTarget
      v-if="active && linkPath"
      :id="id"
      :path="linkPath"
      :label="tabAddress(tab)"
      @close="linkPath = ''"
      @navigate="loadLink"
    />
    <div class="directories">
      <DirectoryPane
        v-if="dual"
        local
        :dual="dual"
        :browser="local"
        :active="active"
        :preferences="preferences"
        :show-hidden="localHidden"
        :view="localView"
        @hidden-items="emit('hiddenItems', true, $event)"
        @file-view="emit('fileView', true, $event)"
        @file-width="(column, width) => emit('fileWidth', true, column, width)"
        @copy="copyPath"
        @item-batch="batch(true, [local.child($event.name)])"
        @batch="(names) => batch(true, names?.map(local.child))"
        :running="!!q.current"
        @file="begin(undefined, local.child($event.name))"
      />
      <DirectoryPane
        :dual="dual"
        :browser="remote"
        :active="active"
        :preferences="preferences"
        :show-hidden="remoteHidden"
        :view="remoteView"
        :external-edits="activeEdits"
        @hidden-items="emit('hiddenItems', false, $event)"
        @file-view="emit('fileView', false, $event)"
        @file-width="(column, width) => emit('fileWidth', false, column, width)"
        @external-center="emit('externalCenter')"
        :connection="id.connectionId"
        @copy="copyPath"
        @cd="showCd"
        @terminal-path="fillPath"
        @item-batch="batch(false, [remote.child($event.name)])"
        @batch="(names) => batch(false, names?.map(remote.child))"
        :running="!!q.current"
        @file="begin($event)"
        @actions="openActions"
        @bulk="openBulk"
        @link="openLink"
        @log-search="openSearch($event, true)"
        @edit="editFile"
      />
    </div>
    <TransferQueue
      :q="q"
      :active="active"
      @copy="copyPath"
      @reveal="remote.load($event.slice(0, $event.lastIndexOf('/')) || '/')"
    />
    <p class="muted truncate py-2" role="status" :title="uiMessage(q.message)">
      {{
        uiMessage(q.message) ||
        (readOnly ? uiText('只读浏览 · 可下载文件') : uiText('拖入文件上传至当前目录'))
      }}
    </p>
    <BatchPreview
      v-if="preview && active"
      :plan="preview"
      :endpoint="tabAddress(tab)"
      @cancel="preview = undefined"
      @confirm="acceptBatch"
    />
    <Teleport to="#workspace-overlays" v-if="active && q.conflict && !editing && !preview">
      <dialog
        ref="conflictBox"
        class="panel file-dialog"
        :aria-label="uiText('文件冲突')"
        @cancel.prevent="q.answer(false)"
      >
        <h2>{{ uiText('目标文件已存在') }}</h2>
        <div class="endpoint" v-if="tab.target.type === 'ssh'">
          {{ tab.target.profile.user }}@{{ tab.target.profile.host }}:{{ tab.target.profile.port }}
        </div>
        <p class="break-all">{{ uiText('本地 ·') }} {{ q.conflict.job.local }}</p>
        <p class="break-all">{{ uiText('远程 ·') }} {{ q.conflict.job.remote }}</p>
        <p>
          {{ uiText('确认覆盖') }}{{ q.conflict.job.upload ? uiText('远程') : uiText('本地')
          }}{{ uiText('同名文件？取消只跳过此项。') }}
        </p>
        <div class="actions">
          <button autofocus class="ghost" @click="q.answer(false)">{{ uiText('取消') }}</button>
          <button class="primary" @click="q.answer(true)">{{ uiText('确认覆盖') }}</button>
        </div>
      </dialog>
    </Teleport>
    <Teleport to="#workspace-overlays" v-if="active && editing">
      <dialog
        ref="transferBox"
        class="file-dialog"
        :aria-label="uiText('传输路径')"
        @cancel.prevent="editing = undefined"
      >
        <form class="panel" @submit.prevent="transfer">
          <h2>
            {{ editing.upload ? uiText('上传文件') : uiText('下载文件') }}
          </h2>
          <div class="endpoint">
            {{ displayTabName(tab) }}
            <span v-if="tab.target.type === 'ssh'">
              · {{ tab.target.profile.user }}@{{ tab.target.profile.host }}:{{
                tab.target.profile.port
              }}
            </span>
          </div>
          <label>
            {{ uiText('本地路径') }}
            <div class="flex gap-2">
              <input
                required
                :value="editing.local"
                :placeholder="uiText('填写完整路径或点击选择')"
                @input="setLocal(($event.target as HTMLInputElement).value)"
              />
              <button class="icon" :title="uiText('选择本地文件')" type="button" @click="pick">
                <FolderOpen />
              </button>
            </div>
          </label>
          <label>
            {{ uiText('远程路径') }}
            <input v-model="editing.remote" required :readonly="!editing.upload" />
          </label>

          <div class="actions">
            <button type="button" class="ghost" @click="editing = undefined">
              {{ uiText('取消') }}
            </button>
            <button class="primary">
              {{
                q.current || q.state.paused
                  ? uiText('加入队列')
                  : editing.upload
                    ? uiText('开始上传')
                    : uiText('开始下载')
              }}
            </button>
          </div>
        </form>
      </dialog>
    </Teleport>
  </aside>
</template>
<style scoped>
.file-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  margin: 8px 0 2px;
}
.file-bar select,
.file-bar button {
  max-width: 132px;
  font-size: 12px;
  background: light-dark(#e9f0f6, #1c2b39);
  color: light-dark(#33485d, #bfd3e2);
  padding: 4px 7px;
  border-radius: 5px;
}
.file-bar button:hover,
.file-bar button[aria-pressed='true'] {
  background: light-dark(#e1f1ec, #164339);
  color: var(--mint);
}

.file-dialog {
  margin: auto;
  padding: 0;
  border: 0;
  color: light-dark(#225b83, #d3e0ee);
  border-radius: 12px;
  background: transparent;
}
.file-dialog.panel {
  background: light-dark(#f4f7fa, #161e29);
  padding: 22px 24px;
  border: 1px solid light-dark(#c7d4e1, #374355);
}
.file-dialog::backdrop {
  background: #030913bb;
}
.file-dialog .panel {
  width: min(435px, 89vw);
}

.files {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  border-left: 1px solid var(--line);
  background: var(--sub);
  display: flex;
  flex-direction: column;
  padding: 12px;
  font-size: 12px;
}
.files header {
  color: light-dark(#225b83, #d7e3f2);
  font-size: 13px;
}
.files p {
  max-height: 120px;
  overflow: auto;
}
.files.dual,
.files.expanded {
  position: absolute;
  inset: 0;
  z-index: 6;
  width: auto;
  height: auto;
  border: 0;
  padding: 12px 18px;
}
.directories {
  display: flex;
  min-height: 0;
  flex: 1;
  gap: 14px;
}
.dual .directories {
  border-block: 1px solid var(--line);
  margin-top: 10px;
  padding: 8px 0;
}
.dual .directory + .directory {
  border-left: 1px solid var(--line);
  padding-left: 14px;
}
</style>
