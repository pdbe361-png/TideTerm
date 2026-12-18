<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { ref, computed, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { Pencil, Trash2, Plus, X, Star, GripVertical } from 'lucide-vue-next'
import { uid } from '../sessions/store'
import { confidential } from './privacy'
import DockSelect from '../workspace/DockSelect.vue'
import type { DockSide } from '../workspace/model'
export type Snippet = {
  id: string
  name: string
  body: string
  category: string
  star: boolean
  rank: number | null
}
const props = defineProps<{
  items: Snippet[]
  draft: string
  refresh: () => Promise<void>
  docked?: boolean
  context?: string
}>()
const emit = defineEmits<{
  insert: [text: string]
  preview: [text: string]
  close: []
  dock: [side: DockSide]
}>()
const edit = ref<Snippet>(),
  remove = ref<Snippet>(),
  q = ref(''),
  busy = ref(false),
  err = ref(''),
  category = ref(''),
  starred = ref(false),
  dragging = ref(''),
  hover = ref('')
const template = ref<Snippet>(),
  values = ref(new Map<string, string>())
const token = /\$\{([\p{L}\p{N}_-]{1,40})\}/gu
const rendered = computed(
  () => template.value?.body.replace(token, (all, k) => values.value.get(k) || all) ?? '',
)
watch(
  () => props.context,
  () => {
    template.value = undefined
    values.value.clear()
  },
)
function submitTemplate(preview: boolean) {
  if (!valid.value) return
  const text = rendered.value
  if (preview) emit('preview', text)
  else emit('insert', text)
  if (props.docked) {
    template.value = undefined
    values.value.clear()
  }
}
const valid = computed(
  () =>
    rendered.value.length <= 8192 &&
    Array.from(values.value.values()).every((v) => /^[\p{L}\p{N}._:/-]{1,160}$/u.test(v)),
)
function choose(i: Snippet) {
  const fields = Array.from(i.body.matchAll(token), (m) => m[1])
  if (!fields.length) {
    emit('insert', i.body)
    return
  }
  template.value = i
  values.value = new Map(fields.map((k) => [k, '']))
}
const categories = computed(() =>
  [...new Set(props.items.map((i) => i.category).filter(Boolean))].sort(),
)
watch(categories, (names) => {
  if (category.value && !names.includes(category.value)) category.value = ''
})
const filtered = computed(() =>
  props.items.filter(
    (i) =>
      (!starred.value || i.star) &&
      (!category.value || i.category === category.value) &&
      (i.name + ' ' + i.body + ' ' + i.category).toLowerCase().includes(q.value.toLowerCase()),
  ),
)
function newItem() {
  edit.value = {
    id: uid(),
    name: '',
    body: props.draft,
    category: category.value,
    star: starred.value,
    rank: null,
  }
}
async function toggleStar(item: Snippet) {
  if (busy.value) return
  busy.value = true
  err.value = ''
  try {
    await invoke('save_snippet', { item: { ...item, star: !item.star } })
    await props.refresh()
  } catch {
    err.value = '收藏更新失败，请重新打开快捷命令。'
  } finally {
    busy.value = false
  }
}
function beginDrag(event: DragEvent, item: Snippet) {
  if (busy.value || !event.dataTransfer) return event.preventDefault()
  dragging.value = item.id
  event.dataTransfer.setData('text/plain', item.id)
  event.dataTransfer.effectAllowed = 'move'
}
function endDrag() {
  dragging.value = ''
  hover.value = ''
}
function canMove(from: string, to: string) {
  const source = props.items.find((i) => i.id === from)
  const target = props.items.find((i) => i.id === to)
  return !busy.value && !!source && !!target && from !== to && source.star === target.star
}
function dragOver(event: DragEvent, item: Snippet) {
  if (!canMove(dragging.value, item.id)) return
  event.preventDefault()
  hover.value = item.id
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
}
async function move(from: string, to: string, after: boolean) {
  if (!canMove(from, to)) return
  const ids = props.items.map((i) => i.id).filter((id) => id !== from)
  ids.splice(ids.indexOf(to) + (after ? 1 : 0), 0, from)
  busy.value = true
  err.value = ''
  try {
    await invoke('reorder_snippets', { ids })
    await props.refresh()
  } catch {
    err.value = '排序未保存，请重新打开快捷命令后再试。'
  } finally {
    busy.value = false
  }
}
function drop(event: DragEvent, item: Snippet) {
  const from = dragging.value
  endDrag()
  const row = (event.currentTarget as HTMLElement).getBoundingClientRect()
  void move(from, item.id, event.clientY > row.top + row.height / 2)
}
function keyboardMove(item: Snippet, delta: number) {
  const rows = filtered.value.filter((i) => i.star === item.star)
  const target = rows[rows.findIndex((i) => i.id === item.id) + delta]
  if (target) void move(item.id, target.id, delta > 0)
}

async function save() {
  if (busy.value) return
  busy.value = true
  err.value = ''
  try {
    if (remove.value) await invoke('remove_snippet', { id: remove.value.id })
    else if (edit.value) {
      if (confidential(edit.value.category)) throw Error('category')
      await invoke('save_snippet', { item: edit.value })
    }
    await props.refresh()
    edit.value = remove.value = undefined
    q.value = ''
  } catch {
    err.value = '操作失败，请核对名称、内容和本地存储。'
  } finally {
    busy.value = false
  }
}
function back() {
  if (template.value) {
    template.value = undefined
    values.value.clear()
    return
  }
  if (edit.value || remove.value) {
    edit.value = remove.value = undefined
    err.value = ''
  } else emit('close')
}
</script>
<template>
  <div :class="docked ? 'snippet-docked' : 'veil'" @keydown.esc.stop="back">
    <form class="panel library" :class="{ docked }" @submit.prevent="!template && save()">
      <div class="flex justify-between items-center">
        <h2>
          {{ edit ? uiText('编辑快捷命令') : remove ? uiText('删除快捷命令') : uiText('快捷命令') }}
        </h2>
        <DockSelect v-if="!docked" panel="snippets" side="dialog" @change="emit('dock', $event)" />
        <button type="button" class="icon" :title="uiText('关闭快捷命令')" @click="back">
          <X />
        </button>
      </div>
      <template v-if="template">
        <p>
          {{ uiText('填写「') }}{{ template.name
          }}{{ uiText('」的参数。仅支持字母、数字、中文和 . _ : / - ，请勿填写密码。') }}
        </p>
        <label v-for="[key, val] in values" :key="key">
          {{ key }}
          <input
            :aria-label="uiText('参数 ') + key"
            :value="val"
            maxlength="160"
            autocomplete="off"
            @input="values.set(key, ($event.target as HTMLInputElement).value)"
          />
        </label>
        <pre class="detail">{{ rendered }}</pre>
        <div class="actions">
          <button type="button" @click="back">{{ uiText('取消') }}</button>
          <button type="button" class="ghost" :disabled="!valid" @click="submitTemplate(false)">
            {{ uiText('仅填入') }}
          </button>
          <button type="button" class="primary" :disabled="!valid" @click="submitTemplate(true)">
            {{ uiText('核对并发送') }}
          </button>
        </div>
      </template>
      <template v-else-if="edit">
        <label>
          {{ uiText('名称') }}
          <input
            v-model="edit.name"
            required
            maxlength="80"
            :placeholder="uiText('例如 查看当前目录')"
          />
        </label>
        <label>
          {{ uiText('分类') }}
          <input
            v-model="edit.category"
            :aria-label="uiText('快捷命令分类')"
            maxlength="40"
            :placeholder="uiText('例如 日常运维')"
          />
        </label>
        <label class="flex items-center gap-2">
          <input type="checkbox" v-model="edit.star" />
          {{ uiText('收藏此命令') }}
        </label>
        <label>
          {{ uiText('命令内容') }}
          <textarea
            :aria-label="uiText('命令内容')"
            rows="5"
            required
            maxlength="8192"
            v-model="edit.body"
            spellcheck="false"
          />
        </label>
        <p>
          {{
            uiText(
              '用 ${服务名} 标记参数，重复参数只填一次。快捷命令保存在本机数据库中。请勿写入密码、密钥或令牌。',
            )
          }}
        </p>
      </template>
      <p v-else-if="remove">{{ uiText('确定删除「') }}{{ remove.name }}」？</p>
      <template v-else>
        <div class="flex gap-3">
          <input v-model="q" :placeholder="uiText('搜索快捷命令')" @keydown.enter.prevent />
          <button class="primary" type="button" @click="newItem">
            <Plus :size="15" />
            {{ uiText('新建命令') }}
          </button>
        </div>
        <div class="library-filters">
          <select :aria-label="uiText('快捷命令分类筛选')" v-model="category" :disabled="busy">
            <option value="">{{ uiText('全部分类') }}</option>
            <option v-for="name in categories" :key="name" :value="name">{{ name }}</option>
          </select>
          <button
            type="button"
            :class="{ star: starred }"
            :aria-pressed="starred"
            @click="starred = !starred"
          >
            {{ uiText('仅收藏') }}
          </button>
          <span class="grow" />
          <small>{{ uiText('同类收藏状态内可拖动排序') }}</small>
        </div>
        <div class="listing">
          <div
            v-for="i in filtered"
            class="flex items-center gap-2 snippet-row"
            :key="i.id"
            :data-id="i.id"
            :class="{
              dragging: dragging === i.id,
              'drop-target': hover === i.id && dragging !== i.id,
            }"
            @dragover="dragOver($event, i)"
            @drop.prevent="drop($event, i)"
          >
            <button
              type="button"
              class="icon grip"
              :aria-label="uiText('排序 ') + i.name"
              :title="uiText('拖动排序，或聚焦后按上、下方向键')"
              :draggable="!busy"
              @dragstart="beginDrag($event, i)"
              @dragend="endDrag"
              @keydown.up.prevent="keyboardMove(i, -1)"
              @keydown.down.prevent="keyboardMove(i, 1)"
            >
              <GripVertical :size="16" />
            </button>
            <button
              type="button"
              class="icon"
              :class="{ star: i.star }"
              :aria-label="(i.star ? uiText('取消收藏 ') : uiText('收藏 ')) + i.name"
              :disabled="busy"
              @click="toggleStar(i)"
            >
              <Star :size="16" />
            </button>
            <button type="button" class="insert grow min-w-0" @click="choose(i)">
              <b class="truncate">{{ i.name }}</b>
              <code class="truncate">{{ i.body }}</code>
              <small v-if="i.category">{{ i.category }}</small>
            </button>
            <button
              type="button"
              class="icon"
              :disabled="busy"
              :title="uiText('修改快捷命令')"
              @click="edit = { ...i }"
            >
              <Pencil />
            </button>
            <button
              type="button"
              class="icon"
              :disabled="busy"
              :title="uiText('删除快捷命令')"
              @click="remove = i"
            >
              <Trash2 />
            </button>
          </div>
          <p v-if="!filtered.length" class="py-6 text-center">{{ uiText('暂无匹配的快捷命令') }}</p>
        </div>
        <p>{{ uiText('选择命令后填入命令栏，核对后再发送。') }}</p>
      </template>
      <p v-if="err">{{ uiMessage(err) }}</p>
      <div class="actions" v-if="edit || remove">
        <button type="button" @click="back" class="ghost">{{ uiText('取消') }}</button>
        <button class="primary" :disabled="busy">
          {{ remove ? uiText('确认删除') : uiText('保存命令') }}
        </button>
      </div>
    </form>
  </div>
