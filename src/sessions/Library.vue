<script setup lang="ts">
import { profileBlocked } from '../ipc'
import { uiText, uiMessage } from '../i18n'
import { invoke } from '@tauri-apps/api/core'
import { computed, ref, onMounted, watch } from 'vue'
import { X, Search, FolderTree } from 'lucide-vue-next'
import { useSessions, uid } from './store'
import { useProfileSelection } from './selection'
import Templates from './Templates.vue'
import {
  presetPatch,
  duplicates,
  copyProfile,
  findProfile,
  environments,
  changed,
  moveGroup,
  type Change,
} from './catalog'
import Environment from './Environment.vue'
import { explain } from '../ipc'
import type { Profile, Metadata } from '../ipc'
const s = useSessions()
const emit = defineEmits<{
  close: []
  edit: [p: Profile]
  connect: [p: Profile]
  batch: [profiles: Profile[]]
  context: [p: Profile, selected: Profile[], x: number, y: number]
}>()
const templates = ref(false),
  override = ref(false)
const modal = ref<HTMLDialogElement>()
const trash = ref<{ profile: Profile; removed: number }[]>(),
  purge = ref('')
async function showTrash() {
  error.value = msg.value = purge.value = ''
  try {
    trash.value = await invoke('trash')
  } catch {
    error.value = '无法读取回收站'
  }
}
async function recover(id: string, erase = false) {
  if (busy.value) return
  busy.value = true
  try {
    await invoke('recover_profile', { id, purge: erase })
    await s.refresh()
    await showTrash()
    msg.value = erase ? '已永久删除配置' : '已恢复原会话，凭据需要重新输入'
  } catch {
    error.value = '会话已变化或已重新导入，未覆盖任何现有会话'
  } finally {
    busy.value = false
  }
}
const selection = useProfileSelection(),
  chosen = selection.ids
const q = ref(''),
  group = ref('*'),
  error = ref(''),
  msg = ref(''),
  busy = ref(false)
const groups = computed(() => {
  const set = new Set<string>()
  for (const p of s.profiles) {
    if (!p.group) continue
    const segments = p.group.split('/')
    for (let i = 1; i <= segments.length; i++) set.add(segments.slice(0, i).join('/'))
  }
  return [...set].sort()
})
const action = ref('group'),
  value = ref(''),
  preview = ref<Change[]>()
const dup = computed(() => duplicates(s.profiles))
const onlyDup = ref(false)
const recent = ref(false),
  checking = ref('')
