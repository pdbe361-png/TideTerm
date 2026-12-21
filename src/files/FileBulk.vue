<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import type { Id } from '../ipc'

const props = defineProps<{
  id: Id
  paths: string[]
  operation: 'rename' | 'owner'
  label: string
}>()
const emit = defineEmits<{ close: []; done: [message: string] }>()
type Review = {
  token: string
  files: number
  directories: number
  skipped: number
  samples: { path: string; target: string | null; uid: number | null; gid: number | null }[]
}
type Outcome = {
  changed: number
  unchanged: number
  failed: number
  skipped: number
  failures: string[]
}
const dialog = ref<HTMLDialogElement>(),
  busy = ref(false),
  error = ref(''),
  review = ref<Review>(),
  outcome = ref<Outcome>()
const original = props.paths.map((p) => p.slice(p.lastIndexOf('/') + 1))
const names = ref([...original]),
  prefix = ref(''),
  suffix = ref('')
const owner = ref(''),
  group = ref(''),
  recursive = ref(false)
const title = computed(() => (props.operation === 'rename' ? '批量重命名' : '修改所有者和所属组'))
function numberValid(value: string) {
  return !value || (/^\d{1,10}$/.test(value) && Number(value) < 4294967295)
}
const valid = computed(
  () =>
    props.paths.length > 0 &&
    props.paths.length <= 100 &&
    (props.operation === 'rename'
      ? new Set(names.value).size === names.value.length &&
        names.value.some((n, i) => n !== original[i]) &&
        names.value.every(
          (n) => !!n.trim() && !['.', '..'].includes(n) && !/[\\/\x00-\x1f\x7f]/.test(n),
        )
      : !!(owner.value || group.value) && numberValid(owner.value) && numberValid(group.value)),
)
function applyPattern() {
  names.value = original.map((n) => prefix.value + n + suffix.value)
}
function request() {
  return {
    paths: props.paths,
    operation:
      props.operation === 'rename'
        ? {
            kind: 'rename',
            destinations: props.paths.map(
              (p, i) => p.slice(0, p.lastIndexOf('/') + 1) + names.value[i],
            ),
          }
        : {
            kind: 'owner',
            uid: owner.value ? Number(owner.value) : null,
            gid: group.value ? Number(group.value) : null,
            recursive: recursive.value,
          },
  }
}
function describe(error: unknown) {
  const messages: Record<string, string> = {
    exists: '目标名称已存在，请修改名称。',
    changed: '文件或目录已变化，请刷新并重新预览。',
    invalid: '参数无效，或存在重复及互相覆盖的名称。',
    special: '所选项目包含符号链接或不支持的特殊文件。',
    limit: '超出批量范围上限，请缩小范围。',
    readonly: '当前连接已启用只读保护。',
    closed: '连接已断开，请核对远端状态。',
    timeout: '操作超时，请核对远端实际状态。',
  }
  return messages[String(error)] || '远程操作未完成，请核对远端状态。'
}
async function preview() {
  if (!valid.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    review.value = await invoke<Review>('file_bulk_preview', { id: props.id, request: request() })
  } catch (reason) {
    error.value = describe(reason)
  } finally {
    busy.value = false
  }
}
async function apply() {
  if (!review.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    outcome.value = await invoke<Outcome>('file_bulk_apply', {
      id: props.id,
      request: request(),
      token: review.value.token,
    })
  } catch (reason) {
    error.value = describe(reason)
    review.value = undefined
  } finally {
    busy.value = false
  }
}
function close() {
  if (busy.value) return
  if (outcome.value)
    emit(
      'done',
      outcome.value.failed ? '部分批量操作未完成，请核对文件列表。' : '批量文件操作已完成。',
    )
  else emit('close')
}
onMounted(() => dialog.value?.showModal())
</script>

