<script setup lang="ts">
import { profileBlocked } from '../ipc'
import { uiMessage, uiText, uiAction } from '../i18n'
import { computed, onMounted, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { useSessions } from '../sessions/store'
import type { Profile } from '../ipc'
import { useOps, endpoint, message } from './store'
import { changed } from '../sessions/catalog'
import { isLocked } from '../stability/security'
import type { ProfileBatchKind, ProfileBatchStart } from './profileBatch'
import Servers from './Servers.vue'
const s = useSessions(),
  ops = useOps()
const emit = defineEmits<{ close: []; lock: [value: boolean] }>()
const props = defineProps<{ start?: ProfileBatchStart }>()
const project = ref(props.start ? '' : ops.projectId),
  scope = computed(() => ops.projects.find((p) => p.id === project.value)?.detail.members)
const selected = ref<string[]>([...(props.start?.ids ?? [])]),
  group = ref(''),
  kind = ref<ProfileBatchKind>(props.start?.kind ?? 'group'),
  busy = ref(false),
  err = ref(''),
  notice = ref('')
const labels: Record<ProfileBatchKind, string> = {
  group: '移动分组',
  star: '加入收藏',
  unstar: '取消收藏',
  pin: '批量置顶',
  unpin: '批量取消置顶',
  connect: '批量连接',
  readOnly: '批量只读连接',
  remove: '批量删除',
}
const preview = ref<Profile[]>()
watch(project, () => {
  selected.value = []
})
function review() {
  notice.value = ''
  err.value = ''
  const lookup = new Map(s.profiles.map((p) => [p.id, p]))
  const entries = selected.value.flatMap((id) => lookup.get(id) ?? [])
  if (!entries.length || entries.length !== selected.value.length) {
    err.value = message('stale')
    return
  }
  if (
    (kind.value === 'connect' || kind.value === 'readOnly') &&
    entries.some((p) => profileBlocked(p) || !p.user || (p.auth === 'key' && !p.keyPath))
  ) {
    err.value = '选中项包含待核实的代理或不完整登录配置，请先编辑相应会话。'
    return
  }
  preview.value = JSON.parse(JSON.stringify(entries)) as Profile[]
}
onMounted(() => {
  if (props.start && props.start.kind !== 'group') review()
})
async function apply() {
  if (busy.value || !preview.value || isLocked.value) return
  busy.value = true
  emit('lock', true)
  const expected = preview.value
  try {
    if (kind.value === 'connect' || kind.value === 'readOnly') {
      const readOnly = kind.value === 'readOnly'
      await invoke('batch_profiles', { expected, action: { kind: 'connect' } })
      if (isLocked.value) return
      for (const profile of expected)
        s.open({ type: 'ssh', profile, readOnly }, profile.name + (readOnly ? ' · 只读' : ''))
      emit('lock', false)
      emit('close')
    } else if (kind.value === 'remove') {
      const latest = new Map((await invoke<Profile[]>('profiles')).map((p) => [p.id, p]))
      if (expected.some((p) => JSON.stringify(latest.get(p.id)) !== JSON.stringify(p)))
        throw 'stale'
      const failed: string[] = []
      for (const p of expected) {
        try {
          await invoke('remove_profile', { id: p.id, expected: p })
        } catch {
          failed.push(p.id)
        }
      }
      selected.value = failed
      notice.value = '已移入回收站 ' + (expected.length - failed.length) + ' 条会话'
      if (failed.length) err.value = failed.length + ' 条删除失败，已保留选中状态，请重新核对。'
    } else if (kind.value === 'pin' || kind.value === 'unpin') {
      await s.arrange(expected.map((p) => changed(p, p.group, { pin: kind.value === 'pin' })))
      notice.value = '已更新 ' + expected.length + ' 个会话'
      selected.value = []
    } else {
      const action =
        kind.value === 'group'
          ? { kind: 'group', group: group.value }
          : { kind: 'favorite', value: kind.value === 'star' }
      await invoke('batch_profiles', { expected, action })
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
  <p role="alert" v-if="err">{{ uiMessage(err) }}</p>
  <p role="status" v-if="notice">{{ uiMessage(notice) }}</p>
  <template v-if="!preview">
    <div class="op-row">
      <select :aria-label="uiText('限定项目')" v-model="project">
        <option value="">{{ uiText('所有项目') }}</option>
        <option v-for="p in ops.projects" :key="p.id" :value="p.id">{{ p.name }}</option>
      </select>
      <select :aria-label="uiText('批量动作')" v-model="kind">
        <option v-for="(name, key) in labels" :key="key" :value="key">{{ uiMessage(name) }}</option>
      </select>
      <input
        v-if="kind === 'group'"
        class="grow"
        v-model.trim="group"
        maxlength="160"
        :placeholder="uiText('目标分组，留空为未分组')"
      />
    </div>
    <Servers v-model="selected" :scope="scope" />
    <div class="op-actions">
      <p class="grow">{{ uiText('已选项跨搜索保留，提交前会列出全部目标。') }}</p>
      <button :disabled="busy || !selected.length" class="primary" @click="review">
        {{ uiText('预览操作') }}
      </button>
    </div>
  </template>
  <template v-else>
    <h3>
      {{ uiMessage(labels[kind]) }} · {{ preview.length }} {{ uiText('个目标') }}
      {{ kind === 'group' ? ' → ' + (group || uiText('未分组')) : '' }}
    </h3>
    <p v-if="preview.some((p) => p.meta?.env === '生产')" style="color: #ffab96">
      {{ uiText('包含生产环境，请核对以下目标和范围。') }}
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
          kind === 'connect' || kind === 'readOnly'
            ? uiText('每个目标新开一个标签，最多同时建立 5 条连接。')
            : kind === 'remove'
              ? uiText('所列会话移入回收站，已保存的凭据会删除。恢复后需要重新登录。')
              : uiText('仅修改所列会话的分组或标记。')
        }}
      </p>
      <button class="ghost" @click="preview = undefined" :disabled="busy">
        {{ uiText('取消') }}
      </button>
      <button class="primary" @click="apply" :disabled="busy">
        {{ uiAction('确认', labels[kind]) }}
      </button>
    </div>
  </template>
</template>
