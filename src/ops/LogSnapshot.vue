<script setup lang="ts">
import { uiText, uiMessage, uiAction } from '../i18n'
import { inject, ref, computed, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { Search, ChartColumn } from 'lucide-vue-next'
import { captureKey, type Sample, analyze, levels } from './analysis'
import { useSessions } from '../sessions/store'
import { useOps } from './store'
const ops = useOps()
const rules = computed(() =>
  ops.plugins.filter((i) => i.detail.enabled).flatMap((i) => i.detail.rules),
)
const read = inject(captureKey)!
const s = useSessions()
const sample = ref<Sample>(),
  filter = ref('全部'),
  q = ref(''),
  repeats = ref(false),
  page = ref(0)
const saved = ref('')
async function index() {
  if (!sample.value || !s.active) return
  try {
    await invoke('log_import_text', {
      id: { tabId: s.active.tabId, connectionId: s.active.connectionId },
      name: sample.value.scope,
      text: sample.value.lines.join('\n'),
    })
    saved.value = '已保存到实时日志中心'
  } catch {
    saved.value = '日志中心操作失败，请重试'
  }
}
const rows = computed(() => analyze(sample.value?.lines ?? [], rules.value))
const counts = computed(() =>
  levels.map((l) =>
    l === '全部' ? rows.value.length : rows.value.filter((r) => r.level === l).length,
  ),
)
const filtered = computed(() => {
  const term = q.value.toLowerCase()
  const seen = new Set<string>()
  return rows.value.filter((r) => {
    if (
      (filter.value !== '全部' && r.level !== filter.value) ||
      !r.text.toLowerCase().includes(term)
    )
      return false
    if (!repeats.value) return true
    if (r.count < 2 || seen.has(r.text)) return false
    seen.add(r.text)
    return true
  })
})
function refresh() {
  saved.value = ''
  sample.value = read()
  q.value = ''
  filter.value = '全部'
  repeats.value = false
  page.value = 0
}
defineExpose({ refresh })
watch([filter, q, repeats], () => (page.value = 0))
watch(
  () => s.active?.connectionId,
  () => (sample.value = undefined),
)
</script>
<template>
  <div class="op-row">
    <p class="grow">
      {{ uiText('本机分析 ·') }}
      {{ s.active?.dormant ? uiText('请先连接终端') : s.active?.name || uiText('请选择终端') }}
      {{ sample ? ' · ' + uiMessage(sample.scope) : ''
      }}{{ sample?.limited ? uiText(' · 仅显示最近内容') : '' }}
    </p>
    <small v-if="rules.length">
      {{ uiText('插件规则') }} {{ Math.min(128, rules.length) }} {{ uiText('条') }}
    </small>
    <button v-if="sample" class="ghost" @click="sample = undefined">
      {{ uiText('清除快照') }}
    </button>
    <button v-if="sample" @click="index">{{ uiText('保存快照到日志中心') }}</button>
    <button class="primary" :disabled="!s.active || s.active.dormant" @click="refresh">
      <ChartColumn :size="16" />
      {{ uiText('读取终端') }}
    </button>
  </div>
  <p v-if="saved" role="status">{{ uiText(saved) }}</p>
  <div v-if="!sample" class="empty-ops">
    <Search :size="25" />
    <b>{{ uiText('按级别和关键词查看日志') }}</b>
    <p>{{ uiText('优先读取选区，否则读取最近 5,000 行，最多 512 K 个字符。') }}</p>
    <p>{{ uiText('分析内容只保留到离开此页，不写入诊断日志。') }}</p>
  </div>
  <template v-else>
    <div class="op-row stats">
      <button
        v-for="(l, i) in levels"
        :key="l"
        :aria-label="uiAction(l, '日志')"
        :class="{ on: filter === l }"
        @click="filter = l"
      >
        {{ uiMessage(l) }}
        <b>{{ counts[i] }}</b>
      </button>
    </div>
    <div class="op-row">
      <input class="grow" :placeholder="uiText('搜索当前日志')" v-model="q" />
      <label class="check">
        <input type="checkbox" v-model="repeats" />
        {{ uiText('仅看重复内容') }}
      </label>
    </div>
    <div class="op-list log-lines">
      <p class="hint" v-if="!filtered.length">{{ uiText('没有符合条件的日志。') }}</p>
      <div class="log-row" v-for="r in filtered.slice(page * 80, (page + 1) * 80)" :key="r.index">
        <small>{{ r.index }}</small>
        <span :data-severity="r.level">{{ uiMessage(r.level) }}</span>
        <code>{{ r.text }}</code>
        <small v-if="r.count > 1">×{{ r.count }}</small>
      </div>
    </div>
    <div class="op-row">
      <p class="grow">
        {{ uiText('匹配') }} {{ filtered.length }} {{ uiText('条 · 第') }} {{ page + 1 }} /
        {{ Math.max(1, Math.ceil(filtered.length / 80)) }} {{ uiText('页') }}
      </p>
      <button :disabled="!page" @click="page--">{{ uiText('上一页') }}</button>
      <button :disabled="(page + 1) * 80 >= filtered.length" @click="page++">
        {{ uiText('下一页') }}
      </button>
    </div>
  </template>
</template>
<style scoped>
.stats button {
  border: 1px solid var(--line);
  border-radius: 6px;
  flex: 1;
  padding: 8px;
}
.stats b {
  font-size: 16px;
}
.log-lines {
  background: light-dark(#f4f7fa, #0c131d);
  user-select: text;
}
.log-row {
  display: grid;
  grid-template-columns: 38px 33px minmax(0, 1fr) 40px;
  padding: 8px 12px;
  border-bottom: 1px solid light-dark(#c7d4e1, #233043);
  gap: 6px;
}
.log-row code {
  font:
    13px/1.5 Consolas,
    'Microsoft YaHei UI',
    monospace;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
[data-severity='错误'] {
  color: light-dark(#a9323c, #ff9393);
}
[data-severity='警告'] {
  color: light-dark(#835915, #ffcb6b);
}
[data-severity='成功'] {
  color: light-dark(#14654d, #7ae6c4);
}
</style>