<template>
  <dialog
    ref="dialog"
    class="panel file-modal bulk-file-modal"
    :aria-label="uiText(title)"
    @cancel.prevent="close"
  >
    <h2>{{ uiText(title) }}</h2>
    <p class="target">{{ label }} · {{ props.paths.length }} {{ uiText('项') }}</p>
    <p v-if="error" role="alert">{{ uiText(error) }}</p>
    <template v-if="outcome">
      <p role="status">
        {{ uiText('已修改') }} {{ outcome.changed }} · {{ uiText('无需修改') }}
        {{ outcome.unchanged }} · {{ uiText('失败') }} {{ outcome.failed }} · {{ uiText('跳过') }}
        {{ outcome.skipped }}
      </p>
      <div v-if="outcome.failures.length" class="bulk-rows">
        <p v-for="path in outcome.failures" :key="path">{{ path }}</p>
      </div>
      <button class="primary" @click="close">{{ uiText('完成') }}</button>
    </template>
    <template v-else-if="review">
      <p>
        {{ uiText('预览范围') }} · {{ uiText('文件') }} {{ review.files }} · {{ uiText('目录') }}
        {{ review.directories }} · {{ uiText('跳过') }} {{ review.skipped }}
      </p>
      <p v-if="operation === 'owner'">
        UID {{ owner || '—' }} · GID {{ group || '—' }} ·
        {{ uiText(recursive ? '包含子目录' : '仅所选项目') }}
      </p>
      <div class="bulk-rows">
        <div v-for="row in review.samples" :key="row.path">
          <code>{{ row.path }}</code>
          <small v-if="row.target">→ {{ row.target }}</small>
          <small v-else>UID {{ row.uid ?? '—' }} · GID {{ row.gid ?? '—' }}</small>
        </div>
      </div>
      <small v-if="review.files + review.directories > review.samples.length">
        {{ uiText('仅显示前 100 项，确认后执行完整预览范围。') }}
      </small>
      <p>{{ uiText('开始前再次核验所有项目，已有重名或范围变化时拒绝执行。') }}</p>
      <div class="actions">
        <button :disabled="busy" @click="review = undefined">{{ uiText('返回修改') }}</button>
        <button
          class="primary"
          :disabled="busy || (!review.files && !review.directories)"
          @click="apply"
        >
          {{ uiText('确认批量操作') }}
        </button>
      </div>
    </template>
    <template v-else>
      <template v-if="operation === 'rename'">
        <div class="bulk-pattern">
          <input
            v-model="prefix"
            :aria-label="uiText('名称前缀')"
            :placeholder="uiText('名称前缀')"
            :disabled="busy"
          />
          <input
            v-model="suffix"
            :aria-label="uiText('名称后缀')"
            :placeholder="uiText('名称后缀')"
            :disabled="busy"
          />
          <button :disabled="busy" @click="applyPattern">{{ uiText('应用命名规则') }}</button>
        </div>
        <div class="bulk-rows">
          <label v-for="(item, index) in original" :key="item">
            <span :title="item">{{ item }}</span>
            <input
              v-model="names[index]"
              :aria-label="uiText('新名称') + ' ' + item"
              :disabled="busy"
            />
          </label>
        </div>
      </template>
      <template v-else>
        <label class="field">
          {{ uiText('新的属主 UID') }}
          <input v-model="owner" inputmode="numeric" :disabled="busy" placeholder="1000" />
        </label>
        <label class="field">
          {{ uiText('新的所属组 GID') }}
          <input v-model="group" inputmode="numeric" :disabled="busy" placeholder="1000" />
        </label>
        <p>{{ uiText('留空的 UID 或 GID 保留原值。') }}</p>
        <label>
          <input type="checkbox" v-model="recursive" :disabled="busy" />
          {{ uiText('递归修改目录和其中的文件') }}
        </label>
        <p>{{ uiText('符号链接、特殊文件或特殊权限位项目将跳过。') }}</p>
      </template>
      <div class="actions">
        <button class="ghost" :disabled="busy" @click="close">{{ uiText('取消') }}</button>
        <button class="primary" :disabled="busy || !valid" @click="preview">
          {{ uiText('预览批量操作') }}
        </button>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
.bulk-file-modal {
  width: min(650px, 90vw);
}
.bulk-pattern {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin: 10px 0;
}
.bulk-pattern input {
  flex: 1 1 120px;
  min-width: 100px;
}
.bulk-rows {
  max-height: 320px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 6px;
  margin: 12px 0;
}
.bulk-rows label {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  padding: 5px;
}
.bulk-rows label span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bulk-rows div {
  display: grid;
  gap: 4px;
  border-bottom: 1px solid var(--line);
  padding: 6px;
  overflow-wrap: anywhere;
}
.field {
  display: grid;
  gap: 5px;
  margin: 10px 0;
}
</style>
