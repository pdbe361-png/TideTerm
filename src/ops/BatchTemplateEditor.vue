<script setup lang="ts">
import { computed, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { uid } from '../sessions/store'
import type { Profile } from '../ipc'
import {
  batchError,
  defaultTemplate,
  type BatchCatalog,
  type TemplateSet,
  type TaskTemplate,
  type Parameter,
} from './batchModel'

const props = defineProps<{ items: BatchCatalog[]; targets: Profile[]; busy: boolean }>()
const emit = defineEmits<{ reload: [] }>()
const template = defineModel<TaskTemplate>('template', { required: true }),
  name = defineModel<string>('name', { required: true }),
  templateId = defineModel<string>('templateId', { required: true }),
  values = defineModel<Record<string, string>>('values', { required: true }),
  overrides = defineModel<Record<string, Record<string, string>>>('overrides', { required: true })
const templates = computed(() =>
  props.items.filter((item): item is BatchCatalog<TemplateSet> => item.detail.kind === 'template'),
)
const error = ref(''),
  notice = ref(''),
  saving = ref(false),
  overrideId = ref('')
const kinds = [
  ['text', '文本'],
  ['integer', '整数'],
  ['choice', '选项'],
  ['boolean', '布尔'],
  ['secret', '敏感参数'],
] as const
const overrideTarget = computed(() => props.targets.find((p) => p.id === overrideId.value))
const clearValues = () => {
  values.value = {}
  overrides.value = {}
}
function load() {
  const saved = templates.value.find((p) => p.id === templateId.value)
  template.value = saved ? JSON.parse(JSON.stringify(saved.detail.template)) : defaultTemplate()
  name.value = saved?.name ?? ''
  clearValues()
  notice.value = ''
  error.value = ''
}
function add() {
  if (template.value.parameters.length >= 16) return
  let n = template.value.parameters.length + 1
  while (template.value.parameters.some((p) => p.name === 'ARG' + n)) n++
  template.value.parameters.push({
    name: 'ARG' + n,
    label: 'ARG' + n,
    kind: 'text',
    default: '',
    choices: [],
    required: true,
  })
}
function remove(index: number) {
  template.value.parameters.splice(index, 1)
  clearValues()
}
function rename(p: Parameter, event: Event) {
  const name = (event.target as HTMLInputElement).value.toUpperCase().replace(/[^A-Z0-9_]/g, '')
  p.name = name
  clearValues()
}
function changeKind(p: Parameter) {
  p.default = ''
  p.choices = []
  clearValues()
}
function setOverride(id: string, p: Parameter, active: boolean) {
  const next = { ...(overrides.value[id] ?? {}) }
  if (active) next[p.name] = values.value[p.name] ?? p.default
  else delete next[p.name]
  overrides.value = { ...overrides.value, [id]: next }
}
function saveValue(p: Parameter, value: string, id?: string) {
  if (id) {
    overrides.value = {
      ...overrides.value,
      [id]: { ...(overrides.value[id] ?? {}), [p.name]: value },
    }
  } else values.value = { ...values.value, [p.name]: value }
}
async function save(asNew = false) {
  if (saving.value || props.busy || !name.value.trim() || !template.value.body.trim()) return
  saving.value = true
  error.value = ''
  notice.value = ''
  const prior = asNew ? undefined : templates.value.find((p) => p.id === templateId.value)
  try {
    const item = await invoke<BatchCatalog<TemplateSet>>('batch_catalog_put', {
      item: {
        id: prior?.id ?? uid(),
        name: name.value.trim(),
        rev: prior?.rev ?? 0,
        detail: { kind: 'template', template: template.value },
      },
    })
    templateId.value = item.id
    emit('reload')
    notice.value = '任务模板已保存'
  } catch (e) {
    error.value = batchError(e)
  } finally {
    saving.value = false
  }
}
async function removeTemplate() {
  const prior = templates.value.find((p) => p.id === templateId.value)
  if (!prior || props.busy || saving.value) return
  saving.value = true
  error.value = ''
  try {
    await invoke('batch_catalog_delete', { id: prior.id, rev: prior.rev })
    templateId.value = ''
    emit('reload')
    notice.value = '任务模板已删除'
  } catch (e) {
    error.value = batchError(e)
  } finally {
    saving.value = false
  }
}
</script>
<template>
  <section class="batch-template" :aria-label="uiText('任务模板')">
    <div class="op-row wrap">
      <select
        v-model="templateId"
        :aria-label="uiText('已保存任务模板')"
        :disabled="busy"
        @change="load"
      >
        <option value="">{{ uiText('新建任务模板') }}</option>
        <option v-for="item in templates" :key="item.id" :value="item.id">{{ item.name }}</option>
      </select>
      <input
        v-model="name"
        :aria-label="uiText('任务名称')"
        :placeholder="uiText('任务名称')"
        maxlength="80"
        class="grow"
        :disabled="busy"
      />
      <select v-model="template.mode" :aria-label="uiText('任务类型')" :disabled="busy">
        <option value="command">{{ uiText('单行命令') }}</option>
        <option value="script">{{ uiText('POSIX 脚本') }}</option>
      </select>
      <button :disabled="busy || saving || !name.trim() || !template.body.trim()" @click="save()">
        {{ uiText('保存任务模板') }}
      </button>
      <button
        v-if="templateId"
        :disabled="busy || saving || !name.trim() || !template.body.trim()"
        @click="save(true)"
      >
        {{ uiText('另存模板') }}
      </button>
      <button v-if="templateId" :disabled="busy || saving" @click="removeTemplate">
        {{ uiText('删除任务模板') }}
      </button>
    </div>
    <p v-if="notice" role="status">{{ uiText(notice) }}</p>
    <p v-if="error" role="alert">{{ uiText(error) }}</p>
    <textarea
      v-model="template.body"
      :aria-label="uiText('任务脚本')"
      :placeholder="uiText('输入要执行的命令或 Shell 脚本')"
      rows="5"
      spellcheck="false"
      :disabled="busy"
    ></textarea>
    <p>
      <code>"$TIDE_TARGET_HOST"</code>
      、
      <code>"$TIDE_TARGET_USER"</code>
      、
      <code>"$TIDE_TARGET_NAME"</code>
      {{ uiText('由目标自动展开。参数使用') }}
      <code>"$TIDE_PARAM_NAME"</code>
      {{ uiText('引用，敏感参数在运行时输入。') }}
    </p>
    <details class="parameter-section" :open="template.parameters.length > 0 || undefined">
      <summary>{{ uiText('参数定义') }} · {{ template.parameters.length }}</summary>
      <div v-for="(p, i) in template.parameters" :key="i" class="parameter-row">
        <input
          :value="p.name"
          maxlength="32"
          :aria-label="uiText('参数标识') + ' ' + (i + 1)"
          placeholder="NAME"
          :disabled="busy"
          @input="rename(p, $event)"
        />
        <input
          v-model="p.label"
          maxlength="80"
          :aria-label="uiText('参数名称') + ' ' + (i + 1)"
          :placeholder="uiText('参数名称')"
          :disabled="busy"
        />
        <select
          v-model="p.kind"
          :aria-label="uiText('参数类型') + ' ' + (i + 1)"
          :disabled="busy"
          @change="changeKind(p)"
        >
          <option v-for="[key, label] in kinds" :key="key" :value="key">{{ uiText(label) }}</option>
        </select>
        <input
          v-if="p.kind === 'choice'"
          :value="p.choices.join(',')"
          :aria-label="uiText('参数选项') + ' ' + (i + 1)"
          :placeholder="uiText('逗号分隔选项')"
          :disabled="busy"
          @input="
            p.choices = ($event.target as HTMLInputElement).value
              .split(/[,，]/)
              .map((v) => v.trim())
              .filter(Boolean)
          "
        />
        <input
          v-if="p.kind !== 'secret'"
          v-model="p.default"
          :aria-label="uiText('默认值') + ' ' + (i + 1)"
          :placeholder="uiText('默认值')"
          maxlength="2048"
          :disabled="busy"
        />
        <label>
          <input v-model="p.required" type="checkbox" :disabled="busy" />
          {{ uiText('必填') }}
        </label>
        <button :disabled="busy" @click="remove(i)">{{ uiText('移除参数') }}</button>
      </div>
      <button :disabled="busy || template.parameters.length >= 16" @click="add">
        + {{ uiText('添加参数') }}
      </button>
    </details>
    <template v-if="template.parameters.length">
      <div class="runtime-values">
        <label v-for="p in template.parameters" :key="p.name" class="field">
          <span>
            {{ p.label || p.name }}
            <code>{{ p.name }}</code>
            <span v-if="p.required">*</span>
          </span>
          <select
            v-if="p.kind === 'choice' || p.kind === 'boolean'"
            :aria-label="uiText('运行参数') + ' ' + p.name"
            :value="values[p.name] ?? p.default"
            :disabled="busy"
            @change="saveValue(p, ($event.target as HTMLSelectElement).value)"
          >
            <option value="">{{ uiText('请选择') }}</option>
            <option
              v-for="choice in p.kind === 'boolean' ? ['true', 'false'] : p.choices"
              :key="choice"
            >
              {{ choice }}
            </option>
          </select>
          <input
            v-else
            :type="p.kind === 'secret' ? 'password' : 'text'"
            :aria-label="uiText('运行参数') + ' ' + p.name"
            :value="values[p.name] ?? p.default"
            :disabled="busy"
            maxlength="2048"
            autocomplete="off"
            @input="saveValue(p, ($event.target as HTMLInputElement).value)"
          />
        </label>
      </div>
      <details v-if="targets.length">
        <summary>{{ uiText('按目标覆盖参数') }}</summary>
        <select v-model="overrideId" :aria-label="uiText('参数覆盖目标')" :disabled="busy">
          <option value="">{{ uiText('选择目标') }}</option>
          <option v-for="p in targets" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <div class="runtime-values" v-if="overrideTarget">
          <div v-for="p in template.parameters" :key="p.name" class="field">
            <label>
              <input
                type="checkbox"
                :aria-label="uiText('覆盖参数') + ' ' + p.name"
                :checked="Object.hasOwn(overrides[overrideId] ?? {}, p.name)"
                :disabled="busy"
                @change="setOverride(overrideId, p, ($event.target as HTMLInputElement).checked)"
              />
              {{ p.label || p.name }}
            </label>
            <template v-if="Object.hasOwn(overrides[overrideId] ?? {}, p.name)">
              <select
                v-if="p.kind === 'choice' || p.kind === 'boolean'"
                :aria-label="uiText('目标参数') + ' ' + p.name"
                :value="overrides[overrideId]?.[p.name] ?? ''"
                :disabled="busy"
                @change="saveValue(p, ($event.target as HTMLSelectElement).value, overrideId)"
              >
                <option value="">{{ uiText('请选择') }}</option>
                <option
                  v-for="choice in p.kind === 'boolean' ? ['true', 'false'] : p.choices"
                  :key="choice"
                >
                  {{ choice }}
                </option>
              </select>
              <input
                v-else
                :type="p.kind === 'secret' ? 'password' : 'text'"
                :aria-label="uiText('目标参数') + ' ' + p.name"
                :value="overrides[overrideId]?.[p.name] ?? ''"
                :disabled="busy"
                autocomplete="off"
                maxlength="2048"
                @input="saveValue(p, ($event.target as HTMLInputElement).value, overrideId)"
              />
            </template>
          </div>
        </div>
      </details>
    </template>
  </section>
</template>
<style scoped>
.batch-template {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.wrap,
.parameter-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}
.parameter-section,
.batch-template details {
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 9px;
}
.parameter-row {
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
}
.parameter-row input:not([type='checkbox']) {
  width: 125px;
  flex: 1;
  min-width: 100px;
}
.parameter-row label {
  display: flex;
  gap: 4px;
  align-items: center;
}
.runtime-values {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(205px, 1fr));
  gap: 10px;
  padding: 8px 0;
}
.batch-template textarea {
  resize: vertical;
  min-height: 90px;
  width: 100%;
  font-family: Consolas, monospace;
}
.parameter-section > button {
  margin-top: 6px;
}
.batch-template details summary {
  cursor: pointer;
  margin-bottom: 6px;
}
</style>
