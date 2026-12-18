<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { ref, computed } from 'vue'
import { Puzzle, Trash2 } from 'lucide-vue-next'
import { useOps, type Plugin, type Item, type Rule, message } from './store'
import { uid } from '../sessions/store'
const ops = useOps(),
  preview = ref<Item<Plugin>>(),
  removing = ref<Item<Plugin>>(),
  err = ref(''),
  busy = ref(false)
const total = computed(() =>
  ops.plugins.reduce((n, p) => n + (p.detail.enabled ? p.detail.rules.length : 0), 0),
)
const short = (s: unknown) =>
  typeof s === 'string' && !!s.trim() && s.length <= 80 && !/[\x00-\x1f\x7f]/.test(s)
async function select(event: Event) {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0]
  input.value = ''
  if (!file) return
  err.value = ''
  try {
    if (file.size > 65536) throw Error()
    const m = JSON.parse(await file.text())
    if (
      m.format !== 'TideTerm/log-rules-1' ||
      !short(m.name) ||
      Object.keys(m).length !== 3 ||
      !Array.isArray(m.rules) ||
      !m.rules.length ||
      m.rules.length > 32 ||
      !m.rules.every(
        (r: Rule) =>
          r &&
          Object.keys(r).length === 2 &&
          short(r.contains) &&
          ['错误', '警告', '成功'].includes(r.level),
      )
    )
      throw Error()
    if (ops.plugins.some((i) => i.name === m.name)) {
      err.value = '同名插件已安装，请先卸载旧版。'
      return
    }
    preview.value = {
      id: uid(),
      name: m.name,
      rev: 0,
      detail: { kind: 'plugin', rules: m.rules, enabled: false },
    }
  } catch {
    err.value = '插件格式无效。只接受 64 KiB 内的 JSON 日志规则，禁止额外字段和脚本。'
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
    err.value = message(e)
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
    <h3>{{ uiText('核对规则 ·') }} {{ preview.name }}</h3>
    <div class="op-list">
      <div class="op-item" v-for="(r, i) in preview.detail.rules" :key="i">
        <b class="grow">{{ r.contains }}</b>
        {{ uiMessage(r.level) }}
      </div>
    </div>
    <div class="op-actions">
      <button class="ghost" :disabled="busy" @click="preview = undefined">
        {{ uiText('取消') }}
      </button>
      <button class="primary" :disabled="busy" @click="update(preview, 'install')">
        {{ uiText('安装插件') }}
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
          <b>{{ item.name }}</b>
          <small class="block">
            {{ item.detail.rules.length }} {{ uiText('条规则 ·') }}
            {{ item.detail.enabled ? uiText('已启用') : uiText('已停用') }}
          </small>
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
    <pre>{{
      JSON.stringify(
        {
          format: 'TideTerm/log-rules-1',
          name: '任务队列',
          rules: [{ contains: 'QUEUE_SATURATED', level: '警告' }],
        },
        null,
        2,
      )
    }}</pre>
  </template>
</template>
