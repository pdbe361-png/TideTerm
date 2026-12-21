<script setup lang="ts">
import { uiText, uiMessage, uiAction } from '../i18n'
import { displayTabName } from '../sessions/navigation'
import { ref, computed, onMounted } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { Job } from './queue'
import { isReadOnly } from '../ipc'
import { useSessions, type Tab } from '../sessions/store'
import { tabAddress } from '../sessions/navigation'
import Environment from '../sessions/Environment.vue'
import { acceptable } from './paths'
import { fmt } from './browser'
import { copyText } from '../stability/clipboard'
const props = defineProps<{
  tab: Tab
  path: string
  create: boolean
  initialOperation?: 'rename' | 'delete' | 'touch' | 'mkdir'
}>()
const emit = defineEmits<{ close: []; done: [message?: string]; relay: [jobs: Job[]] }>()
const box = ref<HTMLDialogElement>(),
  id = { tabId: props.tab.tabId, connectionId: props.tab.connectionId }
const sessions = useSessions(),
  to = ref('')
const peers = computed(() =>
  sessions.tabs.filter(
    (t) =>
      t.target.type === 'ssh' && !t.target.readOnly && t.phase === 'online' && t.tabId !== id.tabId,
  ),
)
const peer = computed(() => peers.value.find((t) => t.connectionId === to.value))
const labels: Record<string, string> = {
  touch: '新建文件',
  mkdir: '新建目录',
  rename: '重命名',
  move: '移动',
  copy: '复制文件',
  relay: '跨服务器传输',
  gzip: '压缩 Gzip',
  gunzip: '解压 Gzip',
  mode: '修改权限',
  delete: '删除',
}
type Info = {
  dir: boolean
  size: number
  uid: number | null
  gid: number | null
  mode: number | null
  mtime: number | null
}
const meta = ref<Info>(),
  op = ref(props.create ? (props.initialOperation === 'mkdir' ? 'mkdir' : 'touch') : 'rename'),
  target = ref(''),
  mode = ref('644'),
  review = ref(false),
  busy = ref(false),
  error = ref('')
const childFiles = ref(false)
const childDirectories = ref(false)
const fileMode = ref('644')
type ModeReview = { token: string; files: number; directories: number; skipped: number }
type ModeResult = {
  changed: number
  unchanged: number
  failed: number
  skipped: number
  failures: string[]
}
const modeReview = ref<ModeReview>()
const modeResult = ref<ModeResult>()
const recursiveMode = computed(
  () => op.value === 'mode' && meta.value?.dir && (childFiles.value || childDirectories.value),
)
const treeRequest = () => ({
  path: props.path,
  expected: meta.value,
  directoryMode: parseInt(mode.value, 8),
  fileMode: childFiles.value ? parseInt(fileMode.value, 8) : null,
  childDirectories: childDirectories.value,
})
function closeResult() {
  if (modeResult.value)
    emit(
      'done',
      modeResult.value.failed ? '部分权限修改未完成，请核对文件列表' : '批量权限修改已完成',
    )
  else emit('close')
}
const root = props.create
  ? props.path.replace(/\/$/, '')
  : props.path.slice(0, props.path.lastIndexOf('/'))
