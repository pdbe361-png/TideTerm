<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { computed, onMounted, ref } from 'vue'
import { ArrowUpFromLine, ArrowDownToLine, Folder } from 'lucide-vue-next'
import { fmt } from './browser'
import type { Job } from './queue'
const props = defineProps<{
  plan: { upload: boolean; destination: string; jobs?: Job[]; error?: string }
  endpoint: string
}>()
const emit = defineEmits<{ cancel: []; confirm: [] }>()
const dialog = ref<HTMLDialogElement>()
const shown = ref(200)
const totals = computed(() =>
  (props.plan.jobs ?? []).reduce(
    (acc, t) => {
      if (t.dir) acc.dirs++
      else {
        acc.files++
        acc.bytes += t.size ?? 0
      }
      return acc
    },
    { files: 0, dirs: 0, bytes: 0 },
  ),
)
onMounted(() => dialog.value?.showModal())
</script>
<template>
  <dialog
    ref="dialog"
    class="panel plan"
    :aria-label="uiText('批量传输预览')"
    @cancel.prevent="emit('cancel')"
  >
    <h2>
      <component :is="plan.upload ? ArrowUpFromLine : ArrowDownToLine" :size="18" />
      {{ plan.upload ? uiText('上传') : uiText('下载') }}{{ uiText('预览') }}
    </h2>
    <div class="endpoint">{{ endpoint }}</div>
    <div class="break-all">
      {{ plan.upload ? uiText('远程目录') : uiText('本地目录') }} · {{ plan.destination }}
    </div>
    <p v-if="plan.error" role="alert">{{ uiMessage(plan.error) }}</p>
    <template v-else-if="plan.jobs">
      <strong>
        {{ totals.files }} {{ uiText('个文件 ·') }} {{ totals.dirs }} {{ uiText('个目录 ·') }}
        {{ fmt(totals.bytes) }}
      </strong>
      <div class="manifest">
        <div v-for="j in plan.jobs.slice(0, shown)" :key="j.remote">
          <Folder v-if="j.dir" :size="14" />
          <span>
            {{ plan.upload ? j.local : j.remote }}
            <br />
            <small>→ {{ plan.upload ? j.remote : j.local }}</small>
          </span>
          <small v-if="!j.dir">{{ fmt(j.size || 0) }}</small>
        </div>
        <button v-if="plan.jobs.length > shown" class="ghost w-full py-2" @click="shown += 200">
          {{ uiText('显示更多任务') }} · {{ shown }}/{{ plan.jobs.length }}
        </button>
      </div>
      <p>{{ uiText('同名文件会逐项询问。取消预览不会创建目录或写入文件。') }}</p>
    </template>
    <p v-else>{{ uiText('正在核对路径和统计大小…') }}</p>
    <div class="actions">
      <button autofocus class="ghost" @click="emit('cancel')">{{ uiText('取消') }}</button>
      <button
        class="primary"
        :disabled="!plan.jobs?.length || !!plan.error"
        @click="emit('confirm')"
      >
        {{ uiText('确认加入队列') }}
      </button>
    </div>
  </dialog>
</template>
<style scoped>
.plan {
  margin: auto;
  width: min(620px, 89vw);
  color: light-dark(#225b83, #d3e0ee);
  max-height: 86vh;
}
.plan::backdrop {
  background: #030913bb;
}
h2,
.manifest > div {
  display: flex;
  align-items: center;
  gap: 10px;
}
h2 svg {
  color: var(--mint);
}
.manifest {
  overflow: auto;
  min-height: 50px;
  background: var(--bg);
  border-radius: 7px;
}
.manifest > div {
  border-bottom: 1px solid var(--line);
  padding: 9px 12px;
}
.manifest span {
  flex: 1;
  overflow-wrap: anywhere;
}
small {
  color: var(--soft);
  font-size: 12px;
}
[role='alert'] {
  color: light-dark(#835915, #ffc398);
}
</style>
