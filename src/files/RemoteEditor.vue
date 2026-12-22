<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { tokens, foldEnds, difference } from './editor'
import { onMounted, onBeforeUnmount, ref, computed, watch, nextTick } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { FilePenLine, X } from 'lucide-vue-next'
import { useSessions } from '../sessions/store'
import { isReadOnly, type Id } from '../ipc'
import ExternalEditorSelect from './ExternalEditorSelect.vue'
import { configuredEditor, type ExternalEditor } from './external-editor'
import { editError, type EditDocument } from './externalEdits'
const props = defineProps<{
  doc: Id & {
    label: string
    path: string
    external?: boolean
    hit?: { offset: number; matched: string; line: number }
  }
  editor: ExternalEditor
  autoExternal: boolean
  openAutomatic: (doc: EditDocument, editor: ExternalEditor) => Promise<void>
  rememberEditor: (value: ExternalEditor) => Promise<void>
}>()
const emit = defineEmits<{ close: []; saved: []; analyze: [text: string] }>()
const s = useSessions()
const ready = ref(false),
  busy = ref(false),
  message = ref(''),
  body = ref(''),
  baseline = ref('')
const question = ref<'save' | 'drop'>()
const online = computed(() =>
  s.tabs.some((t) => t.connectionId === props.doc.connectionId && t.phase === 'online'),
)
const readOnly = computed(() =>
  s.tabs.some((t) => t.connectionId === props.doc.connectionId && isReadOnly(t.target)),
)
const originalText = ref('')
const externalRaw = ref<string>()
const changed = computed(
  () =>
    body.value !== baseline.value ||
    (externalRaw.value !== undefined && serialize() !== originalText.value),
)
const backup = ref(false),
  tools = ref(false),
  needle = ref(''),
  replacement = ref(''),
  comparing = ref(false)
const input = ref<HTMLTextAreaElement>(),
  top = ref(0),
  left = ref(0),
  folded = ref(new Set<number>())
const lines = computed(() => body.value.split('\n'))
const ends = computed(() => foldEnds(lines.value))
const diff = computed(() => difference(baseline.value, body.value))
const first = computed(() => Math.max(0, Math.floor(top.value / 22) - 2))
const indices = computed(() => {
  const out: number[] = []
  if (!folded.value.size) {
    for (let i = first.value; i < Math.min(lines.value.length, first.value + 80); i++) out.push(i)
  } else {
    for (let i = 0; i < lines.value.length; i++) {
      out.push(i)
      if (folded.value.has(i)) i = ends.value.get(i) ?? i
    }
  }
  return out
})
const color = computed(() => body.value.length < 180000 && lines.value.length < 3500)
function fold(i: number) {
  if (folded.value.has(i)) folded.value.delete(i)
  else folded.value.add(i)
  if (!folded.value.size)
    void nextTick(() => {
      if (input.value) input.value.scrollTop = top.value
    })
}
function sync() {
  top.value = input.value?.scrollTop ?? 0
  left.value = input.value?.scrollLeft ?? 0
}
function find() {
  if (!needle.value) return
  const el = input.value
  if (!el) return
  let start = body.value.indexOf(needle.value, el.selectionEnd)
  if (start < 0) start = body.value.indexOf(needle.value)
  if (start < 0) {
    message.value = '没有匹配文本'
    return
  }
  message.value = ''
  el.focus()
  el.setSelectionRange(start, start + needle.value.length)
  el.scrollTop = Math.max(0, (body.value.slice(0, start).split('\n').length - 4) * 22)
}
function replaceAll() {
  if (!needle.value || !body.value.includes(needle.value)) {
    message.value = '没有匹配文本'
    return
  }
  const count = body.value.split(needle.value).length - 1
  if (body.value.length + count * (replacement.value.length - needle.value.length) > 1048576) {
    message.value = '替换结果过大'
    return
  }
  body.value = body.value.split(needle.value).join(replacement.value)
  message.value = '已替换 ' + count + ' 处'
}
watch(body, () => folded.value.clear())
type Encoding = 'utf8' | 'utf8Bom' | 'utf16Le' | 'utf16Be'
type DocumentData = {
  text: string
  stamp: string
  offset?: number
  total?: number
  next?: number
  encoding?: Encoding
  historySaved?: boolean
}
type VersionInfo = { id: string; at: number; offset?: number; encoding: Encoding; chars: number }
const encoding = ref<Encoding>('utf8'),
  versions = ref<VersionInfo[]>([]),
  showVersions = ref(false),
  selectedVersion = ref<{ info: VersionInfo; text: string }>(),
  conflict = ref(false)
