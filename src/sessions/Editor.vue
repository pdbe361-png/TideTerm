<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { computed, reactive, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen, X } from 'lucide-vue-next'
import { uid, useSessions } from './store'
import { details, environments, identity, inherited } from './catalog'
import { profileBlocked, proxyName, type Profile, type ProxyConfig } from '../ipc'
import { resolveHops } from './route'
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
  ...(props.initial?.proxy ? { proxy: { ...props.initial.proxy } } : {}),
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
  sessions.profiles.filter((g) => !!resolveHops({ ...p, jumpId: g.id }, sessions.profiles)),
)
const route = computed(() => resolveHops(p, sessions.profiles))
const missing = computed(() => !!p.jumpId && !route.value)
const proxyKind = computed({
  get: () => p.proxy?.kind ?? '',
  set: (kind: ProxyConfig['kind'] | '') => {
    const blocked = profileBlocked(p)
    const previous = p.proxy
    if (!kind) {
      p.proxy = undefined
      p.blocked = blocked
      return
    }
    p.proxy = {
      kind,
      host: previous?.host ?? '',
      port: previous && previous.kind === kind ? previous.port : kind === 'socks5' ? 1080 : 8080,
      user: previous?.user ?? '',
      remember: previous?.remember ?? false,
      blocked,
    }
    p.blocked = true
  },
})
const invalidProxy = computed(
  () =>
    !!p.proxy &&
    (!p.proxy.host ||
      !p.proxy.port ||
      p.proxy.port < 1 ||
      p.proxy.port > 65535 ||
      /[\s/\\@]/.test(p.proxy.host) ||
      (p.proxy.kind === 'httpConnect' && p.proxy.user.includes(':'))),
)
function setBlocked(blocked: boolean) {
  if (p.proxy) p.proxy.blocked = blocked
  else p.blocked = blocked
}
async function choose() {
  p.keyPath = (await invoke<string | null>('select_key')) || p.keyPath
}
function submit(open = true) {
  if (
    !p.host.trim() ||
    !p.user.trim() ||
    invalidProxy.value ||
    (missing.value && (open || p.jumpId !== props.initial?.jumpId))
  )
    return
  emit(
    'connect',
    {
      ...p,
      meta: { ...meta },
      host: p.host.trim(),
      name: p.name.trim() || p.host.trim(),
      keyPath: p.auth === 'key' ? p.keyPath : '',
      remember: save.value && ['password', 'key'].includes(p.auth) && p.remember,
      blocked: p.proxy ? true : p.blocked,
      proxy: p.proxy
        ? { ...p.proxy, remember: save.value && !!p.proxy.user && p.proxy.remember }
        : undefined,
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
        <h2>
          {{
            exists ? uiText('编辑会话') : initial ? uiText('另存为新会话') : uiText('新建 SSH 连接')
          }}
        </h2>
        <button type="button" class="icon" :aria-label="uiText('关闭窗口')" @click="emit('cancel')">
          <X />
        </button>
      </div>
      <label v-if="!initial && sessions.presets.length">
        {{ uiText('会话模板') }}
        <select v-model="choice" :aria-label="uiText('会话模板')">
          <option value="">{{ uiText('自动匹配分组') }}</option>
          <option value="-">{{ uiText('不使用模板') }}</option>
          <option v-for="t in sessions.presets" :key="t.id" :value="t.id">{{ t.name }}</option>
        </select>
        <span v-if="selected">
          {{ uiText('来源 ·') }} {{ selected.name }} {{ selected.group
          }}{{ uiText('，手填值优先') }}
        </span>
      </label>
      <div class="grid grid-cols-2 gap-3">
        <label>
          {{ uiText('会话名称') }}
          <input v-model.trim="p.name" :placeholder="uiText('默认使用主机地址')" />
        </label>
        <label>
          {{ uiText('分组 · 用 / 分级') }}
          <input
            v-model.trim="p.group"
            list="session-folders"
            maxlength="160"
            :placeholder="uiText('未分组')"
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
          {{ uiText('主机地址') }}
          <input
            v-model.trim="p.host"
            required
            :placeholder="uiText('IP 或域名')"
            autocomplete="off"
            pattern="[^\s/\\@]+"
          />
        </label>
        <label>
          {{ uiText('端口') }}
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
        {{ uiText('用户名') }}
        <input
          v-model.trim="p.user"
          @input="manual.add('user')"
          required
          :placeholder="uiText('登录用户')"
          autocomplete="off"
        />
      </label>
      <label>
        {{ uiText('认证方式') }}
        <select v-model="p.auth" :aria-label="uiText('认证方式')">
          <option value="password">{{ uiText('密码') }}</option>
          <option value="key">{{ uiText('本地私钥') }}</option>
          <option value="interactive">{{ uiText('键盘交互') }}</option>
          <option value="agent">Windows OpenSSH Agent</option>
        </select>
      </label>
      <p v-if="p.auth === 'agent'" class="duplicate-note">
        {{ uiText('使用本机已运行的 SSH Agent 中的公钥身份，连接时核验服务器并选择密钥。') }}
      </p>
      <label v-if="p.auth === 'key'">
        {{ uiText('私钥路径') }}
        <div class="flex gap-2">
          <input v-model="p.keyPath" required :placeholder="uiText('选择本机密钥文件')" />
          <button class="icon" type="button" @click="choose"><FolderOpen /></button>
        </div>
      </label>
      <label v-if="gateways.length || p.jumpId">
        {{ uiText('跳板机') }}
        <select v-model="p.jumpId" :aria-label="uiText('跳板机')">
          <option value="">{{ uiText('直接连接') }}</option>
          <option v-if="missing" disabled :value="p.jumpId">
            {{ uiText('原跳板不可用，请重新选择') }}
          </option>
          <option v-for="g in gateways" :key="g.id" :value="g.id">
            {{ g.name }} · {{ g.user }}@{{ g.host }}:{{ g.port }}
          </option>
        </select>
      </label>
      <label>
        {{ uiText('代理方式') }}
        <select v-model="proxyKind" :aria-label="uiText('代理方式')">
          <option value="">{{ uiText('不使用代理') }}</option>
          <option value="httpConnect">HTTP CONNECT</option>
          <option value="socks5">SOCKS5</option>
        </select>
      </label>
      <template v-if="p.proxy">
        <div class="grid grid-cols-[1fr_100px] gap-3">
          <label>
            {{ uiText('代理地址') }}
            <input
              v-model.trim="p.proxy.host"
              :aria-label="uiText('代理地址')"
              required
              maxlength="255"
              autocomplete="off"
            />
          </label>
          <label>
            {{ uiText('代理端口') }}
            <input
              v-model.number="p.proxy.port"
              :aria-label="uiText('代理端口')"
              required
              type="number"
              min="1"
              max="65535"
            />
          </label>
        </div>
        <label>
          {{ uiText('代理用户名（可选）') }}
          <input
            v-model.trim="p.proxy.user"
            :aria-label="uiText('代理用户名（可选）')"
            maxlength="255"
            autocomplete="off"
          />
        </label>
        <label v-if="save && p.proxy.user" class="check">
          <input type="checkbox" v-model="p.proxy.remember" />
          {{ uiText('记住代理密码') }}
        </label>
        <p>{{ uiText('代理将由上一跳连接，无跳板时由本机连接。代理与 SSH 身份分别验证。') }}</p>
      </template>
      <div v-if="route?.length || p.proxy" class="route-preview" data-testid="route-preview">
        <small>{{ uiText('连接顺序') }} · {{ route?.length ?? 0 }} {{ uiText('跳板机') }}</small>
        <ol>
          <li v-for="(hop, i) in route" :key="hop.id">
            {{ i + 1 }}.
            <span v-if="hop.proxy">{{ proxyName(hop) }} →</span>
            {{ hop.name }} · {{ hop.user }}@{{ hop.host }}:{{ hop.port }}
          </li>
          <li>
            {{ (route?.length ?? 0) + 1 }}.
            <span v-if="p.proxy">{{ proxyName(p) }} →</span>
            {{ uiText('目标主机') }} · {{ p.user }}@{{ p.host }}:{{ p.port }}
          </li>
        </ol>
      </div>
      <label v-if="initial && profileBlocked(initial)" class="check">
        <input
          type="checkbox"
          :checked="!profileBlocked(p)"
          @change="setBlocked(!profileBlocked(p))"
        />
        {{ uiText('已核实代理要求并允许按当前设置连接') }}
      </label>
      <div class="flex flex-wrap gap-3">
        <label class="check">
          <input v-model="save" type="checkbox" :disabled="!!initial" />
          {{ uiText('保存会话') }}
        </label>
        <label class="check" v-if="save && ['password', 'key'].includes(p.auth)">
          <input type="checkbox" v-model="p.remember" />
          {{ uiText('在系统凭据库记住') }}{{ p.auth === 'key' ? uiText('口令') : uiText('密码') }}
        </label>
      </div>
      <details class="extra-fields">
        <summary>
          {{ uiText('会话资料与环境') }} {{ meta.env ? ' · ' + uiMessage(meta.env) : '' }}
        </summary>
        <div class="grid grid-cols-2 gap-3 mt-3">
          <label>
            {{ uiText('所属环境') }}
            <select v-model="meta.env" @change="manual.add('env')" :aria-label="uiText('所属环境')">
              <option value="">{{ uiText('未标记') }}</option>
              <option v-for="v of environments" :key="v">{{ uiMessage(v) }}</option>
            </select>
          </label>
          <label class="check">
            <input type="checkbox" v-model="meta.pin" />
            {{ uiText('组内置顶') }}
          </label>
          <label>
            {{ uiText('负责人') }}
            <input v-model.trim="meta.owner" @input="manual.add('owner')" maxlength="80" />
          </label>
          <label>
            {{ uiText('到期时间') }}
            <input type="date" v-model="meta.expires" />
          </label>
          <label class="col-span-2">
            {{ uiText('会话标签') }}
            <input
              v-model.trim="meta.tags"
              @input="manual.add('tags')"
              maxlength="160"
              :placeholder="uiText('如 Web、容器、数据库')"
            />
          </label>
          <label class="col-span-2">
            {{ uiText('备注') }}
            <input
              v-model.trim="meta.note"
              maxlength="500"
              :placeholder="uiText('可搜索，请勿填写密码或密钥')"
            />
          </label>
        </div>
      </details>
      <p v-if="duplicate" class="duplicate-note">
        {{ uiText('已有相同登录目标 ·') }} {{ duplicate.group || uiText('未分组') }} /
        {{ duplicate.name }}{{ uiText('，将保留独立配置。') }}
      </p>
      <p>{{ uiText('连接时先核验服务器指纹，再根据认证方式提供凭据。') }}</p>
      <div class="actions">
        <button class="ghost" type="button" @click="emit('cancel')">{{ uiText('取消') }}</button>
        <button
          v-if="save"
          type="button"
          class="ghost"
          :disabled="
            !p.host ||
            !p.user ||
            !p.port ||
            invalidProxy ||
            (missing && p.jumpId !== initial?.jumpId)
          "
          @click="submit(false)"
        >
          {{ uiText('仅保存') }}
        </button>
        <button :disabled="profileBlocked(p) || missing || invalidProxy" class="primary">
          {{ uiText('连接') }}
        </button>
      </div>
    </form>
  </div>
</template>
<style scoped>
.route-preview {
  padding: 8px 12px;
  border: 1px solid var(--border, #293746);
  border-radius: 6px;
  overflow-wrap: anywhere;
}
.route-preview ol {
  margin: 5px 0 0;
  font-size: 12px;
  line-height: 1.6;
}

.extra-fields {
  background: light-dark(#f4f7fa, #111a25);
  padding: 10px 12px;
  border: 1px solid light-dark(#c7d4e1, #2d3a4b);
  border-radius: 7px;
}
.extra-fields summary {
  cursor: pointer;
  color: var(--mint);
}
</style>
