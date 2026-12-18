<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen, X } from 'lucide-vue-next'
import { uid, useSessions } from './store'
import { details, environments, identity, inherited } from './catalog'
import type { Profile } from '../ipc'
const props = defineProps<{ initial?: Profile }>()
const save = ref(!!props.initial)
const emit = defineEmits<{ cancel: []; connect: [p: Profile, save: boolean, open: boolean] }>()
const p = reactive<Profile>({
  id: uid(),
  name: '',
  host: '',
  port: 22,
  user: '',
  auth: 'password',
  group: '',
  keyPath: '',
  favorite: false,
  remember: false,
  blocked: false,
  jumpId: '',
  ...props.initial,
})
const meta = reactive(details(p))
const sessions = useSessions()
const choice = ref('')
const manual = new Set<string>()
const selected = computed(() =>
  choice.value
    ? sessions.presets.find((v) => v.id === choice.value)
    : inherited(sessions.presets, p.group),
)
watch(
  selected,
  (t) => {
    if (props.initial) return
    if (!manual.has('port')) p.port = t?.port ?? 22
    if (!manual.has('user')) p.user = t?.user ?? ''
    for (const k of ['env', 'tags', 'owner'] as const) if (!manual.has(k)) meta[k] = t?.[k] || ''
  },
  { immediate: true },
)
const exists = computed(() => sessions.profiles.some((t) => t.id === p.id))
const duplicate = computed(() =>
  sessions.profiles.find((t) => t.id !== p.id && identity(t) === identity(p)),
)
const gateways = computed(() =>
  sessions.profiles.filter(
    (g) => g.id !== p.id && !g.blocked && !g.jumpId && g.user && (g.auth !== 'key' || g.keyPath),
  ),
)
const missing = computed(() => !!p.jumpId && !gateways.value.some((g) => g.id === p.jumpId))
async function choose() {
  p.keyPath = (await invoke<string | null>('select_key')) || p.keyPath
}
function submit(open = true) {
  if (!p.host.trim() || !p.user.trim()) return
  emit(
    'connect',
    {
      ...p,
      meta: { ...meta },
      host: p.host.trim(),
      name: p.name.trim() || p.host.trim(),
      keyPath: p.auth === 'key' ? p.keyPath : '',
      remember: save.value && ['password','key'].includes(p.auth) && p.remember,
    },
    save.value,
    open,
  )
}
</script>
<template>
  <div class="veil">
    <form
      class="panel"
      autocomplete="off"
      @submit.prevent="submit(true)"
      @keydown.esc="emit('cancel')"
    >
      <div class="flex items-center justify-between">
        <h2>{{ exists ? '编辑会话' : initial ? '另存为新会话' : '新建 SSH 连接' }}</h2>
        <button type="button" class="icon" aria-label="关闭窗口" @click="emit('cancel')">
          <X />
        </button>
      </div>
      <label v-if="!initial && sessions.presets.length">
        会话模板
        <select v-model="choice" aria-label="会话模板">
          <option value="">自动匹配分组</option>
          <option value="-">不使用模板</option>
          <option v-for="t in sessions.presets" :key="t.id" :value="t.id">{{ t.name }}</option>
        </select>
        <span v-if="selected">来源 · {{ selected.name }} {{ selected.group }}，手填值优先</span>
      </label>
      <div class="grid grid-cols-2 gap-3">
        <label>
          会话名称
          <input v-model.trim="p.name" placeholder="默认使用主机地址" />
        </label>
        <label>
          分组 · 用 / 分级
          <input
            v-model.trim="p.group"
            list="session-folders"
            maxlength="160"
            placeholder="未分组"
          />
        </label>
      </div>
      <datalist id="session-folders">
        <option
          v-for="g in new Set(sessions.profiles.map((t) => t.group).filter(Boolean))"
          :key="g"
          :value="g"
        />
      </datalist>
      <div class="grid grid-cols-[1fr_90px] gap-3">
        <label>
          主机地址
          <input
            v-model.trim="p.host"
            required
            placeholder="IP 或域名"
            autocomplete="off"
            pattern="[^\s/\\@]+"
          />
        </label>
        <label>
          端口
          <input
            v-model.number="p.port"
            @input="manual.add('port')"
            required
            type="number"
            min="1"
            max="65535"
          />
        </label>
      </div>
      <label>
        用户名
        <input
          v-model.trim="p.user"
          @input="manual.add('user')"
          required
          placeholder="登录用户"
          autocomplete="off"
        />
      </label>
      <label>
        认证方式
        <select v-model="p.auth" aria-label="认证方式">
          <option value="password">密码</option>
          <option value="key">本地私钥</option>
          <option value="interactive">键盘交互</option>
          <option value="agent">Windows OpenSSH Agent</option>
        </select>
      </label>
      <p v-if="p.auth === 'agent'" class="duplicate-note">使用本机已运行的 SSH Agent 中的公钥身份，连接时核验服务器并选择密钥。</p>
      <label v-if="p.auth === 'key'">
        私钥路径
        <div class="flex gap-2">
          <input v-model="p.keyPath" required placeholder="选择本机密钥文件" />
          <button class="icon" type="button" @click="choose"><FolderOpen /></button>
        </div>
      </label>
      <label v-if="gateways.length || p.jumpId">
        跳板机
        <select v-model="p.jumpId" aria-label="跳板机">
          <option value="">直接连接</option>
          <option v-if="missing" disabled :value="p.jumpId">原跳板不可用，请重新选择</option>
          <option v-for="g in gateways" :key="g.id" :value="g.id">
            {{ g.name }} · {{ g.user }}@{{ g.host }}:{{ g.port }}
          </option>
        </select>
      </label>
      <label v-if="initial?.blocked" class="check">
        <input type="checkbox" :checked="!p.blocked" @change="p.blocked = !p.blocked" />
        已核实代理要求并允许按当前设置连接
      </label>
      <div class="flex flex-wrap gap-3">
        <label class="check">
          <input v-model="save" type="checkbox" :disabled="!!initial" />
          保存会话
        </label>
        <label class="check" v-if="save && ['password','key'].includes(p.auth)">
          <input type="checkbox" v-model="p.remember" />
          在系统凭据库记住{{ p.auth === 'key' ? '口令' : '密码' }}
        </label>
      </div>
      <details class="extra-fields">
        <summary>会话资料与环境 {{ meta.env ? ' · ' + meta.env : '' }}</summary>
        <div class="grid grid-cols-2 gap-3 mt-3">
          <label>
            所属环境
            <select v-model="meta.env" @change="manual.add('env')" aria-label="所属环境">
              <option value="">未标记</option>
              <option v-for="v of environments" :key="v">{{ v }}</option>
            </select>
          </label>
          <label class="check">
            <input type="checkbox" v-model="meta.pin" />
            组内置顶
          </label>
          <label>
            负责人
            <input v-model.trim="meta.owner" @input="manual.add('owner')" maxlength="80" />
          </label>
          <label>
            到期时间
            <input type="date" v-model="meta.expires" />
          </label>
          <label class="col-span-2">
            会话标签
            <input
              v-model.trim="meta.tags"
              @input="manual.add('tags')"
              maxlength="160"
              placeholder="如 Web、容器、数据库"
            />
          </label>
          <label class="col-span-2">
            备注
            <input
              v-model.trim="meta.note"
              maxlength="500"
              placeholder="可搜索，请勿填写密码或密钥"
            />
          </label>
        </div>
      </details>
      <p v-if="duplicate" class="duplicate-note">
        已有相同登录目标 · {{ duplicate.group || '未分组' }} /
        {{ duplicate.name }}，将保留独立配置。
      </p>
      <p>连接时先核验服务器指纹，再根据认证方式提供凭据。</p>
      <div class="actions">
        <button class="ghost" type="button" @click="emit('cancel')">取消</button>
        <button
          v-if="save"
          type="button"
          class="ghost"
          :disabled="!p.host || !p.user || !p.port"
          @click="submit(false)"
        >
          仅保存
        </button>
        <button :disabled="p.blocked || missing" class="primary">连接</button>
      </div>
    </form>
  </div>
</template>
<style scoped>
.extra-fields {
  background: light-dark(#111a25, #f4f7fa);
  padding: 10px 12px;
  border: 1px solid light-dark(#2d3a4b, #c7d4e1);
  border-radius: 7px;
}
.extra-fields summary {
  cursor: pointer;
  color: var(--mint);
}
</style>
