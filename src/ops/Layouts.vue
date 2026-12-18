<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { computed, inject, ref } from 'vue'
import { PanelsTopLeft, Trash2 } from 'lucide-vue-next'
import { uid, useSessions } from '../sessions/store'
import { layoutKey, type Layout } from './layout'
import { useOps, type Item, message } from './store'
const api = inject(layoutKey)!,
  ops = useOps(),
  s = useSessions()
const emit = defineEmits<{ close: [] }>()
const all = computed(() => ops.items.filter((i): i is Item<Layout> => i.detail.kind === 'layout'))
const now = computed(api.snapshot)
const name = ref(''),
  err = ref(''),
  busy = ref(false),
  removing = ref<Item<Layout>>()
async function change(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  err.value = ''
  try {
    await action()
  } catch (e) {
    err.value = message(e)
  } finally {
    busy.value = false
  }
}
function save() {
  if (all.value.some((i) => i.name === name.value)) {
    err.value = '请使用其他工作区名称。'
    return
  }
  void change(async () => {
    await ops.put({ id: uid(), rev: 0, name: name.value, detail: now.value })
    name.value = ''
  })
}
function restore(layout: Layout) {
  const n = api.restore(layout)
  if (!n) {
    err.value = '所有关联会话已被删除，未恢复。'
    return
  }
  emit('close')
}
function remove() {
  const target = removing.value
  if (!target) return
  void change(async () => {
    await ops.remove(target)
    await ops.readStartup()
    removing.value = undefined
  })
}
const missing = (l: Layout) =>
  l.tabs.filter((t) => t.startsWith('ssh:') && !s.profiles.some((p) => p.id === t.slice(4))).length
</script>
<template>
  <p>
    {{
      uiText(
        '保留标签顺序、活动标签和分屏比例。恢复时追加离线标签，需逐个点击连接。不会自动登录、启动本地进程、恢复终端正文或历史。',
      )
    }}
  </p>
  <p role="alert" v-if="err">{{ uiMessage(err) }}</p>
  <template v-if="removing">
    <h3>{{ uiText('删除工作区「') }}{{ removing.name }}」？</h3>
    <div class="op-actions">
      <button class="ghost" @click="removing = undefined">{{ uiText('取消') }}</button>
      <button class="danger" :disabled="busy" @click="remove">{{ uiText('确认删除') }}</button>
    </div>
  </template>
  <template v-else>
    <div class="op-row">
      <input class="grow" v-model.trim="name" maxlength="80" :placeholder="uiText('工作区名称')" />
      <span class="counter">{{ now.tabs.length }} {{ uiText('个标签') }}</span>
      <button
        class="primary"
        :disabled="busy || !name || !now.tabs.length || now.tabs.length > 256"
        @click="save"
      >
        {{ uiText('保存当前布局') }}
      </button>
    </div>
    <p v-if="s.tabs.length !== now.tabs.length || now.tabs.length > 256">
      {{ uiText('未保存的临时 SSH 会话将跳过。最多保存 256 个标签。') }}
    </p>
    <div class="op-list">
      <p class="hint" v-if="!all.length">{{ uiText('保存后可随时恢复，也可选作启动布局。') }}</p>
      <div class="op-item" v-for="w in all" :key="w.id">
        <PanelsTopLeft :size="18" />
        <div class="grow">
          <b>{{ w.name }}</b>
          <small class="block">
            {{ w.detail.tabs.length }} {{ uiText('个标签 ·') }}
            {{
              w.detail.split.length
                ? w.detail.split.length > 2
                  ? w.detail.split.length +
                    uiText(' 窗分屏 ') +
                    w.detail.ratio +
                    '% / ' +
                    (w.detail.secondary ?? 50) +
                    '%'
                  : (w.detail.axis === 'vertical' ? uiText('左右') : uiText('上下')) +
                    uiText('分屏 ') +
                    w.detail.ratio +
                    '%'
                : uiText('单窗')
            }}{{
              missing(w.detail)
                ? uiText(' · 跳过已删除的 ') + missing(w.detail) + uiText(' 条')
                : ''
            }}
          </small>
        </div>
        <label class="check">
          <input
            type="checkbox"
            :aria-label="uiText('启动时恢复 ') + w.name"
            :checked="ops.startup === w.id"
            :disabled="busy"
            @change="change(() => ops.setStartup(ops.startup === w.id ? '' : w.id))"
          />
          {{ uiText('启动时恢复') }}
        </label>
        <button :disabled="busy" class="ghost" @click="restore(w.detail)">
          {{ uiText('离线恢复') }}
        </button>
        <button
          class="icon"
          :aria-label="uiText('删除工作区 ') + w.name"
          :disabled="busy"
          @click="removing = w"
        >
          <Trash2 />
        </button>
      </div>
    </div>
  </template>
</template>
