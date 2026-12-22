<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { invoke, Channel } from '@tauri-apps/api/core'
import type { Id } from '../ipc'
import { uid } from '../sessions/store'
import { fmt } from './browser'
const props = defineProps<{ id: Id; root: string; label: string; logs?: boolean }>()
type Hit = {
  path: string
  line: number
  offset: number
  encoding: string
  text: string
  matched: string
}
type Page = {
  hits: Hit[]
  skips: [string, string][]
  checked: number
  skipped: number
  filtered: number
  limited: boolean
  bytes: number
  count: number
}
const emit = defineEmits<{ close: []; open: [path: string, hit: Hit] }>()
const query = ref(''),
  recursive = ref(false),
  sensitive = ref(false),
  filter = ref(props.logs ? '*.log,*.log.*,*.out,*.err' : ''),
  encoding = ref('auto'),
  box = ref<HTMLDialogElement>(),
  busy = ref(false),
  error = ref(''),
  result = ref<Page>(),
  context = ref(''),
  selected = ref<Hit>()
let current = ''
function cancel() {
  if (current && busy.value)
    void invoke('cancel_scan', { id: props.id, token: current }).catch(() => {})
}
function close() {
  cancel()
  current = ''
  emit('close')
}
onBeforeUnmount(cancel)
async function open(hit: Hit) {
  if (busy.value) return
  if (hit.encoding === 'utf8') {
    emit('open', hit.path, hit)
    return
  }
  busy.value = true
  try {
    context.value = await invoke<string>('search_context', { id: props.id, ...hit })
    selected.value = hit
  } catch {
    error.value = '无法定位，文件可能已变化，请重新搜索。'
  } finally {
    busy.value = false
  }
}
async function search() {
  if (!query.value.trim() || busy.value) return
  busy.value = true
  error.value = ''
  context.value = ''
  result.value = undefined
  const token = uid()
  current = token
  const events = new Channel<Page>((page) => {
    if (current !== token) return
    if (!result.value) result.value = page
    else {
      const { hits, skips, ...stats } = page
      result.value.hits.push(...hits)
      result.value.skips.push(...skips)
      Object.assign(result.value, stats)
    }
  })
  try {
    await invoke('search_files', {
      id: props.id,
      token,
      request: {
        root: props.root,
        query: query.value,
        recursive: recursive.value,
        sensitive: sensitive.value,
        filter: filter.value,
        encoding: encoding.value,
      },
      events,
    })
  } catch (e) {
    error.value =
      String(e) === 'cancel'
        ? '搜索已取消，已显示的结果可能不完整'
        : '搜索失败，请检查查询、目录或缩小范围'
  } finally {
    busy.value = false
  }
}
onMounted(() => box.value?.showModal())
</script>
<template>
  <dialog class="panel file-modal" ref="box" @cancel.prevent="context ? (context = '') : close()">
    <h2>{{ uiText(logs ? '搜索远端日志' : '查找文件内容') }}</h2>
    <p class="target">{{ label }} · {{ root }}</p>
    <template v-if="context">
      <p>
        {{ selected?.path }} {{ uiText('· 第') }} {{ selected?.line }} {{ uiText('行 · 字节') }}
        {{ selected?.offset }} {{ uiText('· UTF-16 只读') }}
      </p>
      <pre class="hits whitespace-pre-wrap">{{ context }}</pre>
      <div class="op-row">
        <button @click="context = ''">{{ uiText('返回结果') }}</button>
        <button v-if="selected" @click="emit('open', selected.path, selected)">
          {{ uiText('编辑匹配文件') }}
        </button>
      </div>
    </template>
    <template v-else>
      <form @submit.prevent="search">
        <input
          v-model="query"
          autofocus
          :aria-label="uiText('查找文件内容')"
          maxlength="256"
          :placeholder="uiText('输入要查找的文字')"
          :disabled="busy"
        />
        <div class="flex items-center gap-2 my-2">
          <input
            :aria-label="uiText('文件过滤')"
            v-model="filter"
            :disabled="busy"
            maxlength="256"
            :placeholder="uiText('文件名，例如 *.log,*.txt')"
          />
          <select
            class="p-2 rounded bg-slate-900"
            :aria-label="uiText('搜索编码')"
            v-model="encoding"
            :disabled="busy"
          >
            <option value="auto">{{ uiText('自动识别 BOM') }}</option>
            <option value="utf8">UTF-8</option>
            <option value="le">UTF-16 LE</option>
            <option value="be">UTF-16 BE</option>
          </select>
        </div>
        <div class="flex items-center gap-4">
          <button type="button" :disabled="busy" @click="filter = '*.log,*.log.*,*.out,*.err'">
            {{ uiText('日志文件筛选') }}
          </button>
          <label>
            <input type="checkbox" v-model="recursive" :disabled="busy" />
            {{ uiText('包含子目录') }}
          </label>
          <label>
            <input type="checkbox" v-model="sensitive" :disabled="busy" />
            {{ uiText('区分大小写') }}
          </label>
          <button class="primary" :disabled="busy || !query.trim()">
            {{ busy ? uiText('正在查找…') : uiText('搜索内容') }}
          </button>
          <button type="button" v-if="busy" @click="cancel">{{ uiText('取消搜索') }}</button>
        </div>
      </form>
      <p class="my-3">
        {{
          uiText(
            '每文件读前 32 MiB，合计 128 MiB、5000 个文件、500 行。自动模式无 BOM 时使用 UTF-8。',
          )
        }}
      </p>
      <p role="alert" v-if="error">{{ uiMessage(error) }}</p>
      <template v-if="result">
        <p>
          {{ uiText('匹配') }} {{ result.hits.length }} {{ uiText('行 · 已查') }}
          {{ result.checked }} {{ uiText('· 跳过') }} {{ result.skipped }} {{ uiText('· 过滤') }}
          {{ result.filtered }} {{ uiText('· 已读') }} {{ fmt(result.bytes) }}
          {{ result.limited ? uiText(' · 已达上限，结果已截断') : '' }}
        </p>
        <details v-if="result.skips.length">
          <summary>{{ uiText('跳过与截断明细（前 80 项）') }}</summary>
          <p class="break-all" v-for="([path, reason], i) in result.skips" :key="i">
            {{ path }} · {{ uiMessage(reason) }}
          </p>
        </details>
        <div class="hits">
          <button v-for="(v, i) in result.hits" :key="i" :disabled="busy" @click="open(v)">
            <strong>{{ v.path }} {{ uiText('· 第') }} {{ v.line }} {{ uiText('行') }}</strong>
            <span>{{ v.text }}</span>
          </button>
        </div>
      </template>
    </template>
    <div class="actions">
      <button class="ghost" @click="close">{{ uiText('关闭搜索') }}</button>
    </div>
  </dialog>
</template>
<style scoped>
.file-modal form label {
  flex-direction: row;
  align-items: center;
  white-space: nowrap;
}
.file-modal select {
  width: 160px;
  flex-shrink: 0;
}
.file-modal form input:not([type='checkbox']) {
  min-width: 0;
}
.hits {
  overflow: auto;
  max-height: 45vh;
}
.hits button {
  display: grid;
  width: 100%;
  padding: 9px;
  gap: 5px;
  justify-content: start;
  text-align: left;
  border-bottom: 1px solid var(--line);
  overflow-wrap: anywhere;
}
.hits strong {
  color: var(--mint);
}
.hits span {
  font-family: Consolas, monospace;
  white-space: pre-wrap;
}
</style>
