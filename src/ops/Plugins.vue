<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { ref, computed } from 'vue'
import { Puzzle, Trash2 } from 'lucide-vue-next'
import {
  useOps,
  type Plugin,
  type Item,
  type Rule,
  type PluginCompletion,
  type PluginTool,
  message,
} from './store'
import { useSessions } from '../sessions/store'
import { permitted } from '../terminal/privacy'
import { isReadOnly } from '../ipc'
const emit = defineEmits<{ attach: [connection: string, command: string] }>()
const sessions = useSessions()
const toolPreview = ref<{ name: string; command: string; help: string }>()
function attach() {
  const tab = sessions.active,
    tool = toolPreview.value
  if (
    tab?.target.type === 'ssh' &&
    tab.phase === 'online' &&
    !tab.masked &&
    !isReadOnly(tab.target) &&
    tool
  ) {
    emit('attach', tab.connectionId, tool.command)
    toolPreview.value = undefined
  }
}
import { uid } from '../sessions/store'
const ops = useOps(),
  preview = ref<Item<Plugin>>(),
  removing = ref<Item<Plugin>>(),
  changing = ref(''),
  err = ref(''),
  busy = ref(false)
const total = computed(() =>
  ops.plugins.reduce((n, p) => n + (p.detail.enabled ? p.detail.rules.length : 0), 0),
)
const short = (s: unknown, max = 80) =>
  typeof s === 'string' && !!s.trim() && s.length <= max && !/[\x00-\x1f\x7f]/.test(s)
const version = (v: unknown) =>
  typeof v === 'string' &&
  /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v) &&
  v.split('.').every((s) => Number(s) <= 65535)
const rule = (r: Rule) =>
  r &&
  Object.keys(r).length === 2 &&
  short(r.contains) &&
  ['错误', '警告', '成功'].includes(r.level)
const completion = (c: PluginCompletion) =>
  c && Object.keys(c).length === 2 && short(c.text, 512) && permitted(c.text) && short(c.help, 160)
const tool = (t: PluginTool) =>
  t &&
  Object.keys(t).length === 3 &&
  short(t.name) &&
  short(t.command, 512) &&
  permitted(t.command) &&
  short(t.help, 160)
