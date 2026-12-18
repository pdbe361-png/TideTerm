<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { FileCode2, Pencil, Trash2, Plus } from 'lucide-vue-next'
import { uid } from '../sessions/store'
import { useOps, type Item, type Script, message } from './store'
import { useJob } from './jobs'
import Output from './Output.vue'
const ops = useOps()
const emit = defineEmits<{ lock: [value: boolean] }>()
const { running, connection, target, execute, reset, error, result, cancel } = useJob((v) =>
  emit('lock', v),
)
const items = computed(() => ops.items.filter((p): p is Item<Script> => p.detail.kind === 'script'))
const editing = ref<Item<Script>>(),
  removing = ref<Item<Script>>(),
  pending = ref<{ item: Item<Script>; id: string }>(),
  busy = ref(false)
watch(connection, () => (pending.value = undefined))
function edit(p?: Item<Script>) {
  reset()
  editing.value = {
    name: p?.name ?? '',
    id: p?.id ?? uid(),
    rev: p?.rev ?? 0,
    detail: { kind: 'script', body: p?.detail.body ?? '' },
  }
}
async function save() {
  if (busy.value) return
  busy.value = true
  reset()
  try {
    if (removing.value) await ops.remove(removing.value)
    else if (editing.value) await ops.put(editing.value)
    editing.value = removing.value = undefined
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = false
  }
}
function preview(item: Item<Script>) {
  if (!connection.value) return
  reset()
  pending.value = { item, id: connection.value }
}
async function run() {
  const v = pending.value
  if (!v) return
  pending.value = undefined
  await execute(v.id, { kind: 'deploy', id: v.item.id, rev: v.item.rev })
}
</script>
<template>
  <template v-if="editing">
    <label class="field">
      脚本名称
      <input maxlength="80" v-model.trim="editing.name" placeholder="填写脚本名称" />
    </label>
    <label class="field grow">
      POSIX Shell 脚本
      <textarea
        aria-label="脚本正文"
        class="grow"
        spellcheck="false"
        maxlength="32768"
        v-model="editing.detail.body"
        placeholder="输入非交互式 sh 脚本"
      ></textarea>
    </label>
    <p>显式保存到本机数据库，请勿写入密码、私钥或令牌。保存不会执行脚本。</p>
    <div class="op-actions">
      <button class="ghost" @click="editing = undefined" :disabled="busy">取消</button>
      <button
        class="primary"
        :disabled="busy || !editing.name || !editing.detail.body.trim()"
        @click="save"
      >
        保存脚本
      </button>
    </div>
  </template>
  <template v-else-if="removing">
    <p>删除脚本「{{ removing.name }}」？</p>
    <div class="op-actions">
      <button class="ghost" @click="removing = undefined" :disabled="busy">取消</button>
      <button class="danger" :disabled="busy" @click="save">确认删除</button>
    </div>
  </template>
  <template v-else-if="pending && target">
    <h3>在 {{ target.label }} 上执行「{{ pending.item.name }}」</h3>
    <pre class="grow">{{ pending.item.detail.body }}</pre>
    <p>
      脚本将以当前 SSH 用户权限在独立的 sh -se 通道执行。只运行已核实的内容，最长等待 5
      分钟。中断不会回滚已有改动。
    </p>
    <div class="op-actions">
      <button class="ghost" @click="pending = undefined">取消</button>
      <button class="danger" @click="run">确认执行脚本</button>
    </div>
  </template>
  <template v-else>
    <div class="op-row">
      <p class="grow">{{ target?.label || '连接 SSH 会话后可以预览并执行。' }}</p>
      <button class="primary" :disabled="running" @click="edit()">
        <Plus :size="16" />
        新建脚本
      </button>
    </div>
    <div class="op-list">
      <p class="hint" v-if="!items.length">还没有部署脚本。可保存常用的检查、构建或发布步骤。</p>
      <div class="op-item" v-for="i in items" :key="i.id">
        <FileCode2 :size="18" />
        <b class="grow">{{ i.name }}</b>
        <button :disabled="!connection || running" class="ghost" @click="preview(i)">
          预览执行
        </button>
        <button
          :disabled="running"
          class="icon"
          :aria-label="'编辑脚本 ' + i.name"
          @click="edit(i)"
        >
          <Pencil />
        </button>
        <button
          :disabled="running"
          class="icon"
          :aria-label="'删除脚本 ' + i.name"
          @click="removing = i"
        >
          <Trash2 />
        </button>
      </div>
    </div>
  </template>
  <Output :result="result" :error="error" :running="running" @cancel="cancel" />
</template>
