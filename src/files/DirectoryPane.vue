<script setup lang="ts">
import { uiText, uiMessage, uiAction } from '../i18n'
import { invoke } from '@tauri-apps/api/core'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { startDrag, endDrag, breadcrumbs, acceptable } from './paths'
import ContextMenu, { type MenuEntry } from '../workspace/ContextMenu.vue'
import type { Preferences } from '../terminal/preferences'
import {
  sorted,
  fileColumns,
  orderedFileColumns,
  columnSort,
  fileTypeLabel,
  fileTime,
  filePermissions,
  fileOwner,
  fileGroup,
  clampFileColumnWidth,
  maxFileColumnWidth,
  type FileColumn,
  type FileColumnKey,
  type FileView,
} from './listing'
import { editStatus, type ExternalEdit } from './externalEdits'
import FileKindIcon from './FileKindIcon.vue'
import {
  FilePenLine,
  Upload,
  Download,
  FolderOpen,
  ArrowUp,
  RefreshCw,
  Ellipsis,
  Monitor,
  Server,
  Table2,
  List,
  ChevronUp,
  ChevronDown,
  Columns3,
} from 'lucide-vue-next'
import { fmt, type Directory, type Entry } from './browser'
const props = defineProps<{
  connection?: string
  browser: Directory
  local?: boolean
  dual: boolean
  running: boolean
  active: boolean
  showHidden: boolean
  view: FileView
  externalEdits?: ExternalEdit[]
  preferences: Pick<
    Preferences,
    'directoryActivation' | 'fileActivation' | 'remoteFileAction' | 'localFileAction'
  >
}>()
const emit = defineEmits<{
  file: [entry: Entry]
  edit: [name: string, external?: boolean]
  batch: [names?: string[]]
  actions: [name: string, operation?: 'rename' | 'delete' | 'touch' | 'mkdir']
  bulk: [names: string[], operation: 'rename' | 'owner']
  link: [name: string]
  logSearch: [path: string]
  copy: [path: string]
  terminalPath: [path: string]
  cd: [path: string]
  itemBatch: [entry: Entry]
  hiddenItems: [shown: boolean]
  fileView: [view: Partial<FileView>]
  fileWidth: [column: FileColumnKey | null, width: number | null]
  externalCenter: []
}>()
const { state, child, load } = props.browser
const side = props.local ? '本地' : '远程'
const query = ref('')
const order = computed({ get: () => props.view.sort, set: (sort) => emit('fileView', { sort }) })
const table = ref<HTMLElement>()
const scrollBox = ref<HTMLElement>()
const scrollTop = ref(0)
const viewportHeight = ref(500)
const orderedColumns = computed(() => orderedFileColumns(props.view))
const visibleColumns = computed(() =>
  orderedColumns.value.filter((column) => !props.view.hiddenColumns?.includes(column.key)),
)
const columnsOpen = ref(false)
function setColumn(column: FileColumn, shown: boolean) {
  if (column.key === 'name') return
  const hidden = new Set(props.view.hiddenColumns ?? [])
  if (shown) hidden.delete(column.key)
  else hidden.add(column.key)
  emit('fileView', { hiddenColumns: [...hidden] })
}
function moveColumn(column: FileColumn, delta: number) {
  const order = orderedColumns.value.map((entry) => entry.key)
  const index = order.indexOf(column.key)
  const target = index + delta
  if (index <= 0 || target <= 0 || target >= order.length) return
  const previous = order[index]
  order[index] = order[target]
  order[target] = previous
  emit('fileView', { columns: order })
}
const previewWidth = ref<{ column: FileColumnKey; width: number }>()
let resizing:
  { column: FileColumn; pointer: number; startX: number; width: number; scale: number } | undefined
const selectedWidth = (column: FileColumn) =>
  previewWidth.value?.column === column.key
    ? previewWidth.value.width
    : props.view.widths?.[column.key]