async function select(event: Event) {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0]
  input.value = ''
  if (!file) return
  err.value = ''
  try {
    if (file.size > 65536) throw Error()
    const m = JSON.parse(await file.text())
    const legacy = m.format === 'TideTerm/log-rules-1'
    const newer = m.format === 'TideTerm/plugin-2'
    const allowed = newer
      ? ['format', 'name', 'version', 'rules', 'completions', 'tools']
      : ['format', 'name', 'rules']
    if (
      (!legacy && !newer) ||
      !short(m.name) ||
      Object.keys(m).some((k) => !allowed.includes(k)) ||
      (newer && !version(m.version))
    )
      throw Error()
    const rules = m.rules ?? [],
      completions = newer ? (m.completions ?? []) : [],
      tools = newer ? (m.tools ?? []) : []
    if (
      !Array.isArray(rules) ||
      rules.length > 32 ||
      !rules.every(rule) ||
      !Array.isArray(completions) ||
      completions.length > 32 ||
      !completions.every(completion) ||
      !Array.isArray(tools) ||
      tools.length > 16 ||
      !tools.every(tool) ||
      (!rules.length && !completions.length && !tools.length)
    )
      throw Error()
    const existing = ops.plugins.find((i) => i.name === m.name)
    if (existing && (!newer || existing.detail.version === m.version)) {
      err.value = '同名插件已安装，请先卸载旧版。'
      return
    }
    changing.value = existing ? existing.detail.version || '1.0.0' : ''
    preview.value = {
      id: existing?.id ?? uid(),
      name: m.name,
      rev: existing?.rev ?? 0,
      detail: {
        kind: 'plugin',
        rules,
        enabled: false,
        ...(newer ? { version: m.version, completions, tools } : {}),
      },
    }
  } catch {
    err.value = '插件格式无效。请核对 JSON 版本、字段和命令限制。'
  }
}
async function update(item: Item<Plugin>, mode: 'toggle' | 'install' | 'remove') {
  if (busy.value) return
  busy.value = true
  err.value = ''
  try {
    if (mode === 'remove') await ops.remove(item)
    else if (mode === 'install') await ops.put(item)
    else {
      if (!item.detail.enabled && total.value + item.detail.rules.length > 128) {
        err.value = '启用中的规则不能超过 128 条。'
        return
      }
      await ops.put({ ...item, detail: { ...item.detail, enabled: !item.detail.enabled } })
    }
    removing.value = preview.value = undefined
  } catch (e) {
    err.value = e === 'pluginLimit' ? '已启用插件超过规则、补全或工具数量上限。' : message(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <p>
    {{
      uiText(
        '日志插件使用本机文字匹配，无脚本、文件访问或网络能力。内置分级优先，未分类行按首条匹配规则标记。安装后须手动启用。',
      )
    }}
  </p>
  <p role="alert" v-if="err">{{ uiMessage(err) }}</p>
  <template v-if="preview">
    <h3>
      {{ uiText('核对规则 ·') }} {{ preview.name }}
      <small v-if="preview.detail.version">v{{ preview.detail.version }}</small>
    </h3>
    <p v-if="changing">
      {{ uiText('更新插件后需要重新启用') }} · {{ changing }} → {{ preview.detail.version }}
    </p>
    <div class="op-list">
      <div class="op-item" v-for="(r, i) in preview.detail.rules" :key="i">
        <b class="grow">{{ r.contains }}</b>
        {{ uiMessage(r.level) }}
      </div>
    </div>
    <div v-if="preview.detail.completions?.length || preview.detail.tools?.length" class="op-list">
      <div class="op-item" v-for="c in preview.detail.completions" :key="c.text">
        <small>{{ uiText('命令补全') }}</small>
        <code class="grow">{{ c.text }}</code>
        <span>{{ c.help }}</span>
      </div>
      <div class="op-item" v-for="t in preview.detail.tools" :key="t.name">
        <small>{{ uiText('运维工具') }}</small>
        <b>{{ t.name }}</b>
        <code class="grow">{{ t.command }}</code>
        <span>{{ t.help }}</span>
      </div>
    </div>
    <div class="op-actions">
      <button class="ghost" :disabled="busy" @click="preview = undefined">
        {{ uiText('取消') }}
      </button>
      <button class="primary" :disabled="busy" @click="update(preview, 'install')">
        {{ uiText(changing ? '更新插件' : '安装插件') }}
      </button>
    </div>
  </template>
  <template v-else-if="removing">
    <h3>{{ uiText('卸载插件「') }}{{ removing.name }}」？</h3>
    <div class="op-actions">
      <button class="ghost" @click="removing = undefined">{{ uiText('取消') }}</button>
      <button class="danger" :disabled="busy" @click="update(removing, 'remove')">
        {{ uiText('确认卸载') }}
      </button>
    </div>
  </template>
  <template v-else>
    <div class="op-row">
      <input
        type="file"
        :aria-label="uiText('选择插件文件')"
        accept=".json"
        :disabled="busy"
        @change="select"
      />
      <span class="grow"></span>
      <span class="counter">{{ total }} {{ uiText('/ 128 条已启用') }}</span>
    </div>
    <div class="op-list">
      <div class="op-item" v-for="item in ops.plugins" :key="item.id">
        <Puzzle :size="18" />
        <div class="grow">
          <b>
            {{ item.name }}
            <small v-if="item.detail.version">v{{ item.detail.version }}</small>
          </b>
          <small class="block">
            {{ item.detail.rules.length }} {{ uiText('条规则 ·') }}
            {{ item.detail.enabled ? uiText('已启用') : uiText('已停用') }}
          </small>
          <small v-if="item.detail.version">
            {{ item.detail.completions?.length || 0 }} {{ uiText('条补全') }} ·
            {{ item.detail.tools?.length || 0 }} {{ uiText('个工具') }}
          </small>
        </div>
        <div v-if="item.detail.enabled && item.detail.tools?.length">
          <button v-for="t in item.detail.tools" :key="t.name" @click="toolPreview = t">
            {{ t.name }}
          </button>
        </div>
        <button class="ghost" :disabled="busy" @click="update(item, 'toggle')">
          {{ item.detail.enabled ? uiText('停用') : uiText('启用') }}
        </button>
        <button
          class="icon"
          :disabled="busy"
          :aria-label="uiText('卸载 ') + item.name"
          @click="removing = item"
        >
          <Trash2 />
        </button>
      </div>
      <p class="hint" v-if="!ops.plugins.length">
        {{ uiText('尚未安装插件。可照下方示例创建 UTF-8 JSON 文件，每个插件最多 32 条规则。') }}
      </p>
    </div>
    <div v-if="toolPreview" class="op-list">
      <div class="op-item">
        <b>{{ toolPreview.name }}</b>
        <code class="grow">{{ toolPreview.command }}</code>
        <small>{{ toolPreview.help }}</small>
      </div>
      <div class="op-actions">
        <button @click="toolPreview = undefined">{{ uiText('取消') }}</button>
        <button
          class="primary"
          :disabled="
            sessions.active?.target.type !== 'ssh' ||
            sessions.active.phase !== 'online' ||
            sessions.active.masked ||
            isReadOnly(sessions.active.target)
          "
          @click="attach"
        >
          {{ uiText('确认并填入命令栏') }}
        </button>
      </div>
    </div>
    <pre>{{
      JSON.stringify(
        {
          format: 'TideTerm/plugin-2',
          name: '任务队列',
          version: '1.0.0',
          rules: [{ contains: 'QUEUE_SATURATED', level: '警告' }],
          completions: [{ text: 'queue status', help: '查看任务队列' }],
          tools: [{ name: '队列状态', command: 'queue status', help: '填入命令栏待确认' }],
        },
        null,
        2,
      )
    }}</pre>
  </template>
</template>
