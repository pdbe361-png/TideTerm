<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { Copy, FilePenLine, RefreshCw, X } from 'lucide-vue-next'
import { uiText } from '../i18n'
import { copyText } from '../stability/clipboard'
import { editError, editStatus, type ExternalEdit } from './externalEdits'
import type { ExternalEditor } from './external-editor'

const props = defineProps<{
  rows: ExternalEdit[]
  editor: ExternalEditor
  finish: (token: string) => Promise<boolean>
  retry: (token: string) => Promise<unknown>
  reopen: (token: string, editor: ExternalEditor) => Promise<unknown>
}>()
const emit = defineEmits<{ close: []; notify: [message: string] }>()
const box = ref<HTMLDialogElement>()
const busy = ref(''),
  error = ref('')
const failed = computed(
  () =>
    props.rows.filter((row) => ['conflict', 'error', 'localError', 'offline'].includes(row.status))
      .length,
)
const name = (row: ExternalEdit) => row.path.slice(row.path.lastIndexOf('/') + 1)
function stamp(value: number) {
  return new Date(value).toLocaleTimeString()
}
async function act(row: ExternalEdit, action: 'finish' | 'retry' | 'reopen' | 'copy') {
  if (busy.value) return
  busy.value = row.token
  error.value = ''
  try {
    if (action === 'finish') {
      const retained = await props.finish(row.token)
      emit('notify', retained ? '已结束编辑，未回传改动已保留为本机草稿。' : '已结束外部编辑。')
    } else if (action === 'retry') await props.retry(row.token)
    else if (action === 'reopen') await props.reopen(row.token, props.editor)
    else {
      await copyText(row.localPath)
      emit('notify', '路径已复制')
    }
  } catch (reason) {
    error.value = editError(reason)
  } finally {
    busy.value = ''
  }
}
onMounted(() => box.value?.showModal())
</script>
<template>
  <dialog
    ref="box"
    class="panel file-modal external-edit-center"
    :aria-label="uiText('外部编辑')"
    @cancel.prevent="emit('close')"
  >
    <header class="flex items-center gap-2">
      <FilePenLine :size="19" class="center-icon" />
      <h2 class="grow">{{ uiText('外部编辑') }}</h2>
      <button class="icon" :aria-label="uiText('关闭外部编辑')" @click="emit('close')">
        <X />
      </button>
    </header>
    <div class="edit-summary">
      <span>
        {{ uiText('正在监听') }}
        <b>{{ rows.length }}</b>
      </span>
      <span v-if="failed" class="warning">
        {{ uiText('待处理') }}
        <b>{{ failed }}</b>
      </span>
    </div>
    <p class="muted">
      {{
        uiText(
          '在本地编辑器保存文件，TideTerm 会自动核对远程版本并回传。完成后可结束编辑；未同步的改动将保留为本机草稿。',
        )
      }}
    </p>
    <p v-if="error" role="alert" class="warning">{{ error }}</p>
    <p v-if="!rows.length" class="empty">
      {{ uiText('暂无外部编辑文件。双击远程文本文件开始编辑。') }}
    </p>
    <div class="edit-list" v-else>
      <article
        v-for="row in rows"
        :key="row.token"
        :data-edit-token="row.token"
        class="external-edit-row"
      >
        <div class="flex items-center gap-2">
          <strong class="grow truncate" :title="row.path">{{ name(row) }}</strong>
          <span :data-edit-status="row.status" class="edit-status" :class="row.status">
            {{ editStatus(row) }}
          </span>
        </div>
        <div class="muted edit-path" :title="row.label + ' ' + row.path">
          {{ row.label }} · {{ row.path }}
        </div>
        <div class="local-copy">
          <code :title="row.localPath">{{ row.localPath }}</code>
          <button
            class="icon tiny"
            :aria-label="uiText('复制本地副本路径') + ' ' + name(row)"
            @click="act(row, 'copy')"
          >
            <Copy />
          </button>
        </div>
        <small v-if="row.savedAt" class="muted">
          {{ uiText('最后同步') }} {{ stamp(row.savedAt) }}
        </small>
        <small v-if="row.reason" class="warning">{{ editError(row.reason) }}</small>
        <div class="edit-actions">
          <button class="ghost" :disabled="!!busy" @click="act(row, 'reopen')">
            {{ uiText('重新打开编辑器') }}
          </button>
          <button
            v-if="['conflict', 'error', 'localError'].includes(row.status)"
            class="ghost"
            :disabled="!!busy"
            @click="act(row, 'retry')"
          >
            <RefreshCw :size="13" />
            {{ uiText('重新核对并同步') }}
          </button>
          <button
            class="ghost"
            :disabled="!!busy || row.status === 'syncing'"
            @click="act(row, 'finish')"
          >
            {{ row.dirty ? uiText('结束并保留草稿') : uiText('结束编辑') }}
          </button>
        </div>
      </article>
    </div>
  </dialog>
</template>
<style scoped>
.external-edit-center {
  width: min(760px, 94vw);
  max-height: 86vh;
  gap: 10px;
  overflow: hidden;
}
.center-icon {
  color: var(--mint);
}
.edit-summary {
  display: flex;
  align-items: center;
  gap: 18px;
  color: var(--soft);
  font-size: 12px;
}
.edit-summary b {
  color: var(--mint);
  margin-left: 4px;
}
.edit-list {
  overflow: auto;
  min-height: 0;
  display: grid;
  gap: 8px;
}
.external-edit-row {
  display: grid;
  gap: 7px;
  padding: 12px;
  border: 1px solid var(--line);
  background: var(--sub);
  border-radius: 7px;
  min-width: 0;
}
.edit-status {
  font-size: 12px;
  color: var(--mint);
  white-space: nowrap;
}
.edit-status.conflict,
.edit-status.error,
.edit-status.localError,
.edit-status.offline,
.warning {
  color: light-dark(#a05b24, #f3c384);
}
.edit-status.pending,
.edit-status.syncing {
  color: light-dark(#225b83, #91bdf5);
}
.edit-path {
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.local-copy {
  display: flex;
  gap: 6px;
  align-items: center;
  color: var(--soft);
  min-width: 0;
}
.local-copy code {
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.edit-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 7px;
}
.empty {
  text-align: center;
  padding: 28px;
  color: var(--soft);
}
</style>