const names: Record<Encoding, string> = {
  utf8: 'UTF-8',
  utf8Bom: 'UTF-8 BOM',
  utf16Le: 'UTF-16 LE',
  utf16Be: 'UTF-16 BE',
}
const mergeNeedsResolution = ref(false)
const unresolved = computed(
  () => mergeNeedsResolution.value && /^(<<<<<<< LOCAL|=======|>>>>>>> REMOTE)$/m.test(body.value),
)
const large = ref(false),
  page = ref<DocumentData>(),
  previous = ref<number[]>([]),
  copyPath = ref('')
const selectedEditor = ref<ExternalEditor>({ ...props.editor })
const jump = ref(0),
  enable = ref(false),
  draft = ref(false),
  staleDraft = ref(false)
const canEdit = computed(
  () =>
    !readOnly.value &&
    !staleDraft.value &&
    (page.value?.total ?? 0) <= (enable.value ? 128 : 16) * 1024 * 1024,
)
const editableBody = computed(
  () => canEdit.value && (!copyPath.value || externalRaw.value !== undefined),
)
const canOpenExternal = computed(
  () =>
    ready.value &&
    !page.value &&
    !copyPath.value &&
    !draft.value &&
    !changed.value &&
    online.value &&
    !busy.value &&
    !question.value,
)
async function recover(action: string) {
  try {
    const data = await invoke<{ stale: boolean; text?: string } | null>('editor_draft', {
      id: props.doc,
      path: props.doc.path,
      stamp,
      action,
    })
    draft.value = !!data
    if (data?.text != null) {
      staleDraft.value = data.stale
      loadExternalText(data.text)
      comparing.value = changed.value
      message.value = data.stale
        ? '远程版本已变化，只能复制草稿。'
        : '已恢复本机草稿，请对比后保存。'
    }
  } catch {
    message.value = '有外部副本正在使用或未完成清理，请关闭本地编辑器中的文件后重新启动。'
  }
}
async function enableRange() {
  enable.value = true
  await update(false, page.value?.offset)
  if (message.value) enable.value = false
}
async function findAcross() {
  if (!page.value || !needle.value || changed.value || busy.value) return
  const el = input.value
  const selected = body.value.slice(0, el?.selectionEnd || 0)
  let line = 0
  const consumed = selected.replace(/\n/g, () => endings[line++] ?? newline)
  const bytes =
    encoding.value === 'utf16Le' || encoding.value === 'utf16Be'
      ? consumed.length * 2
      : new TextEncoder().encode(consumed).length
  const bom =
    page.value.offset === 0
      ? encoding.value === 'utf8Bom'
        ? 3
        : encoding.value === 'utf16Le' || encoding.value === 'utf16Be'
          ? 2
          : 0
      : 0
  const start = page.value.offset! + bytes + bom
  await update(false, start, needle.value)
  if (message.value) return
  await nextTick()
  if (input.value) {
    input.value.focus()
    input.value.setSelectionRange(0, needle.value.length)
  }
}
let copyStamp = ''
async function external(action: 'open' | 'pull') {
  if (!online.value || busy.value || changed.value) return
  if (action === 'open' && !canOpenExternal.value) return
  const choice = { ...selectedEditor.value }
  if (action === 'open' && !configuredEditor(choice)) {
    message.value = '请选择编辑器 EXE 程序'
    return
  }
  busy.value = true
  message.value = ''
  try {
    if (action === 'open' && props.autoExternal && !readOnly.value) {
      await props.openAutomatic(props.doc, choice)
      emit('close')
      return
    }
    const res = await invoke<{ path: string; text: string | null }>('external_text', {
      id: props.doc,
      path: props.doc.path,
      action,
      stamp: action === 'open' ? stamp : copyStamp,
      editor: action === 'open' ? choice : null,
    })
    copyPath.value = res.path
    copyStamp = stamp
    if (res.text != null) {
      loadExternalText(res.text)
      comparing.value = changed.value
      message.value = changed.value ? '已载入草稿，请核对差异再保存' : '内容没有变化'
    }
    if (action === 'open') {
      await props.rememberEditor(choice).catch(() => {
        message.value = '已打开本地副本，无法记住编辑器选择。'
      })
    }
  } catch (error) {
    const reason = String(error)
    if (action === 'open' && props.autoExternal && !readOnly.value)
      message.value = editError(reason)
    else if (reason === 'editorUnavailable')
      message.value = '未找到所选编辑器，请选择已安装的程序。'
    else if (reason === 'editorLaunch') message.value = '本地编辑器启动失败，请检查程序路径。'
    else message.value = '连接、远端版本、权限或本机副本已变化，未回传。'
  } finally {
    busy.value = false
  }
}
async function discard() {
  if (!copyPath.value) return true
  copyPath.value = ''
  return invoke('external_text', {
    id: props.doc,
    path: props.doc.path,
    action: 'discard',
    stamp: copyStamp,
  }).then(
    () => true,
    () => false,
  )
}
onBeforeUnmount(() => void discard())
let stamp = '',
  newline = '\n'
