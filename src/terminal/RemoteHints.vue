<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { displayTabName } from '../sessions/navigation'
import { onMounted, ref } from 'vue'
import { choices, type Source, type createRemoteHints } from './remoteHints'
import type { Tab } from '../sessions/store'
import '../files/file-tools.css'
const props = defineProps<{
  tab: Tab
  controller: ReturnType<typeof createRemoteHints>
  enabled: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const box = ref<HTMLDialogElement>(),
  busy = ref(false),
  error = ref('')
const selected = ref<Source[]>([...props.controller.granted.value])
onMounted(() => box.value?.showModal())
async function apply(sources: Source[]) {
  if (busy.value) return
  busy.value = true
  try {
    await props.controller.configure(sources)
    emit('close')
  } catch {
    error.value = '设置失败，已暂停远程补全。请检查当前连接。'
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <dialog
    ref="box"
    class="file-modal panel remote-hints"
    :aria-label="uiText('远程补全设置')"
    @cancel.prevent="!busy && emit('close')"
  >
    <header>
      <h2>{{ uiText('远程补全') }}</h2>
      <span>{{ uiText('仅本次 SSH 连接') }}</span>
    </header>
    <div v-if="tab.target.type === 'ssh'" class="target">
      {{ displayTabName(tab) }} · {{ tab.target.profile.user }}@{{ tab.target.profile.host }}:{{
        tab.target.profile.port
      }}
    </div>
    <p>
      {{
        uiText(
          '本地候选始终按终端设置工作。勾选并应用后，输入时才会通过独立通道查询对应名称。查询可能被服务器记录，结果仅在本连接内存中缓存，重连自动关闭。',
        )
      }}
    </p>
    <label v-for="item in choices" :key="item.key">
      <input
        type="checkbox"
        :aria-label="uiMessage(item.title)"
        :value="item.key"
        :disabled="busy || !enabled"
        v-model="selected"
      />
      <span>
        <b>{{ uiMessage(item.title) }}</b>
        <small>{{ uiMessage(item.description) }}</small>
      </span>
    </label>
    <p role="alert" v-if="!enabled">
      {{ uiText('请在终端设置中打开自动补全及候选列表或行内提示。') }}
    </p>
    <p role="alert" v-if="error || controller.status.value">
      {{ uiMessage(error) || uiMessage(controller.status.value) }}
    </p>
    <div class="actions">
      <button v-if="tab.remoteHints" class="ghost" :disabled="busy" @click="apply([])">
        {{ uiText('关闭并清除缓存') }}
      </button>
      <button class="ghost" :disabled="busy" @click="emit('close')">{{ uiText('取消') }}</button>
      <button
        class="primary"
        :disabled="!enabled || !selected.length || busy"
        @click="apply(selected)"
      >
        {{ uiText('仅本次连接启用') }}
      </button>
    </div>
  </dialog>
</template>
<style scoped>
.remote-hints {
  width: min(545px, 94vw);
}
header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
p,
small,
header span {
  font-size: 12px;
  color: light-dark(#33485d, #a8bbcc);
  line-height: 1.65;
}
.remote-hints label {
  display: flex;
  flex-direction: row;
  align-items: flex-start;
  gap: 10px;
  background: light-dark(#f4f7fa, #101925);
  border: 1px solid var(--line);
  padding: 10px 12px;
  margin: 8px 0;
  border-radius: 8px;
  cursor: pointer;
}
.remote-hints input {
  margin: 3px 0 0;
  flex-shrink: 0;
}
label:has(:checked) {
  border-color: var(--mint);
}
b,
small {
  display: block;
}
</style>