const checkResults = ref<Record<string, string>>({})
async function check(p: Profile) {
  if (checking.value) return
  checking.value = p.id
  try {
    const ok = await invoke<boolean>('check_connection', { expected: p })
    checkResults.value[p.id] = ok ? 'TCP 端口可达' : '未连通或超时'
  } catch {
    checkResults.value[p.id] = '目标已变化或需要跳板'
  } finally {
    checking.value = ''
  }
}
onMounted(() => {
  void s.statistics().catch(() => {
    error.value = '统计暂不可用'
  })
})
const rows = computed(() => {
  const list = s.profiles.filter(
    (p) =>
      (!onlyDup.value || dup.value.has(p.id)) &&
      (group.value === '*' ||
        p.group === group.value ||
        (group.value && p.group.startsWith(group.value + '/'))) &&
      findProfile(p, q.value),
  )
  return recent.value
    ? list
        .filter((p) => s.stats[p.id]?.recent)
        .sort((a, b) => s.stats[b.id].recent - s.stats[a.id].recent)
    : list
})
const selected = computed(() => rows.value.filter((p) => chosen.value.includes(p.id)))
const order = computed(() => rows.value.map((p) => p.id))
watch(order, (ids) => selection.prune(new Set(ids)))
function isRowControl(target: EventTarget | null) {
  return target instanceof HTMLElement && !!target.closest('button,input,select,textarea')
}
function rowClick(p: Profile, e: MouseEvent) {
  if (!isRowControl(e.target)) selection.select(p.id, order.value, e)
}
function rowDouble(p: Profile, e: MouseEvent) {
  if (isRowControl(e.target) || e.ctrlKey || e.shiftKey || e.metaKey || e.altKey) return
  selection.set([p.id])
  emit('connect', p)
}
function rowContext(p: Profile, x: number, y: number) {
  selection.context(p.id)
  emit('context', p, selected.value, x, y)
}
function rowKey(e: KeyboardEvent, p: Profile) {
  if (e.target !== e.currentTarget || e.isComposing || e.altKey) return
  const handled =
    ['Enter', ' ', 'Escape', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'ContextMenu'].includes(
      e.key,
    ) ||
    (e.shiftKey && e.key === 'F10') ||
    ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a')
  if (!handled) return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'ContextMenu' || e.key === 'F10') {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect()
    rowContext(p, box.left, box.bottom)
  } else if (e.key === 'Enter') {
    if (e.repeat || e.ctrlKey || e.shiftKey || e.metaKey) return
    selection.context(p.id)
    if (selected.value.length > 1) emit('batch', selected.value)
    else emit('connect', p)
  } else if (e.key === ' ') selection.select(p.id, order.value, { ctrlKey: true })
  else if (e.key === 'Escape') selection.set([])
  else if (e.key.toLowerCase() === 'a') selection.set(order.value)
  else {
    const ids = order.value
    const index = ids.indexOf(p.id)
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? ids.length - 1
          : Math.max(0, Math.min(ids.length - 1, index + (e.key === 'ArrowUp' ? -1 : 1)))
    const id = ids[next]
    if (!id) return
    if (e.shiftKey || !(e.ctrlKey || e.metaKey)) selection.select(id, ids, e)
    Array.from(modal.value?.querySelectorAll<HTMLElement>('[data-library-profile]') ?? [])
      .find((el) => el.dataset.libraryProfile === id)
      ?.focus()
  }
}
const actions: Record<string, string> = {
  preset: '应用模板',
  group: '移动分组',
  env: '设置环境',
  tags: '替换标签',
  owner: '设置负责人',
  expires: '设置到期时间',
  pin: '组内置顶',
  unpin: '取消置顶',
}
function review() {
  error.value = msg.value = ''
  if (action.value === 'preset') {
    const t = s.presets.find((t) => t.id === value.value)
    if (!t) {
      error.value = '请先选择模板'
      return
    }
    preview.value = selected.value.map((p) => presetPatch(p, t, override.value))
    return
  }
  const field = action.value
  const patch: Partial<Metadata> =
    field === 'group'
      ? {}
      : field === 'pin' || field === 'unpin'
        ? { pin: field === 'pin' }
        : { [field]: value.value.trim() }
  preview.value = selected.value.map((p) =>
    changed(
      p,
      field === 'group'
        ? moveGroup(p.group, group.value === '*' ? '' : group.value, value.value.trim())
        : p.group,
      patch,
    ),
  )
}
async function apply() {
  if (busy.value || !preview.value) return
  busy.value = true
  try {
    await s.arrange(preview.value)
    msg.value = '已更新 ' + preview.value.length + ' 条会话'
    group.value = '*'
    selection.set([])
    value.value = ''
  } catch {
    error.value = '配置有变化或内容无效，本批未保存。请刷新后重新核对。'
    await s.refresh()
  } finally {
    preview.value = undefined
    busy.value = false
  }
}
function close() {
  if (!busy.value) emit('close')
}
onMounted(() => modal.value?.showModal())
</script>
<template>
  <dialog class="library" ref="modal" :aria-label="uiText('会话管理')" @cancel.prevent="close">
    <div id="library-menu-host" />
    <header>
      <FolderTree :size="19" />
      <h2>{{ uiText('会话管理') }}</h2>
      <span class="grow"></span>
      <button class="ghost" v-if="!preview && !trash && !templates" @click="templates = true">
        {{ uiText('会话模板') }}
      </button>
      <button class="ghost" v-if="!preview && !trash && !templates" @click="showTrash">
        {{ uiText('回收站') }}
      </button>
      <button class="icon" :aria-label="uiText('关闭会话管理')" @click="close"><X /></button>
    </header>
    <Templates v-if="templates" @back="templates = false" />
    <template v-else-if="trash">
      <div class="bar">
        <button class="ghost" @click="trash = undefined">{{ uiText('返回会话') }}</button>
        {{ uiText('回收站 ·') }} {{ trash.length }}
        {{ uiText('条 恢复保留原标识，已删除的凭据无法恢复。') }}
      </div>
      <div class="records">
        <p v-if="!trash.length">{{ uiText('回收站为空') }}</p>
        <div v-for="{ profile: p, removed } in trash" :key="p.id" class="line">
          <div class="grow">
            <strong>{{ p.name }}</strong>
            <Environment :profile="p" />
            <small>
              {{ p.group || uiText('未分组') }} · {{ p.user }}@{{ p.host }}:{{ p.port }}
            </small>
          </div>
          <small>{{ new Date(removed * 1000).toLocaleString() }}</small>
          <template v-if="purge === p.id">
            <button @click="purge = ''">{{ uiText('取消') }}</button>
            <button style="color: #ff9484" :disabled="busy" @click="recover(p.id, true)">
              {{ uiText('确认永久删除') }}
            </button>
          </template>
          <template v-else>
            <button :disabled="busy" @click="recover(p.id)">{{ uiText('恢复') }}</button>
            <button @click="purge = p.id">{{ uiText('永久删除') }}</button>
          </template>
        </div>
      </div>
      <p v-if="error || msg" role="status">{{ uiMessage(error) || uiMessage(msg) }}</p>
    </template>
    <template v-else-if="preview">
      <div class="bar">
        <b>{{ uiText('核对') }} {{ preview.length }} {{ uiText('条会话') }}</b>
        {{ uiMessage(actions[action]) }}
        {{
          action === 'preset'
            ? s.presets.find((t) => t.id === value)?.name
            : value || (['pin', 'unpin'].includes(action) ? '' : uiText('（清空）'))
        }}
      </div>
      <div class="records">
        <div v-for="c in preview" :key="c.before.id" class="line">
          <div class="grow">
            <strong>{{ c.before.name }}</strong>
            <Environment :profile="c.before" />
            <small>{{ c.before.user }}@{{ c.before.host }}:{{ c.before.port }}</small>
          </div>
          <span>{{ c.before.group || uiText('未分组') }} → {{ c.group || uiText('未分组') }}</span>
          <small v-if="action === 'preset'">{{ c.meta.tags }} · {{ c.meta.owner }}</small>
          <Environment :profile="{ ...c.before, meta: c.meta }" />
        </div>
      </div>
      <div class="bar foot">
        <span class="grow">
          {{ uiText('已有连接保持原地址和账号。相同目标的环境标记会同步更新。') }}
        </span>
        <button class="ghost" :disabled="busy" @click="preview = undefined">
          {{ uiText('返回') }}
        </button>
        <button class="primary" :disabled="busy" @click="apply">{{ uiText('确认修改') }}</button>
      </div>
    </template>
    <template v-else>
      <div class="bar">
        <label class="duplicate">
          <input type="checkbox" v-model="onlyDup" />
          {{ uiText('只看重复 (') }}{{ dup.size }})
        </label>
        <Search :size="15" />
        <input
          class="grow"
          v-model="q"
          :placeholder="uiText('搜索名称、地址、标签、负责人或备注')"
        />
        <select v-model="group" :aria-label="uiText('管理分组')">
          <option value="*">{{ uiText('所有分组') }}</option>
          <option value="">{{ uiText('未分组') }}</option>
          <option v-for="g in groups" :key="g">{{ g }}</option>
        </select>
      </div>
      <div class="bar count">
        <label>
          <input
            type="checkbox"
            :aria-label="uiText('选择所列会话')"
            :checked="rows.length > 0 && selected.length === rows.length"
            @change="selection.set(selected.length === rows.length ? [] : order)"
          />
          {{ uiText('已选') }} {{ selected.length }} / {{ rows.length }}
        </label>
        <label>
          <input type="checkbox" v-model="recent" />
          {{ uiText('最近使用') }}
        </label>
        <span class="grow"></span>
        {{ uiText('仅处理当前筛选内的选中项') }}
      </div>
      <div class="records">
        <div
          v-for="p in rows"
          :key="p.id"
          class="line selectable"
          :class="{ selected: chosen.includes(p.id) }"
          :data-library-profile="p.id"
          tabindex="0"
          :aria-label="p.name + uiText(' · 单击选择，双击连接')"
          @click="rowClick(p, $event)"
          @dblclick="rowDouble(p, $event)"
          @contextmenu.prevent.stop="rowContext(p, $event.clientX, $event.clientY)"
          @keydown="rowKey($event, p)"
        >
          <div class="main-cell">
            <input
              type="checkbox"
              :checked="chosen.includes(p.id)"
              @click.stop
              @change="selection.select(p.id, order, { ctrlKey: true })"
              :aria-label="uiText('选择 ') + p.name + ' ' + p.user + '@' + p.host"
            />
            <span class="truncate">
              <strong>{{ p.name }}</strong>
              <Environment :profile="p" />
              <small>{{ p.user }}@{{ p.host }}:{{ p.port }}</small>
              <small v-if="s.stats[p.id]" class="statistics">
                {{ uiText('成功') }} {{ s.stats[p.id].count }} {{ uiText('次 ·') }}
                {{
                  s.stats[p.id].recent
                    ? new Date(s.stats[p.id].recent * 1000).toLocaleString()
                    : uiText('尚未连通')
                }}
              </small>
              <small v-if="s.stats[p.id]?.failure">
                {{ uiMessage(explain(s.stats[p.id].failure)) }}
              </small>
              <small class="reach">{{ uiMessage(checkResults[p.id]) }}</small>
            </span>
          </div>
          <div class="aux">
            <div class="truncate">{{ p.group || uiText('未分组') }}</div>
            <small class="truncate">
              {{
                [p.meta?.tags, p.meta?.owner, p.meta?.expires].filter(Boolean).join(' · ') || '—'
              }}
            </small>
          </div>
          <button
            :disabled="!!checking || !!p.jumpId || !!p.proxy || profileBlocked(p)"
            :title="uiText('仅尝试连接此会话的 TCP 端口，不登录。跳板或代理会话不可用。')"
            @click="check(p)"
          >
            {{ checking === p.id ? uiText('检测中') : uiText('检测端口') }}
          </button>
          <button @click="emit('edit', p)">{{ uiText('编辑') }}</button>
          <button @click="emit('edit', copyProfile(p, uid()))">{{ uiText('复制') }}</button>
          <button @click="emit('edit', copyProfile(p, uid(), true))">{{ uiText('新账号') }}</button>
        </div>
        <p v-if="!rows.length">{{ uiText('没有匹配的会话') }}</p>
      </div>
      <div class="bar foot">
        <select v-model="action" :aria-label="uiText('批量修改项目')" @change="value = ''">
          <option v-for="(label, key) in actions" :key="key" :value="key">
            {{ uiMessage(label) }}
          </option>
        </select>
        <template v-if="action === 'preset'">
          <select v-model="value" :aria-label="uiText('应用模板')">
            <option value="">{{ uiText('选择模板') }}</option>
            <option v-for="t in s.presets" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
          <label>
            <input type="checkbox" v-model="override" />
            {{ uiText('覆盖已有环境、标签和负责人') }}
          </label>
        </template>
        <select v-else-if="action === 'env'" v-model="value" :aria-label="uiText('批量环境')">
          <option value="">{{ uiText('未标记') }}</option>
          <option v-for="e in environments" :key="e">{{ uiMessage(e) }}</option>
        </select>
        <input
          v-else-if="!['pin', 'unpin'].includes(action)"
          v-model="value"
          :type="action === 'expires' ? 'date' : 'text'"
          :maxlength="action === 'owner' ? 80 : 160"
          :placeholder="
            action === 'group'
              ? uiText('目标分组，可用 / 分级，留空移到根目录')
              : uiText('新值，留空清除')
          "
          class="grow"
          :aria-label="uiText('批量修改值')"
        />
        <span v-else class="grow"></span>
        <button class="primary" :disabled="!selected.length" @click="review">
          {{ uiText('预览修改') }}
        </button>
      </div>
      <p v-if="error || msg" role="status">{{ uiMessage(error) || uiMessage(msg) }}</p>
    </template>
  </dialog>