let endings: string[] = []
function rememberEndings(text: string) {
  endings = text.match(/\r\n|\r|\n/g) ?? []
  newline = endings.at(-1) ?? '\n'
}
function normalized(text: string) {
  return text.replace(/\r\n|\r/g, '\n')
}
function loadExternalText(text: string) {
  externalRaw.value = text
  rememberEndings(text)
  body.value = normalized(text)
}
function serialize() {
  if (externalRaw.value !== undefined && body.value === normalized(externalRaw.value))
    return externalRaw.value
  let index = 0
  return body.value.replace(/\r\n|\r|\n/g, () => endings[index++] ?? newline)
}
function close() {
  if (busy.value) return
  if (changed.value || copyPath.value) question.value = 'drop'
  else emit('close')
}
async function abandon() {
  if (busy.value) return
  busy.value = true
  const cleaned = await discard()
  busy.value = false
  if (cleaned) emit('close')
  else {
    question.value = undefined
    message.value = '有外部副本正在使用或未完成清理，请关闭本地编辑器中的文件后重新启动。'
  }
}
async function versionList() {
  if (busy.value || !online.value) return
  showVersions.value = !showVersions.value
  selectedVersion.value = undefined
  if (!showVersions.value) return
  try {
    versions.value = await invoke<VersionInfo[]>('editor_history', {
      id: { tabId: props.doc.tabId, connectionId: props.doc.connectionId },
      path: props.doc.path,
      offset: page.value?.offset ?? null,
    })
  } catch {
    message.value = '无法读取本机编辑版本'
  }
}
async function readVersion(info: VersionInfo) {
  busy.value = true
  try {
    selectedVersion.value = await invoke('editor_history_read', {
      id: { tabId: props.doc.tabId, connectionId: props.doc.connectionId },
      path: props.doc.path,
      offset: page.value?.offset ?? null,
      version: info.id,
    })
  } catch {
    message.value = '无法读取本机编辑版本'
  } finally {
    busy.value = false
  }
}
function restoreVersion() {
  if (!selectedVersion.value || changed.value || !canEdit.value) return
  loadExternalText(selectedVersion.value.text)
  showVersions.value = false
  selectedVersion.value = undefined
  comparing.value = true
  message.value = '已载入历史版本草稿，确认后保存到服务器'
}
async function mergeConflict() {
  if (busy.value || page.value || !changed.value || !online.value) return
  busy.value = true
  try {
    const result = await invoke<{ remote: DocumentData; merged: string; conflicts: boolean }>(
      'editor_merge_preview',
      {
        id: { tabId: props.doc.tabId, connectionId: props.doc.connectionId },
        path: props.doc.path,
        baseStamp: stamp,
        base: originalText.value,
        local: serialize(),
      },
    )
    stamp = result.remote.stamp
    encoding.value = result.remote.encoding ?? 'utf8'
    originalText.value = result.remote.text
    baseline.value = normalized(result.remote.text)
    loadExternalText(result.merged)
    conflict.value = false
    mergeNeedsResolution.value = result.conflicts
    comparing.value = false
    message.value = result.conflicts
      ? '合并有冲突，请编辑并移除冲突标记后保存'
      : '已合并独立改动，请核对后保存'
  } catch {
    message.value = '无法合并，请保留草稿并核对远程版本'
  } finally {
    busy.value = false
  }
}
function analyze() {
  const el = input.value
  if (!el) return
  const selected = body.value.slice(el.selectionStart, el.selectionEnd)
  if (!selected.trim()) {
    message.value = '请先在编辑器中选择要分析的内容'
    return
  }
  emit('analyze', selected.slice(0, 32768))
}
async function update(saving: boolean, offset?: number, search?: string) {
  if (busy.value || !online.value || (saving && (!canEdit.value || unresolved.value))) return
  const { tabId, connectionId, path } = props.doc
  busy.value = true
  question.value = undefined
  message.value = ''
  try {
    const block = offset != null || !!page.value
    const options = {
      offset: offset ?? page.value?.offset ?? 0,
      enable: enable.value,
      find: search,
      stamp: saving ? stamp : null,
      text: saving ? serialize() : null,
      backup: saving && backup.value,
    }
    const data = await invoke<DocumentData>(block ? 'remote_block' : 'remote_text', {
      options,
      offset: offset ?? page.value?.offset ?? 0,
      id: { tabId, connectionId },
      path,
      stamp: saving ? stamp : null,
      text: saving ? serialize() : null,
      backup: saving && backup.value,
    })
    if (block) {
      if (page.value && offset != null) {
        if (data.offset === previous.value.at(-1)) previous.value.pop()
        else if (data.offset !== page.value.offset) previous.value.push(page.value.offset!)
      }
      page.value = data
      jump.value = data.offset ?? 0
      large.value = false
      top.value = left.value = 0
      if (input.value) input.value.scrollTop = input.value.scrollLeft = 0
    }
    let cleaned = true
    if (saving) {
      cleaned = await discard()
      if (draft.value) await recover('discard')
    }
    stamp = data.stamp
    encoding.value = data.encoding ?? 'utf8'
    conflict.value = false
    mergeNeedsResolution.value = false
    showVersions.value = false
    selectedVersion.value = undefined
    originalText.value = data.text
    externalRaw.value = undefined
    rememberEndings(data.text)
    baseline.value = body.value = normalized(data.text)
    if (!block && !saving) await recover('probe')
    ready.value = true
    if (saving) {
      comparing.value = false
      message.value = backup.value ? '已保存并校验 · 原内容备份为 ' + path + '.bak' : '已保存并校验'
      if (data.historySaved === false) message.value = '已保存并校验，本机版本历史写入失败。'
      if (!cleaned) message.value = '已保存并校验，本地副本尚待清理。'
      emit('saved')
    }
  } catch (e) {
    const [code, left] = String(e).split('|')
    if (code === 'large' && !saving && !ready.value) large.value = true
    if (code === 'changed' && saving && !page.value) conflict.value = true
    const errors: Record<string, string> = {
      absent: '此位置之后没有匹配文本',
      findLimit: '已查找 128 MiB，请从更后面的字节继续',
      range: '位置超出文件范围',
      exists: '同名备份已存在，未改写原文件。',
      changed: '远程文件已变化，未覆盖。请复制草稿后重新打开。',
      special: '只允许编辑普通文件，不能编辑链接或带特殊权限的文件。',
      large:
        '整文件编辑支持 1 MiB 以内的 UTF-8 / UTF-16 文本。较大的文件可分块打开，范围编辑最多 128 MiB，每块写入最多 64 KiB。',
      binary: '文件包含二进制数据或编码不受支持。',
      unsupported: '服务器不支持原子替换，未覆盖原文件。',
      mode: '无法保留原权限，已停止替换。',
      owner: '临时文件属主或组与原文件不同，已停止替换。',
      verify: '保存后无法校验，请重新核对远程文件。',
    }
    message.value =
      (errors[code] || '操作未完成，请检查连接、权限和远端状态。') +
      (left ? ' 临时文件 ' + left : '')
  } finally {
    busy.value = false
  }
}
onMounted(async () => {
  const hit = props.doc.hit
  await update(false)
  if (hit && large.value) await update(false, hit.offset)
  if (props.doc.external && canOpenExternal.value) await external('open')
  await nextTick()
  const el = input.value
  el?.focus()
  if (hit && el && ready.value) {
    const at = page.value
      ? 0
      : body.value
          .split('\n')
          .slice(0, hit.line - 1)
          .reduce((n, line) => n + line.length + 1, 0)
    const pos = page.value
      ? body.value.startsWith(hit.matched)
        ? 0
        : -1
      : (lines.value[hit.line - 1]?.indexOf(hit.matched) ?? -1)
    if (pos < 0) {
      message.value = '文件内容已变化，未能定位原结果。'
      return
    }
    el.setSelectionRange(at + pos, at + pos + hit.matched.length)
    el.scrollTop = page.value ? 0 : Math.max(0, (hit.line - 4) * 22)
    message.value = '定位到第 ' + hit.line + ' 行 · 字节 ' + hit.offset
  }
})
</script>
<template>
  <div class="veil" @keydown.esc.stop="question ? (question = undefined) : close()">
    <div
      class="panel text-editor"
      @keydown.ctrl.s.prevent="
        !busy && ready && changed && online && canEdit && !unresolved && (question = 'save')
      "
    >
      <header class="flex items-center gap-2">
        <FilePenLine :size="18" />
        <h2 class="grow">{{ uiText('远程编辑') }} {{ changed ? uiText('· 未保存') : '' }}</h2>
        <button class="icon" :title="uiText('关闭编辑器')" :disabled="busy" @click="close">
          <X />
        </button>
      </header>
      <div class="endpoint">{{ doc.label }}　{{ doc.path }}</div>
      <div v-if="large" class="edit-tools">
        <button @click="update(false, 0)" :disabled="busy">{{ uiText('分块打开') }}</button>
      </div>
      <div class="edit-tools" v-if="page">
        <button
          :disabled="!previous.length || changed || busy"
          @click="update(false, previous.at(-1))"
        >
          {{ uiText('上一块') }}
        </button>
        <span>
          {{ uiText('字节') }} {{ page.offset }} – {{ page.next }} / {{ page.total }} ·
          {{ busy ? uiText('正在核对') : canEdit ? uiText('按块编辑') : uiText('只读') }}
        </span>
        <button
          :disabled="page.next === page.total || changed || busy"
          @click="update(false, page.next)"
        >
          {{ uiText('下一块') }}
        </button>
        <input
          :aria-label="uiText('定位字节')"
          type="number"
          min="0"
          :max="(page.total ?? 0) - 1"
          v-model.number="jump"
          class="max-w-28"
        />
        <button
          @click="update(false, jump)"
          :disabled="busy || changed || !Number.isSafeInteger(jump) || jump < 0"
        >
          {{ uiText('跳转') }}
        </button>
        <button
          v-if="!readOnly && !canEdit && (page.total ?? 0) <= 128 * 1024 * 1024"
          @click="enableRange"
          :disabled="busy"
        >
          {{ uiText('启用范围编辑') }}
        </button>
      </div>
      <div v-if="draft" class="work-note">
        {{ uiText('上次编辑意外中断，本机有加密草稿。') }}
        <button :disabled="busy || changed" @click="recover('restore')">
          {{ uiText('恢复外部草稿') }}
        </button>
        <button :disabled="busy || changed" @click="recover('discard')">
          {{ uiText('丢弃外部草稿') }}
        </button>
      </div>
      <div class="work-note" v-if="copyPath">
        {{ uiText('本机临时副本 ·') }}
        <code>{{ copyPath }}</code>
        {{ uiText('。在本地编辑器保存并关闭该文件，再载入修改。关闭本编辑器时将清理副本。') }}
      </div>
      <div v-if="showVersions" class="version-history">
        <div class="op-row" v-for="version in versions" :key="version.id">
          <small class="grow">
            {{ new Date(version.at).toLocaleString() }} · {{ names[version.encoding] }} ·
            {{ version.chars }} {{ uiText('字符') }}
          </small>
          <button :disabled="busy" @click="readVersion(version)">{{ uiText('查看版本') }}</button>
        </div>
        <p v-if="!versions.length">{{ uiText('暂无本机编辑版本') }}</p>
        <template v-if="selectedVersion">
          <pre>{{ selectedVersion.text }}</pre>
          <button :disabled="changed || !canEdit || busy" @click="restoreVersion">
            {{ uiText('载入历史版本草稿') }}
          </button>
        </template>
      </div>
      <template v-if="ready">
        <div class="edit-tools external-actions" v-if="!page && !copyPath && !draft">
          <ExternalEditorSelect
            v-model="selectedEditor"
            :disabled="busy || !!question || changed || !online"
          />
          <button
            class="ghost"
            :disabled="!canOpenExternal || !configuredEditor(selectedEditor)"
            :title="uiText('在临时目录创建明文副本并用本地编辑器打开')"
            @click="external('open')"
          >
            {{ uiText('在本地编辑器中打开') }}
          </button>
        </div>
        <div class="edit-tools">
          <button :disabled="busy || !online" @click="versionList">{{ uiText('版本历史') }}</button>
          <button v-if="conflict && !page" :disabled="busy || !changed" @click="mergeConflict">
            {{ uiText('合并远程改动') }}
          </button>
          <button :disabled="busy" @click="analyze">{{ uiText('AI 分析编辑选区') }}</button>
          <button
            v-if="copyPath"
            :disabled="busy || !!question || changed || !online"
            @click="external('pull')"
          >
            {{ uiText('载入外部修改') }}
          </button>
          <button
            :disabled="busy || !!question || comparing || !!folded.size"
            @click="tools = !tools"
          >
            {{ uiText('查找替换') }}
          </button>
          <button :disabled="!changed || !!question" @click="comparing = !comparing">
            {{ comparing ? uiText('返回编辑') : uiText('对比改动') }}
          </button>
          <button v-if="folded.size" @click="folded.clear()">{{ uiText('展开全部') }}</button>
          <small v-if="folded.size">{{ uiText('折叠预览 · 展开后可编辑') }}</small>
          <label class="ml-auto">
            <input type="checkbox" v-model="backup" :disabled="busy || !!question" />
            {{ uiText('保存前备份 .bak') }}
          </label>
        </div>
        <div class="edit-tools" v-if="tools && !question && !comparing && !folded.size">
          <input
            :aria-label="uiText('查找文字')"
            :placeholder="uiText('查找')"
            v-model="needle"
            @keydown.enter="find"
          />
          <input
            :aria-label="uiText('替换文字')"
            :placeholder="uiText('替换为')"
            v-model="replacement"
          />
          <button @click="find">{{ uiText('查找下一处') }}</button>
          <button v-if="page" :disabled="busy || changed || !needle" @click="findAcross">
            {{ uiText('跨块查找') }}
          </button>
          <button :disabled="busy || !online || !editableBody" @click="replaceAll">
            {{ uiText('全部替换') }}
          </button>
        </div>
        <div v-if="comparing" class="difference">
          <p v-if="body === baseline">{{ uiText('仅行尾格式变化') }}</p>
          <p>
            {{ uiText('从第') }} {{ diff.line }} {{ uiText('行开始 · 原文') }}
            {{ diff.removed.length }} {{ uiText('行 · 新内容') }} {{ diff.added.length }}
            {{ uiText('行') }}
          </p>
          <pre class="text-rose-300">{{ diff.removed.map((s) => '− ' + s).join('\n') }}</pre>
          <pre class="text-emerald-300">{{ diff.added.map((s) => '+ ' + s).join('\n') }}</pre>
        </div>
        <div v-else class="codebox" :class="{ folding: folded.size }">
          <div
            class="layer"
            :style="{ transform: folded.size ? '' : 'translateY(' + (first * 22 - top) + 'px)' }"
          >
            <div v-for="i in indices" :key="i" class="code-row">
              <button
                tabindex="-1"
                :aria-label="
                  uiText('第 ') +
                  (i + 1) +
                  uiText(' 行') +
                  (ends.has(i) ? (folded.has(i) ? uiText(' 展开') : uiText(' 折叠')) : '')
                "
                :disabled="!color || !ends.has(i)"
                @click="fold(i)"
              >
                {{ i + 1 }} {{ color && ends.has(i) ? (folded.has(i) ? '▸' : '▾') : '' }}
              </button>
              <pre
                v-if="color"
                :style="{ transform: folded.size ? '' : 'translateX(' + -left + 'px)' }"
              ><span v-for="(t,k) in tokens(lines[i])" :key="k" :class="t.kind">{{t.text}}</span>{{folded.has(i)?' …':''}}</pre>
            </div>
          </div>
          <textarea
            v-show="!folded.size"
            ref="input"
            :aria-label="uiText('远程文本')"
            v-model="body"
            :readonly="busy || !online || !!question || !editableBody"
            spellcheck="false"
            wrap="off"
            :class="{ paint: color }"
            @scroll="sync"
          />
        </div>
      </template>
      <p v-if="!online">{{ uiText('连接已断开，可复制草稿。重新连接后请重新打开文件。') }}</p>
      <p role="status" v-if="message || busy">
        {{ busy ? uiText('正在处理…') : uiMessage(message) }}
      </p>
      <div class="actions" v-if="question">
        <p class="grow">
          {{
            question === 'save'
              ? uiText('重新校验内容并替换远程文件？')
              : copyPath
                ? uiText('关闭会清理本地临时副本，未回传的改动将丢失。')
                : uiText('关闭后将丢失未保存的内容。')
          }}
        </p>
        <button class="ghost" @click="question = undefined">{{ uiText('取消') }}</button>
        <button v-if="question === 'save'" class="primary" @click="update(true)">
          {{ uiText('确认保存') }}
        </button>
        <button v-else class="primary" :disabled="busy" @click="abandon">
          {{ uiText('放弃修改') }}
        </button>
      </div>
      <div class="actions" v-else>
        <p class="grow">
          {{ names[encoding] }} · {{ page ? uiText('分块模式') : uiText('最多 1 MiB') }}
        </p>
        <button class="ghost" :disabled="busy" @click="close">{{ uiText('关闭') }}</button>
        <button
          class="primary"
          :disabled="busy || !changed || !ready || !online || !canEdit || unresolved"
          @click="question = 'save'"
        >
          {{ uiText('保存到服务器') }}
        </button>
      </div>
    </div>
  </div>