</template>
<style scoped>
.library {
  width: min(550px, 95%);
}
.snippet-docked {
  height: 100%;
  min-height: 0;
  overflow: auto;
}
.library.docked {
  width: 100%;
  height: 100%;
  max-height: none;
  min-height: 0;
  border: 0;
  box-shadow: none;
  border-radius: 0;
  padding: 11px;
  gap: 10px;
  background: var(--panel);
}
.library.docked .listing {
  max-height: none;
  overflow: auto;
  flex: 1;
  min-height: 72px;
}
.library.docked .library-filters {
  flex-wrap: wrap;
}
.library.docked .library-filters small {
  display: none;
}
.library.docked .listing > div {
  gap: 4px;
}
.library.docked .insert {
  padding: 6px 4px;
}
.listing {
  max-height: 44vh;
  overflow: auto;
}
.insert {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  text-align: left;
  gap: 4px;
  padding: 10px 6px;
}
.insert:hover {
  color: var(--mint);
}
code {
  color: var(--soft);
}
.library-filters {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
}
.library-filters select {
  min-width: 110px;
  max-width: 190px;
  padding: 5px;
  background: var(--terminal-bg, #0c121b);
  color: var(--soft);
  border: 1px solid var(--line);
  border-radius: 6px;
}
.star {
  color: light-dark(#835915, #f2bc73);
}
.star :deep(svg) {
  fill: currentColor;
}
.grip {
  cursor: grab;
}
.snippet-row {
  border-bottom: 1px solid var(--line);
}
.snippet-row.dragging {
  opacity: 0.5;
}
.snippet-row.drop-target {
  box-shadow: inset 0 -2px var(--mint);
}
.snippet-row small,
.library-filters small {
  color: var(--soft);
}
</style>
