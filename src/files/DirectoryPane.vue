<script setup lang="ts">
import { uiText, uiMessage, uiAction } from '../i18n'
import { invoke } from '@tauri-apps/api/core'
import { computed, nextTick, ref, watch } from 'vue'
import { startDrag, endDrag, breadcrumbs, acceptable } from './paths'
import ContextMenu, { type MenuEntry } from '../workspace/ContextMenu.vue'
import type { Preferences } from '../terminal/preferences'
import { sorted } from './listing'
import {
  Folder,
  File,
  FilePenLine,
  Upload,
  Download,
  FolderOpen,
  ArrowUp,
  RefreshCw,
  Ellipsis,
  Monitor,
  Server,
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
  preferences: Pick<
    Preferences,
    'directoryActivation' | 'fileActivation' | 'remoteFileAction' | 'localFileAction'
  >
}>()
const emit = defineEmits<{
  file: [entry: Entry]
  edit: [name: string, external?: boolean]
  batch: []
  actions: [name: string, operation?: 'rename' | 'delete' | 'touch' | 'mkdir']
  copy: [path: string]
  terminalPath: [path: string]
  cd: [path: string]
  itemBatch: [entry: Entry]
  hiddenItems: [shown: boolean]
}>()
const { state, child, load } = props.browser
const side = props.local ? '本地' : '远程'
const query = ref(''),
  order = ref('name')