</template>
<style scoped>
.version-history {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 9px;
  max-height: 200px;
  overflow: auto;
}
.version-history pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 110px;
  overflow: auto;
  user-select: text;
}
.work-note {
  font-size: 12px;
  color: light-dark(#835915, #edc686);
  overflow-wrap: anywhere;
  margin: 5px 0;
}

.text-editor {
  width: min(920px, 94%);
}
.text-editor {
  max-height: 94vh;
  overflow: auto;
  gap: 12px;
}
.text-editor .codebox,
.text-editor .difference {
  min-height: 100px;
}
.edit-tools label {
  flex-direction: row;
  align-items: center;
}
.edit-tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding: 7px 0;
  color: light-dark(#14654d, #9ee6da);
  font-size: 13px;
}
.external-actions {
  align-items: flex-end;
}
.external-actions > .external-editor-select {
  flex: 1;
}
.edit-tools input:not([type='checkbox']) {
  flex: 1;
  min-width: 0;
}
.edit-tools input[type='checkbox'] {
  width: 14px;
  vertical-align: middle;
  accent-color: var(--mint);
}
.edit-tools button {
  white-space: nowrap;
}
.codebox,
.difference {
  position: relative;
  height: 48vh;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: light-dark(#ffffff, #0b121c);
}
.difference,
.folding {
  overflow: auto;
}
.difference {
  padding: 14px;
}
.difference pre {
  margin: 10px 0;
  white-space: pre-wrap;
}
.layer {
  padding: 10px 0;
  pointer-events: none;
}
.code-row {
  position: relative;
  height: 22px;
  display: flex;
}
.code-row button {
  flex: none;
  width: 68px;
  font:
    12px/22px Consolas,
    monospace;
  color: light-dark(#33485d, #8fb1c9);
  background: light-dark(#f4f7fa, #101b28);
  justify-content: end;
  padding-right: 8px;
  pointer-events: auto;
  z-index: 1;
}
.code-row button:not(:disabled) {
  color: var(--mint);
}
.code-row pre,
.codebox textarea {
  padding: 0;
  margin: 0;
  white-space: pre;
  tab-size: 4;
  font:
    14px/22px Consolas,
    monospace;
  font-variant-ligatures: none;
}
.codebox textarea {
  position: absolute;
  inset: 0 0 0 68px;
  height: 100%;
  width: calc(100% - 68px);
  border: none;
  border-radius: 0;
  background: transparent;
  resize: none;
  padding: 10px;
  color: light-dark(#225b83, #c9d9eb);
  caret-color: light-dark(#225b83, #a0fff1);
}
.codebox textarea.paint {
  color: transparent;
}
.codebox textarea::selection {
  background: #5891c26e;
}
.code-row pre {
  padding-left: 10px;
  color: light-dark(#225b83, #c9d9eb);
}
.keyword {
  color: light-dark(#225b83, #c8a4ff);
}
.comment {
  color: light-dark(#526579, #7895a3);
}
.string {
  color: light-dark(#14654d, #9bd3ac);
}
.numeric {
  color: light-dark(#835915, #ffbc8a);
}
</style>