const dest = computed(() =>
  ['touch', 'mkdir', 'rename'].includes(op.value) ? root + '/' + target.value : target.value,
)
const named = computed(() => !['delete', 'mode'].includes(op.value))
const valid = computed(() => {
  if (!props.create && !meta.value) return false
  if (op.value === 'relay')
    return !!peer.value && !!meta.value && acceptable(dest.value) && !dest.value.endsWith('/')
  if (!named.value)
    return (
      op.value === 'delete' ||
      (/^[0-7]{3}$/.test(mode.value) &&
        (!recursiveMode.value || !childFiles.value || /^[0-7]{3}$/.test(fileMode.value)))
    )
  return (
    !!target.value.trim() &&
    acceptable(dest.value) &&
    !dest.value.endsWith('/') &&
    dest.value !== props.path &&
    (!['touch', 'mkdir', 'rename'].includes(op.value) || !target.value.includes('/'))
  )
})
const bits = ['属主', '组', '其他']
function toggle(mask: number) {
  mode.value = ((parseInt(mode.value, 8) || 0) ^ mask).toString(8).padStart(3, '0')
}
function pick(value: string) {
  op.value = value
  target.value =
    value === 'rename'
      ? props.path.slice(props.path.lastIndexOf('/') + 1)
      : ['move', 'copy', 'relay'].includes(value)
        ? props.path
        : ''
  if (value === 'gzip') target.value = props.path + '.gz'
  if (value === 'gunzip')
    target.value = props.path.endsWith('.gz') ? props.path.slice(0, -3) : props.path + '.out'
  error.value = ''
  modeReview.value = undefined
}
async function copy() {
  try {
    await copyText(props.path)
  } catch {
    error.value = '无法复制路径'
  }
}
type Item = { job: Job; conflict: boolean; rename?: string }
const items = ref<Item[]>([])
const planned = computed(() =>
  items.value.flatMap(({ job, conflict, rename }) => {
    if (!conflict || !meta.value?.dir) return [job]
    if (!rename?.trim() || !job.relay) return []
    const path = job.relay.dest
    return [
      { ...job, relay: { ...job.relay, dest: path.slice(0, path.lastIndexOf('/') + 1) + rename } },
    ]
  }),
)
const namesOk = computed(
  () =>
    planned.value.length > 0 &&
    new Set(planned.value.map((x) => x.relay?.dest)).size === planned.value.length &&
    items.value.every(
      (x) => !x.rename || (!/[\\/]/.test(x.rename) && !['.', '..'].includes(x.rename)),
    ),
)
async function preview() {
  if (recursiveMode.value) {
    if (!valid.value || busy.value) return
    busy.value = true
    error.value = ''
    modeReview.value = undefined
    try {
      modeReview.value = await invoke<ModeReview>('directory_mode_preview', {
        id,
        request: treeRequest(),
      })
      review.value = true
    } catch (e) {
      error.value = modeError(String(e))
    } finally {
      busy.value = false
    }
    return
  }
  if (op.value !== 'relay') {
    review.value = true
    return
  }
  const t = peer.value
  if (!t || !meta.value) return
  busy.value = true
  error.value = ''
  try {
    const job = {
      upload: false,
      overwrite: false,
      local: '',
      remote: props.path,
      dir: meta.value.dir,
      size: meta.value.size,
      relay: {
        to: { tabId: t.tabId, connectionId: t.connectionId },
        dest: dest.value,
        label: t.name + ' · ' + tabAddress(t),
        expected: meta.value,
      },
    }
    items.value = await invoke<Item[]>('relay_plan', { id, job })
    if (t.connectionId !== to.value || dest.value !== job.relay.dest) throw 'stale'
    review.value = true
  } catch (e) {
    error.value =
      String(e) === 'limit'
        ? '单批最多 1500 项、32 层目录'
        : String(e) === 'special'
          ? '存在链接、特殊文件或目录冲突，未传输'
          : '无法核对两端，请检查连接、文件版本及目标路径'
  } finally {
    busy.value = false
  }
}
function modeError(code: string) {
  if (code === 'changed') return '目录或文件已变化，请关闭后刷新并重新预览'
  if (code === 'modeTreeLimit') return '单次最多核对 10000 项、32 层目录，请分批修改'
  if (code === 'readOnly') return '当前连接已启用只读保护'
  return '无法完成权限操作，请核对连接及远程目录权限'
}
async function run(inspect = false) {
  if (
    busy.value ||
    id.connectionId !== props.tab.connectionId ||
    (!inspect && (!valid.value || !review.value))
  )
    return
  if (!inspect && op.value === 'relay' && peer.value && meta.value) {
    emit('relay', planned.value)
    return
  }
  busy.value = true
  error.value = ''
  try {
    if (!inspect && recursiveMode.value && modeReview.value) {
      modeResult.value = await invoke<ModeResult>('directory_mode_apply', {
        id,
        request: treeRequest(),
        token: modeReview.value.token,
      })
      return
    }
    const data = await invoke<Info>('file_action', {
      id,
      request: {
        kind: inspect ? 'inspect' : op.value,
        path: props.create ? dest.value : props.path,
        target: dest.value,
        mode: op.value === 'mode' ? parseInt(mode.value, 8) : null,
        expected: meta.value,
      },
    })
    if (inspect) {
      meta.value = data
      mode.value = ((data.mode ?? 0) & 511).toString(8).padStart(3, '0')
      pick(props.initialOperation === 'delete' ? 'delete' : 'rename')
    } else emit('done')
  } catch (e) {
    const errors: Record<string, string> = {
      changed: '源文件已变化，请关闭后重新核对',
      exists: '目标已存在，未覆盖',
      notEmpty: '目录非空，未删除',
      limit: '复制或压缩的文件超出大小限制',
      special: '不支持链接、特殊文件或特殊权限',
      verify: '权限修改后无法验证，请刷新',
      path: '请检查完整路径',
      missing: '文件不存在或无法读取',
      gzip: '压缩数据无效',
    }
    error.value =
      !inspect && recursiveMode.value
        ? ['closed', 'timeout'].includes(String(e))
          ? '权限修改中断，可能已有部分生效，请刷新后核对'
          : modeError(String(e))
        : errors[String(e)] || '操作未完成，请刷新后检查路径、连接与权限'
    review.value = false
  } finally {
    busy.value = false
  }
}
onMounted(() => {
  box.value?.showModal()
  if (!props.create) void run(true)
})
</script>
<template>
  <dialog
    ref="box"
    class="panel file-modal"
    :aria-label="uiText('远程文件操作')"
    @cancel.prevent="!busy && closeResult()"
  >
    <h2>
      {{
        modeResult
          ? uiText('批量权限修改结果')
          : review
            ? uiText('核对远程操作')
            : create
              ? uiText('新建远程项目')
              : uiText('属性与操作')
      }}
    </h2>
    <p class="target">
      <Environment v-if="tab.target.type === 'ssh'" :profile="tab.target.profile" />
      {{ displayTabName(tab) }} · {{ uiMessage(tabAddress(tab)) }}
    </p>
    <p class="path">{{ path }}</p>
    <div v-if="meta" class="props-grid">
      <span>{{ meta.dir ? uiText('目录') : fmt(meta.size) }}</span>
      <span>{{ uiText('属主 UID') }} {{ meta.uid ?? uiText('未知') }}</span>
      <span>{{ uiText('组 GID') }} {{ meta.gid ?? uiText('未知') }}</span>
      <span>{{ uiText('权限') }} {{ meta.mode?.toString(8) ?? uiText('未知') }}</span>
      <small>{{ meta.mtime ? new Date(meta.mtime * 1000).toLocaleString() : '' }}</small>
      <button @click="copy">{{ uiText('复制完整路径') }}</button>
    </div>
    <template v-if="isReadOnly(tab.target)">
      <p>{{ uiText('当前为只读连接，允许查看文件属性。') }}</p>
      <div class="actions">
        <button class="ghost" @click="emit('close')">{{ uiText('关闭') }}</button>
      </div>
    </template>
    <template v-else-if="modeResult">
      <div class="props-grid">
        <span>{{ uiText('已修改') }} {{ modeResult.changed }}</span>
        <span>{{ uiText('权限已符合') }} {{ modeResult.unchanged }}</span>
        <span>{{ uiText('跳过') }} {{ modeResult.skipped }}</span>
        <span :class="{ warn: modeResult.failed }">
          {{ uiText('失败') }} {{ modeResult.failed }}
        </span>
      </div>
      <p v-if="modeResult.failed" class="warn">
        {{ uiText('部分权限修改未完成，请核对文件列表') }}
      </p>
      <ul v-if="modeResult.failures.length" class="max-h-36 overflow-auto break-all">
        <li v-for="item in modeResult.failures" :key="item">{{ item }}</li>
      </ul>
      <div class="actions">
        <button class="primary" @click="closeResult">{{ uiText('关闭') }}</button>
      </div>
    </template>
    <template v-else-if="review">
      <h3>{{ uiMessage(labels[op]) }}</h3>
      <p class="target" v-if="op === 'relay'">
        {{ uiText('目标 ·') }}
        {{
          peer
            ? displayTabName(peer) + ' · ' + uiMessage(tabAddress(peer))
            : uiText('连接已断开，请返回重新选择')
        }}
      </p>
      <section v-if="op === 'relay' && meta?.dir" class="my-2">
        <p>
          {{ uiText('目录预览 · 共') }} {{ items.length }} {{ uiText('项，计划传输') }}
          {{ planned.length }} {{ uiText('项。同名文件留空跳过，填写新名称可另存。') }}
        </p>
        <div class="max-h-44 overflow-auto">
          <div v-for="item in items" :key="item.job.remote" class="py-1 break-all">
            {{ item.job.remote }}
            <span v-if="!item.job.dir">{{ fmt(item.job.size || 0) }}</span>
            <label v-if="item.conflict">
              {{ uiText('同名 · 另存为') }}
              <input
                :aria-label="uiText('同名另存为')"
                maxlength="255"
                v-model="item.rename"
                :placeholder="uiText('跳过')"
              />
            </label>
          </div>
        </div>
        <p class="warn" v-if="!namesOk">{{ uiText('请使用不同的文件名，不可包含路径。') }}</p>
      </section>
      <p class="path" v-if="named">{{ dest }}</p>
      <template v-else-if="op === 'mode'">
        <p>{{ uiText('新权限') }} {{ mode }}</p>
        <div v-if="modeReview" class="props-grid">
          <span>{{ uiText('目录') }} {{ modeReview.directories }} · {{ mode }}</span>
          <span>
            {{ uiText('文件') }} {{ modeReview.files }}
            <template v-if="childFiles">· {{ fileMode }}</template>
          </span>
          <span>{{ uiText('跳过') }} {{ modeReview.skipped }}</span>
        </div>
        <p v-if="modeReview" class="warn">
          {{ uiText('递归修改将直接应用到预览中的目录和文件，跳过链接及特殊权限项。') }}
        </p>
      </template>
      <p v-else class="warn">{{ uiText('此操作无法撤销。仅可删除普通文件或空目录。') }}</p>
      <div class="actions">
        <button autofocus class="ghost" :disabled="busy" @click="review = false">
          {{ uiText('返回') }}
        </button>
        <button
          :disabled="busy || !valid || (op === 'relay' && !namesOk)"
          class="primary"
          @click="run()"
        >
          {{ uiAction('确认', labels[op]) }}
        </button>
      </div>
    </template>
    <template v-else>
      <nav>
        <template v-for="(label, k) in labels" :key="k">
          <button
            v-if="
              ['touch', 'mkdir'].includes(String(k)) === create &&
              !(meta?.dir && ['copy', 'gzip', 'gunzip'].includes(String(k)))
            "
            :class="{ on: op === k }"
            @click="pick(String(k))"
            :disabled="busy"
          >
            {{ uiMessage(label) }}
          </button>
        </template>
      </nav>
      <div v-if="op === 'relay'">
        <select
          :aria-label="uiText('目标服务器')"
          v-model="to"
          class="w-full p-2 mb-2 rounded bg-slate-900"
        >
          <option value="">
            {{
              peers.length ? uiText('选择已连接的目标服务器') : uiText('请先登录另一个 SSH 会话')
            }}
          </option>
          <option v-for="t in peers" :key="t.connectionId" :value="t.connectionId">
            {{ displayTabName(t) }} · {{ uiMessage(tabAddress(t)) }}
          </option>
        </select>
        <p class="mb-2">
          {{ uiText('通过本机内存中转，合并已有目录，文件不覆盖。传输期间请保持两个连接。') }}
        </p>
      </div>
      <label v-if="named">
        {{
          ['move', 'copy', 'relay', 'gzip', 'gunzip'].includes(op)
            ? uiText('目标绝对路径')
            : uiText('名称')
        }}
        <input v-model="target" :aria-label="uiText('操作目标')" maxlength="2048" />
      </label>
      <template v-if="op === 'mode'">
        <label>
          {{ uiText('权限数字') }}
          <input
            v-model="mode"
            :aria-label="uiText('权限数字')"
            maxlength="3"
            inputmode="numeric"
          />
        </label>
        <div v-for="(name, i) in bits" :key="name" class="bits">
          {{ name }}
          <label v-for="(bit, j) in ['读', '写', '执行']" :key="bit">
            <input
              type="checkbox"
              :aria-label="name + bit"
              :checked="!!(parseInt(mode, 8) & (256 >> (i * 3 + j)))"
              @change="toggle(256 >> (i * 3 + j))"
            />
            {{ bit }}
          </label>
        </div>
        <fieldset v-if="meta?.dir" class="recursive-mode">
          <legend>{{ uiText('递归修改权限') }}</legend>
          <label>
            <input type="checkbox" v-model="childFiles" />
            {{ uiText('包含所有子文件') }}
          </label>
          <label v-if="childFiles" class="child-file-mode">
            {{ uiText('子文件权限') }}
            <input
              v-model="fileMode"
              :aria-label="uiText('子文件权限')"
              maxlength="3"
              inputmode="numeric"
            />
          </label>
          <label>
            <input type="checkbox" v-model="childDirectories" />
            {{ uiText('包含所有子目录（使用目录权限）') }}
          </label>
          <p>{{ uiText('目录与普通文件可设置不同权限，避免给普通文件添加执行权限。') }}</p>
        </fieldset>
      </template>
      <p role="alert" v-if="error">{{ uiMessage(error) }}</p>
      <div class="actions">
        <button class="ghost" :disabled="busy" @click="emit('close')">{{ uiText('取消') }}</button>
        <button class="primary" :disabled="busy || !valid" @click="preview">
          {{ busy ? uiText('正在核对…') : uiText('预览操作') }}
        </button>
      </div>
    </template>
  </dialog>
</template>
<style scoped>
.props-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  background: var(--sub);
  padding: 10px;
  border-radius: 7px;
  font-size: 12px;
}
.props-grid button {
  color: var(--mint);
}
.bits {
  display: flex;
  align-items: center;
  gap: 20px;
  margin: 12px 0;
}
.bits label {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 0;
}
.recursive-mode {
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 6px 10px;
  margin-top: 10px;
}
.recursive-mode legend {
  color: var(--soft);
  padding-inline: 4px;
}
.recursive-mode label {
  display: flex;
  gap: 7px;
  align-items: center;
  margin: 5px 0;
}
.recursive-mode label input[type='checkbox'] {
  width: 14px;
  flex: none;
  accent-color: var(--mint);
}
.recursive-mode .child-file-mode input {
  width: 80px;
}
</style>