const hidden = computed({
  get: () => props.showHidden,
  set: (shown: boolean) => emit('hiddenItems', shown),
})
const highlighted = ref('')
const crumbs = computed(() => breadcrumbs(state.listing.path, !!props.local))
const trail = ref<HTMLElement>()
const menu = ref<{ x: number; y: number; path: string; item?: Entry }>()
const shown = computed(() => sorted(state.listing.items, query.value, order.value, hidden.value))
watch(
  () => state.listing.path,
  async () => {
    query.value = ''
    highlighted.value = ''
    menu.value = undefined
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
const all = computed(() => !!choices.value.length && choices.value.length === state.checked.length)
function navigate(path: string) {
  if (props.active && !state.busy && path) void load(path)
}
async function choose() {
  if (!props.active || state.busy) return
  const path = await invoke<string | null>('choose_directory')
  if (path && props.active) await load(path)
}
function selectItem(item: Entry) {
  highlighted.value = item.name
}
function activate(item: Entry) {
  if (!props.active || state.busy || item.special) return
  selectItem(item)
  if (item.dir) navigate(child(item.name))
  else {
    const action = props.local
      ? props.preferences.localFileAction
      : props.preferences.remoteFileAction
    if (action === 'select') {
      if (props.dual) state.checked = [item.name]
    } else if (action === 'edit' || action === 'external') {
      if (!props.running) emit('edit', item.name, action === 'external')
    } else emit('file', item)
  }
}
const activation = (item: Entry) =>
  item.dir ? props.preferences.directoryActivation : props.preferences.fileActivation
function fileClick(item: Entry, event: MouseEvent) {
  if (!props.active || state.busy || item.special) return
  selectItem(item)
  if (activation(item) === 'single' && event.detail <= 1) activate(item)
}
function fileDouble(item: Entry) {
  if (activation(item) === 'double') activate(item)
}
const menuItems = computed<MenuEntry[]>(() => {
  const item = menu.value?.item
  if (!menu.value) return []
  if (!item)
    return [
      { id: 'refresh', label: '刷新目录', disabled: !state.listing.path },
      { id: 'copy', label: '复制当前目录', disabled: !state.listing.path },
      ...(props.local
        ? [{ id: 'choose', label: '选择本地目录' }]
        : [
            { id: 'mkdir', label: '新建目录', disabled: props.running },
            { id: 'touch', label: '新建文件', disabled: props.running },
            { id: 'cd', label: '在终端切换到此目录' },
          ]),
    ]
  const rows: MenuEntry[] = [{ id: 'copy', label: '复制完整路径' }]
  if (item.special) return rows
  if (item.dir) {
    rows.unshift({ id: 'open', label: '打开目录' })
    if (props.dual) rows.push({ id: 'batchItem', label: props.local ? '上传此目录' : '下载此目录' })
    if (!props.local) rows.push({ id: 'cd', label: '在终端切换到此目录' })
  } else {
    rows.unshift({ id: 'transfer', label: props.local ? '上传文件' : '下载文件' })
    if (!props.local)
      rows.push(
        { id: 'edit', label: '编辑文本', disabled: props.running },
        { id: 'external', label: '使用本地编辑器打开', disabled: props.running },
      )
  }
  if (props.dual)
    rows.push({ id: 'select', label: state.checked.includes(item.name) ? '取消选择' : '选择此项' })
  if (!props.local)
    rows.push(
      { id: 'terminal', label: '填入终端路径' },
      { id: 'rename', label: '重命名', disabled: props.running },
      { id: 'details', label: '属性与更多操作', disabled: props.running },
      { id: 'delete', label: '删除', danger: true, disabled: props.running },
    )
  return rows
})
function openMenu(event: MouseEvent, item?: Entry) {
  if (!props.active || state.busy || !state.listing.path) return
  if (item) selectItem(item)
  menu.value = { x: event.clientX, y: event.clientY, path: state.listing.path, item }
}
function rowKey(event: KeyboardEvent, item: Entry) {
  if (event.key === 'Enter') {
    event.preventDefault()
    activate(item)
    return
  }
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault()
    event.stopPropagation()
    if (!props.active || state.busy) return
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect()
    menu.value = { x: bounds.left, y: bounds.bottom, path: state.listing.path, item }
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
  if (id === 'refresh') navigate(target.path)
  else if (id === 'choose') void choose()
  else if (id === 'copy') emit('copy', path)
  else if (id === 'open' && item?.dir && !item.special) navigate(path)
  else if (id === 'transfer' && item && !item.dir && !item.special) emit('file', item)
  else if (id === 'batchItem' && item?.dir && !item.special && props.dual) emit('itemBatch', item)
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
        <option value="name">{{ uiText('名称 ↑') }}</option>
        <option value="desc">{{ uiText('名称 ↓') }}</option>
        <option value="size">{{ uiText('大小 ↓') }}</option>
      </select>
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
    <div class="selection" v-if="dual && state.listing.path">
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
    <div class="entries" @contextmenu.prevent="openMenu($event)">
      <div
        class="row"
        v-for="item in shown"
        :key="item.name"
        :class="{ chosen: state.checked.includes(item.name) || highlighted === item.name }"
        @contextmenu.prevent.stop="openMenu($event, item)"
      >
        <input
          v-if="dual"
          type="checkbox"
          :aria-label="uiAction('选择', side) + ' ' + item.name"
          v-model="state.checked"
          :value="item.name"
          :disabled="item.special || state.busy"
        />
        <button
          class="min-w-0 flex-1 justify-start!"
          :draggable="!!connection && !dual && !item.special"
          @dragstart="connection && startDrag($event, connection, child(item.name))"
          @dragend="endDrag"
          :title="item.name"
          :disabled="state.busy || item.special"
          @click="fileClick(item, $event)"
          @dblclick.prevent="fileDouble(item)"
          @keydown="rowKey($event, item)"
        >
          <Folder v-if="item.dir" :size="16" color="#83aaed" />
          <File v-else :size="15" color="#98adc4" />
          <span class="truncate">{{ item.name }}</span>
        </button>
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
        <small v-if="item.special">{{ uiText('不支持') }}</small>
        <template v-else-if="!item.dir">
          <small
            v-if="item.name.includes('.tideterm-') && item.name.endsWith('.part')"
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
          <small>{{ fmt(item.size) }}</small>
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