const fileGrid = computed(() => {
  const columns = visibleColumns.value.map((column) => {
    const width = selectedWidth(column)
    if (width !== undefined) return `${width}px`
    if (column.key === 'name') return `minmax(${column.width}px, 1.5fr)`
    if (column.key === 'type') return `minmax(${column.width}px, 0.8fr)`
    return `${column.width}px`
  })
  const minWidth = visibleColumns.value.reduce(
    (total, column) => total + (selectedWidth(column) ?? column.width),
    90 + (props.dual ? 24 : 0),
  )
  return {
    '--file-columns': [...(props.dual ? ['24px'] : []), ...columns, '82px'].join(' '),
    minWidth: `${minWidth}px`,
  }
})
function startResize(column: FileColumn, event: PointerEvent) {
  if (event.button !== 0 || !props.active) return
  const handle = event.currentTarget as HTMLElement
  const cell = handle.parentElement!
  const width = cell.offsetWidth
  if (!width) return
  resizing = {
    column,
    pointer: event.pointerId,
    startX: event.clientX,
    width,
    scale: cell.getBoundingClientRect().width / width || 1,
  }
  handle.setPointerCapture(event.pointerId)
}
function moveResize(event: PointerEvent) {
  if (resizing?.pointer !== event.pointerId) return
  const delta = (event.clientX - resizing.startX) / resizing.scale
  if (!previewWidth.value && Math.abs(delta) < 2) return
  previewWidth.value = {
    column: resizing.column.key,
    width: clampFileColumnWidth(resizing.column, resizing.width + delta),
  }
}
function finishResize(event: PointerEvent, commit: boolean) {
  if (resizing?.pointer !== event.pointerId) return
  const preview = previewWidth.value
  resizing = undefined
  previewWidth.value = undefined
  if (commit && preview) emit('fileWidth', preview.column, preview.width)
}
function fontFor(element: HTMLElement) {
  const style = getComputedStyle(element)
  return `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
}
function fitColumn(column: FileColumn) {
  const root = table.value
  if (!root || !props.active) return
  const context = document.createElement('canvas').getContext('2d')
  const label = root.querySelector<HTMLElement>(
    `[role=columnheader][data-column=${column.key}] button span`,
  )
  if (!context || !label) return
  context.font = fontFor(label)
  let measured = context.measureText(label.textContent || '').width + 28
  const first = root.querySelector<HTMLElement>(
    column.key === 'name' ? '.file-name' : `.data-cell[data-column=${column.key}]`,
  )
  if (first) context.font = fontFor(first)
  for (const item of shown.value) {
    let width =
      context.measureText(columnText(item, column.key)).width + (column.key === 'name' ? 32 : 14)
    const status = column.key === 'name' ? editingFile(item) : undefined
    if (status) width += 6 + context.measureText(editStatus(status)).width
    measured = Math.max(measured, width)
    if (measured >= maxFileColumnWidth) break
  }
  emit('fileWidth', column.key, clampFileColumnWidth(column, Math.ceil(measured)))
}
function resizeKey(column: FileColumn, event: KeyboardEvent) {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'Enter', ' '].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  if (!props.active) return
  if (event.key === 'Home') emit('fileWidth', column.key, null)
  else if (event.key === 'Enter' || event.key === ' ') fitColumn(column)
  else {
    const width = (event.currentTarget as HTMLElement).parentElement!.offsetWidth
    const step = (event.shiftKey ? 24 : 8) * (event.key === 'ArrowLeft' ? -1 : 1)
    emit('fileWidth', column.key, clampFileColumnWidth(column, width + step))
  }
}
const editing = computed(() => new Map((props.externalEdits ?? []).map((row) => [row.path, row])))
const editingFile = (entry: Entry) => editing.value.get(child(entry.name))
function sortBy(column: FileColumn) {
  order.value = columnSort(order.value, column)
}
function sortDirection(column: FileColumn) {
  return order.value === column.asc
    ? 'ascending'
    : order.value === column.desc
      ? 'descending'
      : 'none'
}
const hidden = computed({
  get: () => props.showHidden,
  set: (shown: boolean) => emit('hiddenItems', shown),
})
const highlighted = ref('')
const anchor = ref('')
const crumbs = computed(() => breadcrumbs(state.listing.path, !!props.local))
const trail = ref<HTMLElement>()
const menu = ref<{ x: number; y: number; path: string; item?: Entry; selected?: string[] }>()
const shown = computed(() => sorted(state.listing.items, query.value, order.value, hidden.value))
const rowHeight = computed(() => (props.view.details ? 30 : 34))
const range = computed(() => {
  if (shown.value.length <= 350) return { start: 0, end: shown.value.length }
  const start = Math.max(0, Math.floor(scrollTop.value / rowHeight.value) - 10)
  const end = Math.min(
    shown.value.length,
    start + Math.ceil(viewportHeight.value / rowHeight.value) + 22,
  )
  return { start: Math.min(start, end), end }
})
const rendered = computed(() => shown.value.slice(range.value.start, range.value.end))
let observer: ResizeObserver | undefined
function readScroll() {
  if (!scrollBox.value) return
  scrollTop.value = scrollBox.value.scrollTop
  viewportHeight.value = scrollBox.value.clientHeight
}
watch(
  scrollBox,
  (element) => {
    observer?.disconnect()
    if (element) {
      observer = new ResizeObserver(readScroll)
      observer.observe(element)
      readScroll()
    }
  },
  { flush: 'post' },
)
onBeforeUnmount(() => observer?.disconnect())
function resetScroll() {
  if (scrollBox.value) scrollBox.value.scrollTop = 0
  scrollTop.value = 0
}
watch([query, order, hidden, () => props.view.details], resetScroll)
function columnText(item: Entry, column: FileColumnKey) {
  switch (column) {
    case 'name':
      return item.name
    case 'modified':
      return fileTime(item.modified)
    case 'type':
      return fileTypeLabel(item)
    case 'size':
      return item.sizeKnown === false ? '—' : fmt(item.size)
    case 'permissions':
      return filePermissions(item)
    case 'owner':
      return fileOwner(item) || '—'
    case 'group':
      return fileGroup(item) || '—'
  }
}
function columnTitle(item: Entry, column: FileColumnKey) {
  if (column === 'size' && item.sizeKnown !== false) return item.size + ' B'
  if (column === 'permissions' && item.permissions != null)
    return `${filePermissions(item)} · ${(item.permissions & 0o7777).toString(8).padStart(4, '0')}`
  return columnText(item, column)
}
watch(
  () => state.listing.path,
  async () => {
    query.value = ''
    highlighted.value = ''
    anchor.value = ''
    menu.value = undefined
    columnsOpen.value = false
    resetScroll()
    await nextTick()
    if (trail.value) trail.value.scrollLeft = trail.value.scrollWidth
  },
)
watch(
  () => [state.listing.items, state.busy, props.active],
  () => {
    menu.value = undefined
  },
)
watch([query, hidden], () => {
  const visible = new Set(shown.value.map((t) => t.name))
  state.checked = state.checked.filter((v) => visible.has(v))
})
const choices = computed(() => shown.value.filter((t) => !t.special).map((t) => t.name))
const checked = computed(() => new Set(state.checked))
const all = computed(() => !!choices.value.length && choices.value.length === state.checked.length)
function navigate(path: string) {
  if (props.active && !state.busy && path) void load(path)
}
async function choose() {
  if (!props.active || state.busy) return
  const path = await invoke<string | null>('choose_directory')
  if (path && props.active) await load(path)
}
function selectItem(item: Entry, event?: MouseEvent | KeyboardEvent, toggle = false) {
  highlighted.value = item.name
  if (item.special) return
  const additive = !!(event?.ctrlKey || event?.metaKey)
  const from = choices.value.indexOf(anchor.value)
  const to = choices.value.indexOf(item.name)
  if (event?.shiftKey && from >= 0 && to >= 0) {
    const range = choices.value.slice(Math.min(from, to), Math.max(from, to) + 1)
    state.checked = additive ? [...new Set([...state.checked, ...range])] : range
  } else if (additive || toggle) {
    state.checked = checked.value.has(item.name)
      ? state.checked.filter((name) => name !== item.name)
      : [...state.checked, item.name]
    anchor.value = item.name
  } else {
    state.checked = [item.name]
    anchor.value = item.name
  }
}
function checkItem(item: Entry, event: MouseEvent) {
  selectItem(item, event, true)
  // A Shift range may keep the clicked item selected after native activation.
  const input = event.currentTarget as HTMLInputElement
  input.checked = checked.value.has(item.name)
}
function activate(item: Entry) {
  if (!props.active || state.busy) return
  if (item.special) {
    if (!props.local && item.symlink) emit('link', item.name)
    return
  }
  selectItem(item)
  if (item.dir) navigate(child(item.name))
  else {
    const action = props.local
      ? props.preferences.localFileAction
      : props.preferences.remoteFileAction
    if (action === 'select') {
      state.checked = [item.name]
    } else if (action === 'edit' || action === 'external') {
      if (!props.running) emit('edit', item.name, action === 'external')
    } else emit('file', item)
  }
}
const activation = (item: Entry) =>
  item.dir ? props.preferences.directoryActivation : props.preferences.fileActivation
function fileClick(item: Entry, event: MouseEvent) {
  if (!props.active || state.busy || item.special) return
  selectItem(item, event)
  if (
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    activation(item) === 'single' &&
    event.detail <= 1
  )
    activate(item)
}
function fileDouble(item: Entry, event: MouseEvent) {
  if (
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (activation(item) === 'double' || (!props.local && item.symlink))
  )
    activate(item)
}
function rowClick(item: Entry, event: MouseEvent) {
  if (event.target instanceof Element && !event.target.closest('button, input, label'))
    fileClick(item, event)
}
function rowDouble(item: Entry, event: MouseEvent) {
  if (event.target instanceof Element && !event.target.closest('button, input, label'))
    fileDouble(item, event)
}
const menuItems = computed<MenuEntry[]>(() => {
  const item = menu.value?.item
  if (!menu.value) return []
  if (menu.value.selected && menu.value.selected.length > 1)
    return [
      { id: 'batchSelected', label: props.local ? '上传所选' : '下载所选' },
      ...(!props.local
        ? [
            { id: 'batchRename', label: '批量重命名', disabled: props.running },
            { id: 'batchOwner', label: '修改所有者和所属组', disabled: props.running },
          ]
        : []),
      { id: 'copySelected', label: '复制所选路径' },
      { id: 'clearSelection', label: '取消选择' },
    ]
  if (!item)
    return [
      { id: 'refresh', label: '刷新目录', disabled: !state.listing.path },
      { id: 'copy', label: '复制当前目录', disabled: !state.listing.path },
      ...(props.view.details && props.view.widths
        ? [{ id: 'resetWidths', label: '恢复默认列宽' }]
        : []),
      ...(props.local
        ? [{ id: 'choose', label: '选择本地目录' }]
        : [
            { id: 'mkdir', label: '新建目录', disabled: props.running },
            { id: 'touch', label: '新建文件', disabled: props.running },
            { id: 'cd', label: '在终端切换到此目录' },
            { id: 'logSearch', label: '搜索远端日志' },
          ]),
    ]
  const rows: MenuEntry[] = [{ id: 'copy', label: '复制完整路径' }]
  if (item.special) {
    if (!props.local && item.symlink) rows.unshift({ id: 'link', label: '查看链接目标' })
    return rows
  }
  if (item.dir) {
    rows.unshift({ id: 'open', label: '打开目录' })
    rows.push({ id: 'batchItem', label: props.local ? '上传此目录' : '下载此目录' })
    if (!props.local)
      rows.push(
        { id: 'cd', label: '在终端切换到此目录' },
        { id: 'logSearch', label: '搜索远端日志' },
      )
  } else {
    rows.unshift({ id: 'transfer', label: props.local ? '上传文件' : '下载文件' })
    if (!props.local)
      rows.push(
        { id: 'edit', label: '编辑文本', disabled: props.running },
        { id: 'external', label: '使用本地编辑器打开', disabled: props.running },
      )
    if (editingFile(item)) rows.push({ id: 'editManager', label: '查看外部编辑' })
  }
  rows.push({ id: 'select', label: checked.value.has(item.name) ? '取消选择' : '选择此项' })
  if (!props.local)
    rows.push(
      { id: 'terminal', label: '填入终端路径' },
      { id: 'rename', label: '重命名', disabled: props.running },
      { id: 'owner', label: '修改所有者和所属组', disabled: props.running },
      { id: 'details', label: '属性与更多操作', disabled: props.running },
      { id: 'delete', label: '删除', danger: true, disabled: props.running },
    )
  return rows
})
function openMenu(event: MouseEvent, item?: Entry) {
  if (!props.active || state.busy || !state.listing.path) return
  if (item && !checked.value.has(item.name)) selectItem(item)
  menu.value = {
    x: event.clientX,
    y: event.clientY,
    path: state.listing.path,
    item,
    selected: item && !item.special ? state.checked.slice() : undefined,
  }
}
async function focusItem(name: string) {
  const index = shown.value.findIndex((item) => item.name === name)
  if (scrollBox.value && (index < range.value.start || index >= range.value.end)) {
    scrollBox.value.scrollTop = Math.max(0, index * rowHeight.value - viewportHeight.value / 2)
    readScroll()
  }
  await nextTick()
  const button = table.value?.querySelector<HTMLButtonElement>(
    `.file-name[aria-label="${CSS.escape(name)}"]`,
  )
  button?.focus()
}
function rowKey(event: KeyboardEvent, item: Entry) {
  if (!props.active || state.busy) return
  if (item.special) {
    if (!props.local && item.symlink && event.key === 'Enter') {
      event.preventDefault()
      emit('link', item.name)
    }
    return
  }
  const key = event.key
  const control = event.ctrlKey || event.metaKey
  if (key === 'Enter') {
    event.preventDefault()
    activate(item)
    return
  }
  if (control && key.toLowerCase() === 'a') {
    event.preventDefault()
    state.checked = choices.value.slice()
    anchor.value = item.name
    return
  }
  if (control && key.toLowerCase() === 'c') {
    event.preventDefault()
    emit('copy', (state.checked.length ? state.checked : [item.name]).map(child).join('\n'))
    return
  }
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
    event.preventDefault()
    const index = choices.value.indexOf(item.name)
    const next =
      key === 'Home'
        ? 0
        : key === 'End'
          ? choices.value.length - 1
          : Math.max(0, Math.min(choices.value.length - 1, index + (key === 'ArrowDown' ? 1 : -1)))
    const entry = shown.value.find((row) => row.name === choices.value[next])
    if (entry) {
      if (!control || event.shiftKey) selectItem(entry, event)
      else highlighted.value = entry.name
      void focusItem(entry.name)
    }
    return
  }
  if (key === ' ') {
    event.preventDefault()
    selectItem(item, event, true)
    return
  }
  if (key === 'F5') {
    event.preventDefault()
    navigate(state.listing.path)
    return
  }
  if (key === 'Backspace' && state.listing.parent) {
    event.preventDefault()
    navigate(state.listing.parent)
    return
  }
  if (
    !props.local &&
    !props.running &&
    state.checked.length <= 1 &&
    ['F2', 'Delete'].includes(key)
  ) {
    event.preventDefault()
    emit('actions', item.name, key === 'F2' ? 'rename' : 'delete')
    return
  }
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault()
    event.stopPropagation()
    if (!props.active || state.busy) return
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
    if (!checked.value.has(item.name)) selectItem(item)
    menu.value = {
      x: bounds.left,
      y: bounds.bottom,
      path: state.listing.path,
      item,
      selected: state.checked.slice(),
    }
  }
}
function selectAction(id: string) {
  const target = menu.value
  menu.value = undefined
  if (!target || !props.active || state.busy || target.path !== state.listing.path) return
  const old = target.item
  const item =
    old &&
    state.listing.items.find(
      (row) =>
        row.name === old.name &&
        row.dir === old.dir &&
        row.size === old.size &&
        row.special === old.special,
    )
  if (old && !item) return
  const path = item ? child(item.name) : target.path
  if (
    ['batchSelected', 'copySelected', 'clearSelection', 'batchRename', 'batchOwner'].includes(id)
  ) {
    const selected = target.selected ?? []
    const available = new Set(choices.value)
    if (!selected.length || selected.some((name) => !available.has(name))) return
    if (id === 'batchSelected') emit('batch', selected)
    else if (id === 'copySelected') emit('copy', selected.map(child).join('\n'))
    else if ((id === 'batchRename' || id === 'batchOwner') && !props.local && !props.running)
      emit('bulk', selected, id === 'batchRename' ? 'rename' : 'owner')
    else if (id === 'clearSelection') {
      state.checked = []
      highlighted.value = ''
      anchor.value = ''
    }
  } else if (id === 'refresh') navigate(target.path)
  else if (id === 'resetWidths') emit('fileWidth', null, null)
  else if (id === 'choose') void choose()
  else if (id === 'copy') emit('copy', path)
  else if (id === 'link' && !props.local && item?.symlink) emit('link', item.name)
  else if (id === 'logSearch' && !props.local && (!item || item.dir)) emit('logSearch', path)
  else if (id === 'open' && item?.dir && !item.special) navigate(path)
  else if (id === 'transfer' && item && !item.dir && !item.special) emit('file', item)
  else if (id === 'batchItem' && item?.dir && !item.special) emit('itemBatch', item)
  else if (id === 'editManager' && item && editingFile(item)) emit('externalCenter')
  else if (id === 'select' && item && !item.special) {
    state.checked = state.checked.includes(item.name)
      ? state.checked.filter((v) => v !== item.name)
      : [...state.checked, item.name]
  } else if (!props.local && acceptable(path) && !item?.special) {
    if (id === 'cd' && (!item || item.dir)) emit('cd', path)
    else if (id === 'terminal' && item) emit('terminalPath', path)
    else if (!props.running) {
      if ((id === 'edit' || id === 'external') && item && !item.dir)
        emit('edit', item.name, id === 'external')
      else if ((id === 'rename' || id === 'delete') && item) emit('actions', item.name, id)
      else if (id === 'owner' && item) emit('bulk', [item.name], 'owner')
      else if (id === 'details' && item) emit('actions', item.name)
      else if ((id === 'touch' || id === 'mkdir') && !item) emit('actions', '', id)
    }
  }
}
</script>
<template>
  <section class="directory" :class="{ local }">
    <div v-if="dual" class="side-heading">
      <component :is="local ? Monitor : Server" :size="15" />
      <b>{{ local ? uiText('本地文件') : uiText('远程文件') }}</b>
      <small>{{ state.listing.items.length }} {{ uiText('项') }}</small>
      <span class="grow"></span>
      <button
        v-if="local"
        class="icon"
        :aria-label="uiText('选择本地目录')"
        :title="uiText('选择本地目录')"
        :disabled="state.busy"
        @click="choose"
      >
        <FolderOpen />
      </button>
    </div>
    <nav
      v-if="crumbs.length"
      ref="trail"
      class="breadcrumbs"
      :aria-label="uiAction(side, '路径面包屑')"
    >
      <template v-for="(part, i) in crumbs" :key="part.path">
        <span v-if="i" aria-hidden="true" class="crumb-separator">›</span>
        <button
          type="button"
          :disabled="state.busy || i === crumbs.length - 1"
          :title="part.path"
          :aria-current="i === crumbs.length - 1 ? 'location' : undefined"
          :aria-label="uiAction(side, '转到 ') + part.label"
          @click="navigate(part.path)"
        >
          {{ part.label }}
        </button>
      </template>
    </nav>
    <div class="path-bar">
      <button
        class="icon"
        :aria-label="local ? uiText('本地上级目录') : uiText('上级目录')"
        :disabled="state.busy || !state.listing.parent"
        @click="load(state.listing.parent!)"
      >
        <ArrowUp />
      </button>
      <input
        v-model="state.path"
        :placeholder="local ? uiText('输入本地目录后回车') : uiText('远程目录')"
        :aria-label="local ? uiText('本地目录') : uiText('远程目录')"
        :disabled="state.busy"
        @keydown.enter="load(state.path)"
      />
      <button
        class="icon"
        :aria-label="local ? uiText('刷新本地目录') : uiText('刷新目录')"
        :disabled="state.busy || !state.listing.path"
        @click="load(state.listing.path)"
      >
        <RefreshCw :class="{ 'animate-spin': state.busy }" />
      </button>
    </div>
    <div class="sort-tools">
      <input
        v-model="query"
        :aria-label="uiAction(side, '文件筛选')"
        :placeholder="uiText('筛选名称')"
      />
      <select v-model="order" :aria-label="uiAction(side, '排序')">
        <template v-for="column in fileColumns" :key="column.key">
          <option :value="column.asc">{{ uiText(column.label) }} ↑</option>
          <option :value="column.desc">{{ uiText(column.label) }} ↓</option>
        </template>
      </select>
      <button
        class="icon tiny view-toggle"
        :aria-label="view.details ? uiAction(side, '紧凑列表') : uiAction(side, '详细列表')"
        :title="view.details ? uiText('切换紧凑列表') : uiText('切换详细列表')"
        :aria-pressed="view.details"
        @click="emit('fileView', { details: !view.details })"
      >
        <List v-if="view.details" />
        <Table2 v-else />
      </button>
      <div
        v-if="view.details"
        class="column-options"
        @keydown.esc.stop.prevent="columnsOpen = false"
      >
        <button
          class="icon tiny"
          :aria-label="uiAction(side, '列设置')"
          :aria-expanded="columnsOpen"
          :title="uiText('自定义列')"
          @click="columnsOpen = !columnsOpen"
        >
          <Columns3 />
        </button>
        <div
          v-if="columnsOpen"
          class="column-popup"
          role="group"
          :aria-label="uiAction(side, '自定义列')"
        >
          <div v-for="(column, index) in orderedColumns" :key="column.key" class="column-choice">
            <label>
              <input
                type="checkbox"
                :checked="!view.hiddenColumns?.includes(column.key)"
                :disabled="column.key === 'name'"
                :aria-label="uiText('显示列') + ' ' + uiText(column.label)"
                @change="setColumn(column, ($event.target as HTMLInputElement).checked)"
              />
              {{ uiText(column.label) }}
            </label>
            <button
              class="icon tiny"
              :disabled="index <= 1"
              :aria-label="uiText('向前移动列') + ' ' + uiText(column.label)"
              @click="moveColumn(column, -1)"
            >
              <ChevronUp />
            </button>
            <button
              class="icon tiny"
              :disabled="index === 0 || index === orderedColumns.length - 1"
              :aria-label="uiText('向后移动列') + ' ' + uiText(column.label)"
              @click="moveColumn(column, 1)"
            >
              <ChevronDown />
            </button>
          </div>
          <div class="column-choice popup-actions">
            <button @click="emit('fileView', { columns: [], hiddenColumns: [] })">
              {{ uiText('恢复默认列显示') }}
            </button>
            <button @click="columnsOpen = false">{{ uiText('关闭') }}</button>
          </div>
        </div>
      </div>
      <label :title="uiText('显示点号开头的文件')">
        <input
          type="checkbox"
          v-model="hidden"
          :aria-label="uiAction('显示', uiAction(side, '隐藏文件'))"
        />
        {{ uiText('隐藏项') }}
      </label>
    </div>
    <div v-if="state.error" role="alert">{{ uiMessage(state.error) }}</div>
    <div class="selection" v-if="(dual || state.checked.length > 1) && state.listing.path">
      <label>
        <input
          type="checkbox"
          :checked="all"
          :indeterminate="!all && !!state.checked.length"
          :disabled="state.busy || !choices.length"
          :aria-label="uiAction('全选', uiAction(side, '文件'))"
          @change="state.checked = all ? [] : choices.slice()"
        />
        {{ uiText('已选') }} {{ state.checked.length }}
      </label>
      <button :disabled="!state.checked.length || state.busy" @click="emit('batch')">
        <Upload v-if="local" :size="13" />
        <Download v-else :size="13" />
        {{ local ? uiText('上传所选') : uiText('下载所选') }}
      </button>
    </div>
    <div
      ref="scrollBox"
      class="entries"
      :class="{ detailed: view.details }"
      @scroll.passive="readScroll"
      @contextmenu.prevent="openMenu($event)"
    >
      <div
        ref="table"
        :class="{ 'file-table': view.details && !!state.listing.path, 'with-check': dual }"
        :style="view.details && state.listing.path ? fileGrid : undefined"
        :role="view.details && state.listing.path ? 'table' : undefined"
        :aria-rowcount="view.details && state.listing.path ? shown.length + 1 : undefined"
      >
        <div v-if="view.details && state.listing.path" class="column-header" role="row">
          <span v-if="dual" aria-hidden="true"></span>
          <div
            v-for="column in visibleColumns"
            :key="column.key"
            role="columnheader"
            :aria-sort="sortDirection(column)"
            :data-column="column.key"
          >
            <button :title="uiText(column.label)" @click="sortBy(column)">
              <span>{{ uiText(column.label) }}</span>
              <ChevronUp v-if="sortDirection(column) === 'ascending'" :size="12" />
              <ChevronDown v-else-if="sortDirection(column) === 'descending'" :size="12" />
            </button>
            <span
              class="column-resize"
              role="separator"
              aria-orientation="vertical"
              :aria-label="uiText('调整列宽') + ' ' + uiText(column.label)"
              :aria-valuemin="column.min"
              :aria-valuemax="maxFileColumnWidth"
              :aria-valuenow="selectedWidth(column) ?? column.width"
              :title="uiText('拖动调整列宽，双击适应内容')"
              tabindex="0"
              @pointerdown.stop="startResize(column, $event)"
              @pointermove.stop="moveResize"
              @pointerup.stop="finishResize($event, true)"
              @pointercancel.stop="finishResize($event, false)"
              @lostpointercapture="finishResize($event, false)"
              @dblclick.stop.prevent="fitColumn(column)"
              @keydown="resizeKey(column, $event)"
            />
          </div>
          <span class="column-label">{{ uiText('操作') }}</span>
        </div>
        <div
          v-if="range.start"
          aria-hidden="true"
          :style="{ height: range.start * rowHeight + 'px' }"
        ></div>
        <div
          class="row"
          v-for="(item, index) in rendered"
          :key="item.name"
          :class="{ chosen: checked.has(item.name) || highlighted === item.name }"
          :role="view.details ? 'row' : undefined"
          :aria-rowindex="view.details ? range.start + index + 2 : undefined"
          @click="rowClick(item, $event)"
          @dblclick="rowDouble(item, $event)"
          @contextmenu.prevent.stop="openMenu($event, item)"
        >
          <input
            v-if="dual"
            type="checkbox"
            :aria-label="uiAction('选择', side) + ' ' + item.name"
            :checked="checked.has(item.name)"
            @click.stop="checkItem(item, $event)"
            :disabled="item.special || state.busy"
          />
          <button
            class="file-name min-w-0 flex-1 justify-start!"
            :draggable="!!connection && !dual && !item.special"
            @dragstart="connection && startDrag($event, connection, child(item.name))"
            @dragend="endDrag"
            :title="item.name"
            :aria-label="item.name"
            :disabled="state.busy || (item.special && (local || !item.symlink))"
            @click="fileClick(item, $event)"
            @dblclick.prevent="fileDouble(item, $event)"
            @keydown="rowKey($event, item)"
          >
            <FileKindIcon :entry="item" />
            <span class="truncate">{{ item.name }}</span>
            <small
              v-if="editingFile(item)"
              class="row-edit-status"
              :class="editingFile(item)?.status"
              :title="editStatus(editingFile(item)!)"
            >
              {{ editStatus(editingFile(item)!) }}
            </small>
          </button>
          <template v-if="view.details">
            <span
              v-for="column in visibleColumns.slice(1)"
              :key="column.key"
              role="cell"
              :data-column="column.key"
              class="data-cell"
              :class="{ numeric: column.key === 'size', permissions: column.key === 'permissions' }"
              :title="columnTitle(item, column.key)"
            >
              {{ columnText(item, column.key) }}
            </span>
          </template>
          <small v-else-if="!item.dir && !item.special">{{ fmt(item.size) }}</small>
          <div class="row-actions" :role="view.details ? 'cell' : undefined">
            <button
              v-if="!local && !item.special"
              class="icon tiny"
              :aria-label="uiText('操作 ') + item.name"
              :title="uiText('属性与操作')"
              :disabled="state.busy || running"
              @click="emit('actions', item.name)"
            >
              <Ellipsis />
            </button>
            <button
              v-if="item.symlink && !local"
              class="icon tiny"
              :aria-label="uiText('查看链接目标') + ' ' + item.name"
              :disabled="state.busy"
              @click="emit('link', item.name)"
            >
              <FolderOpen />
            </button>
            <small v-else-if="item.special">{{ uiText('不支持') }}</small>
            <template v-else-if="!item.dir">
              <small
                v-if="
                  !view.details && item.name.includes('.tideterm-') && item.name.endsWith('.part')
                "
                class="text-amber-300"
              >
                {{ uiText('临时') }}
              </small>
              <button
                v-if="!local"
                class="icon tiny"
                :title="uiText('编辑文本')"
                :aria-label="uiText('编辑 ') + item.name"
                :disabled="running || state.busy"
                @click="emit('edit', item.name)"
              >
                <FilePenLine />
              </button>
              <button
                class="icon tiny"
                :title="local ? uiText('上传文件') : uiText('下载文件')"
                :aria-label="(local ? uiText('上传 ') : uiText('下载 ')) + item.name"
                :disabled="state.busy"
                @click="emit('file', item)"
              >
                <Upload v-if="local" />
                <Download v-else />
              </button>
            </template>
          </div>
        </div>
        <div
          v-if="range.end < shown.length"
          aria-hidden="true"
          :style="{ height: (shown.length - range.end) * rowHeight + 'px' }"
        ></div>
      </div>
      <div class="blank" v-if="!state.busy && !shown.length">
        <template v-if="local && !state.listing.path">
          <Monitor :size="25" />
          <span>{{ uiText('选择本地目录，或在上方输入路径') }}</span>
          <button class="ghost" @click="choose">{{ uiText('打开本地目录') }}</button>
        </template>
        <span v-else-if="state.listing.path">
          {{ state.listing.items.length ? uiText('没有符合条件的文件') : uiText('目录为空') }}
        </span>
      </div>
    </div>
    <ContextMenu
      v-if="menu"
      :x="menu.x"
      :y="menu.y"
      :label="uiAction(side, '文件右键菜单')"
      :items="menuItems"
      @select="selectAction"
      @close="menu = undefined"
    />
  </section>
</template>
<style scoped>
.sort-tools,
.sort-tools label {
  display: flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}
.sort-tools {
  padding-bottom: 7px;
  font-size: 12px;
  color: var(--soft);
}
.sort-tools input:not([type='checkbox']) {
  min-width: 0;
  flex: 1;
}
.sort-tools select,
.sort-tools input:not([type='checkbox']) {
  padding: 4px 6px;
  background: var(--panel);
  border-radius: 4px;
  color: light-dark(#225b83, #ccdeed);
  border: 1px solid var(--line);
}
.sort-tools select {
  max-width: 88px;
  flex: none;
}
.view-toggle {
  flex: none;
}
.column-options {
  position: relative;
  flex: none;
}
.column-popup {
  position: absolute;
  top: 100%;
  right: 0;
  z-index: 5;
  width: 205px;
  padding: 6px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--panel);
  box-shadow: 0 5px 12px #0004;
}
.column-choice {
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 3px 2px;
}
.column-choice label {
  flex: 1;
}
.popup-actions {
  border-top: 1px solid var(--line);
  justify-content: space-between;
  color: var(--mint);
  margin-top: 4px;
}

.selection,
.selection label {
  display: flex;
  align-items: center;
  gap: 9px;
}
.selection {
  justify-content: space-between;
  padding: 5px;
  border-block: 1px solid var(--line);
  margin-bottom: 5px;
  color: var(--soft);
  font-size: 12px;
}
.selection button {
  background: light-dark(#e9f0f6, #1d383a);
  color: light-dark(#14654d, #91e6d0);
  padding: 5px 9px;
  border-radius: 5px;
}
.row.chosen {
  background: light-dark(#e9f0f6, #1d303b);
}
input[type='checkbox'] {
  width: 14px;
  height: 14px;
  flex: none;
  accent-color: var(--mint);
}
.directory {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  flex: 1;
}
.side-heading,
.path-bar,
.row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 3px;
  flex: none;
}
.row-edit-status {
  color: var(--mint);
  font-size: 10px;
  flex: none;
}
.row-edit-status.conflict,
.row-edit-status.error,
.row-edit-status.localError,
.row-edit-status.offline {
  color: light-dark(#a05b24, #f3c384);
}
.file-table .row,
.column-header {
  display: grid;
  grid-template-columns: var(--file-columns);
  align-items: center;
  gap: 0;
  padding: 0 4px;
}
.file-table .row {
  --row-background: var(--sub);
  min-height: 30px;
  height: 30px;
  border-radius: 3px;
}
.file-table .row.chosen {
  --row-background: light-dark(#e9f0f6, #1d303b);
}
.file-table .row:hover {
  --row-background: light-dark(#e9f0f6, #223042);
}
.file-table .row-actions,
.column-header .column-label {
  position: sticky;
  right: 0;
  align-self: stretch;
  z-index: 1;
  border-left: 1px solid var(--line);
  box-shadow: -3px 0 5px light-dark(#24364a15, #0003);
}
.file-table .row-actions {
  background: var(--row-background);
  padding: 0 4px;
}
.column-header .column-label {
  display: flex;
  align-items: center;
  background: var(--panel);
}
.file-table .file-name {
  height: 100%;
  padding-right: 5px;
}
.file-table .row > input {
  justify-self: center;
}
.column-header {
  position: sticky;
  top: 0;
  z-index: 2;
  height: 30px;
  background: var(--panel);
  border-bottom: 1px solid var(--line);
  color: var(--soft);
  font-size: 11px;
}
.column-header > div {
  min-width: 0;
  position: relative;
}
.column-header button {
  width: 100%;
  padding: 4px 12px 4px 7px;
  justify-content: flex-start;
  gap: 3px;
}
.column-header button span {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.column-header button svg {
  flex: none;
}
.column-header [aria-sort]:not([aria-sort='none']) button {
  color: var(--mint);
  font-weight: 600;
}
.column-header button:hover {
  background: var(--highlight);
}
.column-resize {
  position: absolute;
  top: 3px;
  bottom: 3px;
  right: 0;
  width: 8px;
  cursor: col-resize;
  display: flex;
  justify-content: flex-end;
  touch-action: none;
  user-select: none;
  z-index: 1;
}
.column-resize::before {
  content: '';
  width: 1px;
  height: 100%;
  background: var(--line);
}
.column-resize:hover::before,
.column-resize:focus-visible::before {
  width: 2px;
  background: var(--mint);
}
.column-label {
  padding-left: 7px;
}
.data-cell {
  padding: 0 7px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  color: var(--soft);
  font-size: 11px;
}
.data-cell.numeric {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.permissions {
  font-family: Consolas, monospace;
}
.side-heading {
  height: 34px;
  flex: none;
  color: light-dark(#225b83, #cde0f2);
}
.side-heading svg {
  color: var(--mint);
}
small {
  color: var(--soft);
  font-size: 11px;
  white-space: nowrap;
}
.breadcrumbs {
  display: flex;
  align-items: center;
  flex: none;
  gap: 3px;
  overflow-x: auto;
  min-width: 0;
  scrollbar-width: thin;
  padding: 4px 2px 2px;
  color: light-dark(#33485d, #9ab4cd);
  font-size: 11px;
}
.breadcrumbs button {
  flex: none;
  max-width: 130px;
  overflow: hidden;
  text-overflow: ellipsis;
  display: block;
  padding: 3px 5px;
  border-radius: 4px;
}
.breadcrumbs button:hover:not(:disabled) {
  color: var(--mint);
  background: var(--highlight);
}
.breadcrumbs button[aria-current] {
  color: light-dark(#225b83, #d2e6f9);
  opacity: 1;
  font-weight: 600;
}
.crumb-separator {
  color: light-dark(#526579, #637991);
  flex: none;
}
.path-bar {
  padding: 5px 0 8px;
}
.path-bar input {
  flex: 1;
  min-width: 0;
  font:
    12px Consolas,
    'Microsoft YaHei',
    monospace;
}
.entries {
  min-height: 0;
  overflow: auto;
  flex: 1;
}
.row {
  height: 34px;
  padding: 0 5px;
  border-radius: 5px;
}
.row:hover {
  background: light-dark(#e9f0f6, #223042);
}
.row > button:first-child {
  height: 100%;
}
.blank {
  min-height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 14px;
  color: var(--soft);
  padding: 16px;
  text-align: center;
}
[role='alert'] {
  color: light-dark(#a9323c, #ffae97);
  padding: 4px;
}
</style>
