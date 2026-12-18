<script setup lang="ts">
import { uiMessage, uiText } from '../i18n'
import { ref } from 'vue'
import { Pencil, Trash2, Folder, Plus } from 'lucide-vue-next'
import { uid, useSessions } from '../sessions/store'
import { useOps, type Item, type Project, message } from './store'
import Servers from './Servers.vue'
const emit = defineEmits<{ close: [] }>()
const s = useSessions(),
  ops = useOps(),
  editing = ref<Item<Project>>(),
  deleting = ref<Item<Project>>(),
  busy = ref(false),
  error = ref('')
const live = (p: Item<Project>) => s.profiles.filter((i) => p.detail.members.includes(i.id))
function edit(p?: Item<Project>) {
  error.value = ''
  editing.value = {
    id: p?.id ?? uid(),
    rev: p?.rev ?? 0,
    name: p?.name ?? '',
    detail: { kind: 'project', members: p ? live(p).map((i) => i.id) : [] },
  }
}
async function save() {
  if (busy.value) return
  if (
    editing.value &&
    ops.projects.some((i) => i.name === editing.value?.name && i.id !== editing.value.id)
  ) {
    error.value = '项目名称已存在'
    return
  }
  busy.value = true
  error.value = ''
  try {
    if (deleting.value) await ops.remove(deleting.value)
    else if (editing.value) await ops.put(editing.value)
    deleting.value = editing.value = undefined
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = false
  }
}
function show(id: string) {
  ops.projectId = id
  emit('close')
}
</script>
<template>
  <p role="alert" v-if="error">{{ uiMessage(error) }}</p>
  <template v-if="editing">
    <label class="field">
      {{ uiText('项目名称') }}
      <input
        autofocus
        :placeholder="uiText('例如 订单系统')"
        maxlength="80"
        v-model.trim="editing.name"
      />
    </label>
    <Servers v-model="editing.detail.members" />
    <div class="op-actions">
      <button class="ghost" :disabled="busy" @click="editing = undefined">
        {{ uiText('取消') }}
      </button>
      <button class="primary" :disabled="busy || !editing.name" @click="save">
        {{ uiText('保存项目') }}
      </button>
    </div>
  </template>
  <template v-else-if="deleting">
    <p>{{ uiText('删除项目「') }}{{ deleting.name }}{{ uiText('」？关联的会话和分组将保留。') }}</p>
    <div class="op-actions">
      <button :disabled="busy" class="ghost" @click="deleting = undefined">
        {{ uiText('取消') }}
      </button>
      <button :disabled="busy" class="danger" @click="save">{{ uiText('确认删除') }}</button>
    </div>
  </template>
  <template v-else>
    <div class="op-row">
      <p class="grow">{{ uiText('一个会话可以加入多个项目，原有分组保持不变。') }}</p>
      <button class="primary" @click="edit()">
        <Plus :size="16" />
        {{ uiText('新建项目') }}
      </button>
    </div>
    <div v-if="!ops.projects.length" class="empty-ops">
      <Folder :size="30" />
      <b>{{ uiText('按项目管理服务器') }}</b>
      <p>{{ uiText('新建项目并勾选会话，之后可在侧栏按项目筛选。') }}</p>
    </div>
    <div class="op-list" v-else>
      <div class="op-item" v-for="p in ops.projects" :key="p.id">
        <Folder :size="19" />
        <div class="grow min-w-0">
          <b>{{ p.name }}</b>
          <small class="block truncate">
            {{ live(p).length }} {{ uiText('台 ·') }}
            {{
              live(p)
                .map((i) => i.name)
                .join('、') || uiText('尚未关联会话')
            }}
          </small>
        </div>
        <button class="ghost" @click="show(p.id)">{{ uiText('查看会话') }}</button>
        <button class="icon" :aria-label="uiText('编辑项目 ') + p.name" @click="edit(p)">
          <Pencil />
        </button>
        <button class="icon" :aria-label="uiText('删除项目 ') + p.name" @click="deleting = p">
          <Trash2 />
        </button>
      </div>
    </div>
  </template>
</template>
