<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { displayTabName } from '../sessions/navigation'
import { onMounted, ref } from 'vue'
import { X } from 'lucide-vue-next'
import { journal, keyFor } from './journal'
import type { Block } from './shell'
import type { Tab } from '../sessions/store'
import { confidential } from './privacy'
import { copyText } from '../stability/clipboard'
const props = defineProps<{ tab: Tab; blocks: Block[]; running: string }>()
const emit = defineEmits<{ close: [] }>()
const box = ref<HTMLDialogElement>(),
  result = ref(''),
  selected = ref<Block>(),
  busy = ref(false)
onMounted(() => box.value?.showModal())
async function copy(text: string) {
  try {
    await copyText(text)
    result.value = '已复制到剪贴板'
  } catch {
    result.value = '无法写入剪贴板'
  }
}
async function archive() {
  const item = selected.value
  if (!item || busy.value) return
  busy.value = true
  try {
    if (confidential(item.body)) result.value = '输出疑似包含凭据，未保存'
    else {
      await journal(keyFor(props.tab.target), 'archive', { command: item.command, body: item.body })
      result.value = '已保存，可在命令历史管理中回看'
    }
  } catch {
    result.value = '未能保存输出'
  } finally {
    selected.value = undefined
    busy.value = false
  }
}
function close() {
  if (selected.value) selected.value = undefined
  else emit('close')
}
</script>
<template>
  <dialog
    ref="box"
    class="panel command-blocks"
    :aria-label="uiText('命令块')"
    @cancel.prevent="close"
  >
    <div class="flex gap-3 items-center">
      <h2>{{ uiText('命令块') }}</h2>
      <span class="truncate grow">{{ displayTabName(tab) }}</span>
      <button class="icon" :aria-label="uiText('关闭命令块')" @click="close"><X /></button>
    </div>
    <p>
      {{ uiText('只在当前连接保留最近 50 条，每条最多 2,000 行、60,000 字符。原终端内容不变。') }}
    </p>
    <p v-if="running" class="live">{{ uiText('运行中 ·') }} {{ running }}</p>
    <p v-if="!blocks.length && !running">
      {{ uiText('暂无结果。请先启用 Shell 集成并在正常提示符下执行命令。') }}
    </p>
    <details v-for="item in blocks" :key="item.id">
      <summary>
        <span>{{ uiMessage(item.status) }} · {{ item.duration }} ms</span>
        <code>{{ item.command }}</code>
      </summary>
      <small v-if="item.truncated">
        {{ uiText('输出较长或超出回滚范围，以下仅显示末尾部分。') }}
      </small>
      <pre>{{ item.body || uiText('（无输出）') }}</pre>
      <div class="flex gap-4">
        <button @click="copy(item.command)">{{ uiText('复制命令') }}</button>
        <button @click="copy(item.body)">{{ uiText('复制输出') }}</button>
        <button @click="copy(item.command + '\n' + item.body)">{{ uiText('复制整块') }}</button>
        <button class="ml-auto" :disabled="!item.body" @click="selected = item">
          {{ uiText('保存输出') }}
        </button>
      </div>
    </details>
    <div v-if="selected" class="confirm">
      {{
        uiText(
          '由当前 Windows 用户加密保存命令和输出，最多 20 份，每份上限 256 KiB。请先确认不含敏感数据。',
        )
      }}
      <pre>{{ selected.command }}</pre>
      <div class="actions">
        <button @click="close">{{ uiText('取消') }}</button>
        <button class="primary" :disabled="busy" @click="archive">
          {{ uiText('确认保存输出') }}
        </button>
      </div>
    </div>
    <p role="status" v-else>{{ uiMessage(result) }}</p>
  </dialog>
</template>
<style scoped>
.command-blocks {
  width: min(820px, 94vw);
  max-height: 85vh;
  margin: auto;
  font-size: 13px;
  color: light-dark(#225b83, #dbe4f3);
}
.command-blocks::backdrop {
  background: #050913bb;
}
details,
.confirm {
  background: light-dark(#ffffff, #0b121b);
  margin: 10px 0;
  padding: 10px 14px;
  border-radius: 7px;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
}
small,
summary span {
  color: light-dark(#835915, #efbc7d);
}
summary span {
  float: right;
}
button:hover,
.live,
[role='status'] {
  color: var(--mint);
}
pre {
  max-height: 38vh;
  overflow: auto;
  user-select: text;
  white-space: pre-wrap;
  padding: 12px 0;
}
.confirm {
  position: sticky;
  bottom: 0;
  border: 1px solid light-dark(#c7d4e1, #566879);
}
</style>