</template>
<style scoped>
.library {
  margin: auto;
  width: min(860px, calc(94vw / var(--ui-zoom, 1)));
  height: min(665px, calc(90vh / var(--ui-zoom, 1)));
  border-radius: 13px;
  box-shadow: 0 20px 70px #0008;
  border: 1px solid light-dark(#c7d4e1, #36475a);
  background: var(--panel);
  color: light-dark(#225b83, #cbd9ec);
  font-size: 13px;
  overflow: hidden;
}
.library[open] {
  display: flex;
  flex-direction: column;
}
.library::backdrop {
  background: #030a14aa;
}
header,
.bar,
.line,
.main-cell,
.count label {
  display: flex;
  align-items: center;
  gap: 12px;
}
header,
.bar {
  padding: 12px 20px;
  flex: none;
  flex-wrap: wrap;
}
header {
  color: var(--mint);
  border-bottom: 1px solid var(--line);
}
h2 {
  font-weight: 600;
  font-size: 16px;
  color: light-dark(#225b83, #eef5ff);
}
.count {
  color: var(--soft);
  padding-block: 6px;
  font-size: 12px;
}
.records {
  overflow: auto;
  flex: 1 1 auto;
  min-height: 0;
  background: light-dark(#f4f7fa, #101722);
}
.line {
  padding: 10px 20px;
  border-bottom: 1px solid var(--line);
  min-height: 50px;
}
.line:hover {
  background: light-dark(#e9f0f6, #182534);
}
.line.selectable {
  cursor: pointer;
}
.line.selectable.selected {
  background: light-dark(#dce8f5, #263e55);
  box-shadow: inset 2px 0 #80aef5;
}
.line.selectable:focus-visible {
  outline: 2px solid #77bafe;
  outline-offset: -2px;
}
.duplicate {
  display: flex;
  gap: 6px;
  align-items: center;
  white-space: nowrap;
}
.line button {
  font-size: 12px;
  color: var(--mint);
  flex: none;
}
.main-cell {
  flex: 1;
  min-width: 0;
  cursor: pointer;
}
.aux {
  width: 26%;
  min-width: 0;
}
small {
  display: block;
  color: var(--soft);
  font-size: 11px;
  margin-top: 3px;
}
input[type='checkbox'] {
  accent-color: var(--mint);
}
select,
input:not([type='checkbox']) {
  max-width: 100%;
  min-width: 0;
  padding: 7px 9px;
  border-radius: 6px;
  background: light-dark(#f4f7fa, #0f151e);
  border: 1px solid light-dark(#c7d4e1, #344457);
  color: light-dark(#225b83, #d6e6f5);
}
select {
  max-width: 210px;
}
.foot {
  border-top: 1px solid var(--line);
}
p {
  padding: 10px 20px;
  color: light-dark(#835915, #dfc08a);
}
</style>
