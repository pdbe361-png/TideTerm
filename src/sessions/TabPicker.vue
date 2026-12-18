<script setup lang="ts">
import { uiMessage } from '../i18n'
import { computed, onMounted, ref, watch } from 'vue'
import { Search, X, CornerDownLeft, ArrowDownUp, LockKeyhole } from 'lucide-vue-next'
import { useSessions } from './store'
import { displayTabName, matchesTab, tabAddress, tabStatus } from './navigation'
import { uiText } from '../i18n'

const emit = defineEmits<{ select: [id: string]; cancel: [] }>()
const s = useSessions()
const dialog = ref<HTMLDialogElement>()
const query = ref('')
const cursor = ref(s.activeId)
const rows = computed(() => {
  // Display the actual endpoint of an open connection, even if its saved profile was edited.
  const groups = new Map(s.profiles.map((p) => [p.id, p.group || uiText('未分组')]))
  return s.tabs.map((t, i) => {
    const group =
      t.target.type === 'ssh' ? (groups.get(t.target.profile.id) ?? uiText('临时会话')) : ''
    return {
      id: t.tabId,
      name: displayTabName(t),
      number: i + 1,
      group,
      address: tabAddress(t),
      status: tabStatus(t),
      phase: t.dormant ? 'idle' : t.phase,
      protected: t.protected,
    }
  })
})
const results = computed(() => {
  const terms = query.value.trim().toLowerCase().split(/\s+/)
  return rows.value.filter((r) =>
    matchesTab([r.name, r.address, r.group, r.status].join(' '), r.number, terms),
  )
})
const selected = computed(
  () => results.value.find((r) => r.id === cursor.value) ?? results.value[0],
)
watch(query, () => {
  cursor.value = results.value[0]?.id ?? ''
})
const reveal = () =>
  dialog.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
watch(selected, reveal, { flush: 'post' })
onMounted(() => {
  dialog.value?.showModal()
  reveal()
})
function dismiss() {
  // Close before Vue detaches the dialog so the original input gets focus back.
  dialog.value?.close()
  emit('cancel')
}
function key(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229) return
  if (e.key === 'Enter') {
    e.preventDefault()
    if (selected.value && !e.repeat) emit('select', selected.value.id)
    return
  }
  const dir = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
  if (!dir || !selected.value) return
  e.preventDefault()
  const all = results.value
  cursor.value = all[(all.indexOf(selected.value) + dir + all.length) % all.length].id
}
</script>
<template>
  <dialog
    ref="dialog"
    :aria-label="uiText('切换已打开的标签')"
    class="tab-picker"
    @cancel.prevent="dismiss"
  >
    <div class="prompt">
      <Search :size="19" />
      <input
        autofocus
        autocomplete="off"
        spellcheck="false"
        v-model="query"
        role="combobox"
        :aria-label="uiText('搜索已打开的标签')"
        aria-expanded="true"
        aria-controls="tab-results"
        :aria-activedescendant="selected && 'option-' + selected.id"
        :placeholder="uiText('搜索标签名称、分组、用户、地址或 #序号')"
        @keydown="key"
      />
      <button class="icon" :aria-label="uiText('关闭标签搜索')" @click="dismiss"><X /></button>
    </div>
    <div class="caption">
      <span>{{ uiText('已打开的标签') }}</span>
      <span aria-live="polite">{{ results.length }} / {{ rows.length }}</span>
    </div>
    <div id="tab-results" role="listbox" :aria-label="uiText('匹配的标签')">
      <button
        v-for="r in results"
        :key="r.id"
        :id="'option-' + r.id"
        role="option"
        tabindex="-1"
        :aria-selected="r.id === selected?.id"
        @click="emit('select', r.id)"
      >
        <span class="serial">#{{ r.number }}</span>
        <div class="identity">
          <strong class="truncate">{{ r.name }}</strong>
          <small class="truncate" :title="r.address">
            {{ r.address }}{{ r.group ? '  ·  ' + r.group : '' }}
          </small>
        </div>
        <LockKeyhole
          v-if="r.protected"
          :size="14"
          :aria-label="uiText('已保护')"
          class="text-amber-300"
        />
        <span v-if="r.id === s.activeId" class="current">{{ uiText('当前') }}</span>
        <i class="dot" :class="r.phase"></i>
        <span>{{ uiMessage(r.status) }}</span>
      </button>
    </div>
    <p v-if="!results.length" role="status">
      {{ rows.length ? uiText('没有匹配的标签') : uiText('还没有打开的标签') }}
    </p>
    <div class="hints">
      <ArrowDownUp :size="13" />
      {{ uiText('选择') }}
      <CornerDownLeft :size="14" />
      {{ uiText('切换') }}
      <span class="grow"></span>
      {{ uiText('仅切换标签，不会新建连接') }}
    </div>
  </dialog>
</template>
<style scoped>
.tab-picker {
  margin: 10vh auto auto;
  width: min(570px, 88vw);
  padding: 0;
  border-radius: 13px;
  border: 1px solid light-dark(#c7d4e1, #364658);
  color: light-dark(#225b83, #dce7f3);
  background: light-dark(#f4f7fa, #141c27);
  box-shadow: 0 20px 80px #0009;
}
.tab-picker::backdrop {
  background: #050b15a6;
}
.prompt,
.caption,
.hints,
[role='option'] {
  display: flex;
  align-items: center;
  gap: 11px;
}
.prompt {
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
  color: var(--mint);
}
.prompt input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: none;
  outline: 0;
  padding: 6px 0;
  font-size: 15px;
  color: light-dark(#225b83, #f1f6ff);
}
.caption,
.hints {
  font-size: 12px;
  color: var(--soft);
  padding: 12px 19px;
  justify-content: space-between;
}
.hints {
  border-top: 1px solid var(--line);
  gap: 6px;
}
.hints svg:nth-child(2) {
  margin-left: 10px;
}
#tab-results {
  overflow: auto;
  max-height: min(405px, 52vh);
  padding: 0 8px 8px;
}
[role='option'] {
  font-size: 12px;
  padding: 10px 15px 10px 8px;
  text-align: left;
  width: 100%;
  border-radius: 7px;
  color: light-dark(#33485d, #b1bfd0);
}
[role='option']:hover {
  background: light-dark(#e9f0f6, #1b293b);
}
[role='option'][aria-selected='true'] {
  background: light-dark(#e9f0f6, #203b3d);
  color: light-dark(#14654d, #91ebd6);
  box-shadow: inset 2px 0 var(--mint);
}
.identity {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 2px;
}
.identity strong {
  color: light-dark(#225b83, #e5edf7);
  font-size: 14px;
  font-weight: 550;
}
.identity small,
.serial {
  color: light-dark(#33485d, #9caec2);
  font-size: 12px;
}
.serial {
  font-family: Consolas, monospace;
  width: 37px;
  text-align: center;
}
.current {
  color: var(--mint);
  margin-right: 6px;
}
p {
  padding: 18px 18px 34px;
  color: var(--soft);
  text-align: center;
}
</style>
