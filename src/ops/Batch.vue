<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { useSessions } from '../sessions/store'
import type { Profile } from '../ipc'
import { useOps, endpoint, message } from './store'
import Servers from './Servers.vue'
const s = useSessions(),
  ops = useOps()
const emit = defineEmits<{ close: []; lock: [value: boolean] }>()
const project = ref(ops.projectId),
  scope = computed(() => ops.projects.find((p) => p.id === project.value)?.detail.members)
const selected = ref<string[]>([]),
  group = ref(''),
  kind = ref('group'),
  busy = ref(false),
  err = ref(''),
  notice = ref('')
const labels: Record<string, string> = {
  group: '移动分组',
  star: '加入收藏',
  unstar: '取消收藏',
  connect: '批量连接',
}
const preview = ref<Profile[]>()
watch(project, () => {
  selected.value = []
})
function review() {
  notice.value = ''
  err.value = ''
  const entries = s.profiles.filter((p) => selected.value.includes(p.id))
  if (entries.length !== selected.value.length) {
    err.value = message('stale')
    return
  }
  if (
    kind.value === 'connect' &&
    entries.some((p) => p.blocked || !p.user || (p.auth === 'key' && !p.keyPath))
  ) {
    err.value = '选中项包含待核实的代理或不完整登录配置，请先编辑相应会话。'
    return
  }
  preview.value = entries.map((p) => ({ ...p }))
}
async function apply() {
  if (busy.value || !preview.value) return
  busy.value = true
  emit('lock', true)
  const expected = preview.value
  const action =
    kind.value === 'connect'
      ? { kind: 'connect' }
      : kind.value === 'group'
        ? { kind: 'group', group: group.value }
        : { kind: 'favorite', value: kind.value === 'star' }
  try {
    await invoke('batch_profiles', { expected, action })
    if (kind.value === 'connect') {
      for (const profile of expected) s.open({ type: 'ssh', profile }, profile.name)
      emit('lock', false)
      emit('close')
    } else {
      notice.value = '已更新 ' + expected.length + ' 个会话'
      selected.value = []
    }
  } catch (e) {
    err.value = message(e)
  } finally {
    preview.value = undefined
    await s.refresh().catch(() => (err.value = '会话列表刷新失败，请重开客户端核实。'))
    busy.value = false
    emit('lock', false)
  }
}
</script>
<template>
  <p role="alert" v-if="err">{{ err }}</p>
  <p role="status" v-if="notice">{{ notice }}</p>
  <template v-if="!preview">
    <div class="op-row">
      <select aria-label="限定项目" v-model="project">
        <option value="">所有项目</option>
        <option v-for="p in ops.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <select aria-label="批量动作" v-model="kind">
        <option v-for="(name, key) in labels" :key="key" :value="key">{{ name }}</option>
      </select>
      <input
        v-if="kind === 'group'"
        class="grow"
        v-model.trim="group"
        maxlength="160"
        placeholder="目标分组，留空为未分组"
      />
    </div>
    <Servers v-model="selected" :scope="scope" />
    <div class="op-actions">
      <p class="grow">已选项跨搜索保留，提交前会列出全部目标。</p>
      <button :disabled="busy || !selected.length" class="primary" @click="review">预览操作</button>
    </div>
  </template>
  <template v-else>
    <h3>
      {{ labels[kind] }} · {{ preview.length }} 个目标
      {{ kind === 'group' ? ' → ' + (group || '未分组') : '' }}
    </h3>
    <p v-if="preview.some((p) => p.meta?.env === '生产')" style="color: #ffab96">
      包含生产环境，请核对以下目标和范围。
    </p>
    <div class="op-list">
      <div class="op-item" v-for="p in preview" :key="p.id">
        <b class="grow">{{ p.name }}</b>
        <small>{{ p.group }}</small>
        {{ endpoint(p) }}
      </div>
    </div>
    <div class="op-actions">
      <p class="grow">
        {{
          kind === 'connect'
            ? '每个目标新开一个标签，最多同时建立 5 条连接。'
            : '仅修改所列会话，登录设置不变。'
        }}
      </p>
      <button class="ghost" @click="preview = undefined" :disabled="busy">取消</button>
      <button class="primary" @click="apply" :disabled="busy">确认{{ labels[kind] }}</button>
    </div>
  </template>
</template>
