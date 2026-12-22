<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { useSessions } from '../sessions/store'
import { useOps } from './store'
import { Download, FileUp, FolderOpen, ShieldCheck } from 'lucide-vue-next'
type ExportReport = {
  profiles: number
  sshCredentials: number
  proxyCredentials: number
  tools: number
  warnings: string[]
}
type PreviewRow = {
  id: string
  name: string
  host: string
  user: string
  port: number
  group: string
  jumpId: string
  dependency: boolean
  selected: boolean
  status: string
  action: string
  target: string
  canMerge: boolean
  sshCredential: boolean
  proxyCredential: boolean
  identityFile?: string
}
type Preview = {
  stamp: string
  rows: PreviewRow[]
  added: number
  merged: number
  kept: number
  skipped: number
  sshCredentials: number
  proxyCredentials: number
  restoredCredentials: number
  preservedCredentials: number
  failedCredentials: number
  tools: number
  hasPreferences: boolean
  encrypted: boolean
  hasCredentials: boolean
  warnings: string[]
  snapshot: string
}
type SyncStatus = { directory: string; files: string[] }
const emit = defineEmits<{ lock: [busy: boolean] }>()
const s = useSessions(),
  ops = useOps()
const mode = ref<'export' | 'import' | 'sync'>('export'),
  group = ref(''),
  search = ref(''),
  selected = ref<string[]>(s.profiles.map((p) => p.id))
const format = ref<'encrypted' | 'json' | 'openssh'>('encrypted'),
  preferences = ref(true),
  code = ref(false),
  tools = ref(true),
  credentials = ref(false)
const exportPassword = ref(''),
  confirmPassword = ref(''),
  master = ref(''),
  auth = ref<'hello' | 'master'>('hello')
const fileName = ref(''),
  fileType = ref<'encrypted' | 'json' | 'openssh'>('json'),
  importPassword = ref('')
const importing = ref<Preview>(),
  selection = ref<string[] | null>(null),
  decisions = ref<Record<string, string>>({}),
  importPrefs = ref(false),
  importCode = ref(false),
  importTools = ref(true),
  importCredentials = ref(false),
  importGroup = ref(''),
  importSearch = ref('')
const approved = ref(''),
  error = ref(''),
  notice = ref(''),
  warnings = ref<string[]>([]),
  busy = ref(false),
  sync = ref<SyncStatus>()
let contents = ''
const groups = computed(() => [...new Set(s.profiles.map((p) => p.group))].sort())
const visible = computed(() =>
  s.profiles.filter(
    (p) =>
      (!group.value || p.group === (group.value === 'ungrouped' ? '' : group.value)) &&
      (!search.value ||
        [p.name, p.host, p.user].some((v) => v.toLowerCase().includes(search.value.toLowerCase()))),
  ),
)
const incomingGroups = computed(() =>
  [...new Set(importing.value?.rows.map((p) => p.group) ?? [])].sort(),
)
const incoming = computed(
  () =>
    importing.value?.rows.filter(
      (p) =>
        (!importGroup.value ||
          p.group === (importGroup.value === 'ungrouped' ? '' : importGroup.value)) &&
        (!importSearch.value ||
          [p.name, p.host, p.user].some((v) =>
            v.toLowerCase().includes(importSearch.value.toLowerCase()),
          )),
    ) ?? [],
)
const statusLabels: Record<string, string> = {
  new: '新会话',
  existing: '匹配本机会话',
  collision: '身份冲突',
  dependency: '跳板依赖未导入',
  excluded: '未选择',
}
const actionLabels: Record<string, string> = {
  add: '新增',
  keep: '保留本机',
  merge: '合并会话资料',
  clone: '复制为新会话',
  skip: '跳过',
}
function explain(e: unknown) {
  const labels: Record<string, string> = {
    password: '口令错误、太短或密文已损坏',
    stale: '本机配置或选项已变化，请重新预览',
    format: '配置格式无效或包含不支持的数据',
    large: '配置范围过大，请缩小选择',
    collision: '会话身份冲突，请选择复制为新会话或跳过',
    dependency: '有会话缺少跳板依赖',
    jumpCycle: '跳板机存在循环或超过层级限制',
    jumpLimit: '跳板层级超过限制',
    extension: '文件扩展名不符合当前导出格式',
    exists: '文件已存在，请选择不同的文件名',
    write: '无法保存配置文件',
    read: '无法读取配置文件',
    hello_canceled: 'Windows Hello 验证已取消',
    hello_denied: 'Windows Hello 验证未通过',
    hello_unavailable: 'Windows Hello 不可用，可使用已设置的主密码',
    authRequired: '需要先设置应用主密码或使用 Windows Hello',
    retry: '验证失败次数过多，请稍后重试',
    locked: '应用已锁定',
    invalid: '请选择会话并检查设置',
    vault: '系统凭据库操作失败',
  }
  error.value = labels[String(e)] || '配置迁移操作失败，请重试'
}
async function action(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  emit('lock', true)
  error.value = notice.value = ''
  warnings.value = []
  try {
    await fn()
  } catch (e) {
    explain(e)
  } finally {
    busy.value = false
    emit('lock', false)
    master.value = ''
  }
}
function selectVisible(on: boolean) {
  const ids = new Set(selected.value)
  for (const profile of visible.value) {
    if (on) ids.add(profile.id)
    else ids.delete(profile.id)
  }
  selected.value = [...ids]
}
function selectIncoming(on: boolean) {
  const ids = new Set(
    selection.value ?? importing.value?.rows.filter((r) => !r.dependency).map((r) => r.id) ?? [],
  )
  for (const row of incoming.value) {
    if (on) ids.add(row.id)
    else ids.delete(row.id)
  }
  selection.value = [...ids]
  approved.value = ''
}
function chosen(row: PreviewRow) {
  return selection.value === null || selection.value.includes(row.id)
}
function toggle(row: PreviewRow, on: boolean) {
  const ids = new Set(
    selection.value ?? importing.value?.rows.filter((r) => !r.dependency).map((r) => r.id) ?? [],
  )
  if (on) ids.add(row.id)
  else ids.delete(row.id)
  selection.value = [...ids]
  approved.value = ''
}
function save(toSync = false) {
  void action(async () => {
    const encrypted = toSync || format.value === 'encrypted',
      openssh = !toSync && format.value === 'openssh'
    if (
      encrypted &&
      ([...exportPassword.value].length < 8 || exportPassword.value !== confirmPassword.value)
    ) {
      error.value = '请输入至少 8 个字符的口令，确认口令须一致。'
      return
    }
    const result = await invoke<ExportReport | null>('migration_export', {
      options: {
        ids: selected.value,
        preferences: preferences.value && !openssh,
        code: code.value && !openssh,
        tools: tools.value,
        credentials: credentials.value && encrypted,
        sync: toSync,
      },
      password: encrypted ? exportPassword.value : null,
      master:
        credentials.value && encrypted && auth.value === 'master' ? master.value || null : null,
      openssh,
    })
    exportPassword.value = confirmPassword.value = ''
    if (result) {
      notice.value =
        uiText('已创建配置包') +
        ' · ' +
        result.profiles +
        ' ' +
        uiText('个会话') +
        ' · SSH ' +
        result.sshCredentials +
        ' · Proxy ' +
        result.proxyCredentials +
        ' · ' +
        result.tools +
        ' ' +
        uiText('项配置')
      warnings.value = result.warnings
      if (toSync) sync.value = await invoke('migration_sync', { choose: false, clear: false })
    }
  })
}
function resetFile() {
  contents = ''
  fileName.value = ''
  importing.value = undefined
  selection.value = null
  decisions.value = {}
  approved.value = ''
  importPassword.value = ''
  importCredentials.value = false
  error.value = notice.value = ''
  warnings.value = []
}
function detect(text: string) {
  try {
    const data = JSON.parse(text)
    fileType.value = data.format === 'TideTerm/secure-1' ? 'encrypted' : 'json'
  } catch {
    fileType.value = 'openssh'
  }
}
async function pick(event: Event) {
  resetFile()
  const picked = (event.target as HTMLInputElement).files?.[0]
  if (!picked) return
  fileName.value = picked.name
  if (picked.size > 12582912) {
    error.value = '配置范围过大，请缩小选择'
    return
  }
  try {
    contents = await picked.text()
    detect(contents)
  } catch {
    error.value = '无法读取配置文件'
  }
}
function options() {
  return {
    ids: selection.value,
    decisions: decisions.value,
    preferences: importPrefs.value,
    code: importCode.value,
    tools: importTools.value,
    credentials: importCredentials.value,
  }
}
function preview(apply = false) {
  void action(async () => {
    if (!contents) return
    if (fileType.value === 'encrypted' && [...importPassword.value].length < 8) {
      error.value = '请输入加密备份的口令。'
      return
    }
    if (apply && !approved.value) return
    const result = await invoke<Preview>('migration_import', {
      text: contents,
      password: fileType.value === 'encrypted' ? importPassword.value : null,
      openssh: fileType.value === 'openssh',
      options: options(),
      stamp: apply ? approved.value : null,
      master:
        apply && importCredentials.value && auth.value === 'master' ? master.value || null : null,
    })
    warnings.value = result.warnings
    if (!apply) {
      importing.value = result
      approved.value = result.stamp
      return
    }
    resetFile()
    notice.value =
      uiText('配置迁移完成') +
      ' · ' +
      uiText('新增') +
      ' ' +
      result.added +
      ' · ' +
      uiText('合并会话资料') +
      ' ' +
      result.merged +
      ' · ' +
      uiText('保留本机') +
      ' ' +
      result.kept +
      ' · ' +
      uiText('迁入凭据') +
      ' ' +
      result.restoredCredentials +
      ' · ' +
      uiText('保留已有凭据') +
      ' ' +
      result.preservedCredentials +
      ' · ' +
      uiText('凭据失败') +
      ' ' +
      result.failedCredentials
    warnings.value = result.warnings
    await Promise.all([s.refresh(), ops.refresh()])
  })
}
watch(
  [
    selection,
    decisions,
    importPrefs,
    importCode,
    importTools,
    importCredentials,
    importPassword,
    fileType,
  ],
  () => {
    approved.value = ''
  },
  { deep: true, flush: 'sync' },
)
watch(format, () => {
  if (format.value !== 'encrypted') credentials.value = false
})
function syncAction(choose = false, clear = false) {
  void action(async () => {
    sync.value = await invoke('migration_sync', { choose, clear })
  })
}
function syncRead(name: string) {
  void action(async () => {
    resetFile()
    contents = await invoke<string>('migration_sync_read', { name })
    fileName.value = name
    fileType.value = 'encrypted'
    mode.value = 'import'
  })
}
onMounted(() => syncAction())
onBeforeUnmount(() => {
  contents = ''
  exportPassword.value = confirmPassword.value = importPassword.value = master.value = ''
})
</script>
<template>
  <div class="op-row">
    <button :class="{ on: mode === 'export' }" @click="mode = 'export'">
      {{ uiText('选择性导出') }}
    </button>
    <button :class="{ on: mode === 'import' }" @click="mode = 'import'">
      {{ uiText('预览并导入') }}
    </button>
    <button :class="{ on: mode === 'sync' }" @click="mode = 'sync'">
      {{ uiText('多设备同步目录') }}
    </button>
  </div>
  <template v-if="mode === 'export' || mode === 'sync'">
    <div v-if="mode === 'sync'" class="migration-card">
      <b>{{ uiText('同步目录') }}</b>
      <p>{{ sync?.directory || uiText('未选择同步目录') }}</p>
      <div class="op-row">
        <button :disabled="busy" @click="syncAction(true)">
          <FolderOpen :size="15" />
          {{ uiText('选择同步目录') }}
        </button>
        <button :disabled="busy || !sync?.directory" @click="syncAction(false, true)">
          {{ uiText('断开同步目录') }}
        </button>
        <button :disabled="busy || !sync?.directory" @click="syncAction()">
          {{ uiText('刷新') }}
        </button>
      </div>
      <p>{{ uiText('每次保存生成独立加密版本。另一台设备从相同目录选择版本并预览冲突。') }}</p>

      <div class="migration-list" v-if="sync?.files.length">
        <div class="op-row entry" v-for="name in sync.files" :key="name">
          <span class="grow">{{ name }}</span>
          <button :disabled="busy" @click="syncRead(name)">{{ uiText('导入此版本') }}</button>
        </div>
      </div>
    </div>
    <div class="op-row">
      <select v-model="group" :aria-label="uiText('导出分组')">
        <option value="">{{ uiText('全部分组') }}</option>
        <option v-for="g in groups" :key="g" :value="g || 'ungrouped'">
          {{ g || uiText('未分组') }}
        </option>
      </select>
      <input class="grow" v-model="search" :placeholder="uiText('搜索会话、地址或分组')" />
      <button :disabled="busy" @click="selectVisible(true)">{{ uiText('选择筛选结果') }}</button>
      <button :disabled="busy" @click="selectVisible(false)">{{ uiText('取消选择') }}</button>
      <small>{{ selected.length }} / {{ s.profiles.length }}</small>
    </div>
    <div class="migration-list">
      <label class="entry" v-for="p in visible" :key="p.id">
        <input type="checkbox" v-model="selected" :value="p.id" :disabled="busy" />
        <span class="grow">
          <b>{{ p.name }}</b>
          <small>{{ p.user }}@{{ p.host }}:{{ p.port }} · {{ p.group || uiText('未分组') }}</small>
        </span>
        <small v-if="p.jumpId">{{ uiText('含跳板依赖') }}</small>
        <small v-if="p.remember || p.proxy?.remember">{{ uiText('设置记住凭据') }}</small>
      </label>
      <p v-if="!visible.length">{{ uiText('没有符合条件的会话') }}</p>
    </div>
    <div class="migration-card">
      <div class="op-row migration-wrap" v-if="mode === 'export'">
        <label>
          {{ uiText('导出格式') }}
          <select v-model="format" :disabled="busy">
            <option value="encrypted">{{ uiText('加密配置包') }}</option>
            <option value="json">{{ uiText('常规 JSON 配置') }}</option>
            <option value="openssh">OpenSSH config</option>
          </select>
        </label>
      </div>
      <div class="op-row migration-wrap">
        <label class="check" v-if="mode === 'sync' || format !== 'openssh'">
          <input type="checkbox" v-model="preferences" :disabled="busy" />
          {{ uiText('界面和工作区设置') }}
        </label>
        <label class="check">
          <input type="checkbox" v-model="tools" :disabled="busy" />
          {{ uiText('运维和隧道模板') }}
        </label>
        <label v-if="mode === 'sync' || format !== 'openssh'" class="check">
          <input type="checkbox" v-model="code" :disabled="busy" />
          {{ uiText('脚本与快捷命令正文') }}
        </label>
      </div>
      <template v-if="mode === 'sync' || format === 'encrypted'">
        <div class="migration-two">
          <label class="field">
            {{ uiText('配置包口令') }}
            <input
              type="password"
              v-model="exportPassword"
              autocomplete="new-password"
              :disabled="busy"
              :aria-label="uiText('配置包口令')"
            />
          </label>
          <label class="field">
            {{ uiText('确认配置包口令') }}
            <input
              type="password"
              v-model="confirmPassword"
              autocomplete="new-password"
              :disabled="busy"
              :aria-label="uiText('确认配置包口令')"
            />
          </label>
        </div>
        <label class="check">
          <input type="checkbox" v-model="credentials" :disabled="busy" />
          <ShieldCheck :size="16" />
          {{ uiText('迁移已记住的 SSH 登录密码和代理密码') }}
        </label>
        <p v-if="credentials">
          {{
            uiText(
              '需要源设备身份验证。凭据只写入口令加密包，导入设备再次验证身份后写入系统凭据库。',
            )
          }}
        </p>
      </template>
      <template v-if="credentials && (mode === 'sync' || format === 'encrypted')">
        <div class="op-row">
          <label>
            {{ uiText('身份验证方式') }}
            <select v-model="auth">
              <option value="hello">Windows Hello</option>
              <option value="master">{{ uiText('应用主密码') }}</option>
            </select>
          </label>
          <input
            v-if="auth === 'master'"
            class="grow"
            type="password"
            v-model="master"
            :aria-label="uiText('迁移授权主密码')"
            autocomplete="off"
          />
        </div>
      </template>
      <p>{{ uiText('依赖的跳板会话会自动纳入。OpenSSH 只支持可转换的登录和转发设置。') }}</p>
      <button
        class="primary"
        :disabled="
          busy ||
          !selected.length ||
          (mode === 'sync' && !sync?.directory) ||
          (credentials && auth === 'master' && !master)
        "
        @click="save(mode === 'sync')"
      >
        <Download :size="15" />
        {{ mode === 'sync' ? uiText('保存同步版本') : uiText('导出选择的配置') }}
      </button>
    </div>
  </template>
  <template v-else>
    <div class="migration-card">
      <label class="field">
        {{ uiText('选择配置文件') }}
        <input type="file" :disabled="busy" @change="pick" />
      </label>
      <div v-if="fileName" class="op-row migration-wrap">
        <small>{{ fileName }}</small>
        <select v-model="fileType" :aria-label="uiText('导入格式')" :disabled="busy">
          <option value="encrypted">{{ uiText('加密配置包') }}</option>
          <option value="json">{{ uiText('常规 JSON 配置') }}</option>
          <option value="openssh">OpenSSH config</option>
        </select>
      </div>
      <label v-if="fileType === 'encrypted'" class="field">
        {{ uiText('配置包口令') }}
        <input
          type="password"
          v-model="importPassword"
          :disabled="busy"
          :aria-label="uiText('配置包口令')"
        />
      </label>
      <div class="op-row migration-wrap">
        <label class="check">
          <input type="checkbox" v-model="importPrefs" :disabled="busy" />
          {{ uiText('恢复界面和工作区设置') }}
        </label>
        <label class="check">
          <input type="checkbox" v-model="importTools" :disabled="busy" />
          {{ uiText('恢复运维和隧道模板') }}
        </label>
        <label class="check">
          <input type="checkbox" v-model="importCode" :disabled="busy" />
          {{ uiText('恢复脚本和快捷命令') }}
        </label>
      </div>
      <button :disabled="busy || !fileName" @click="preview()">
        <FileUp :size="15" />
        {{ importing ? uiText('重新生成迁移预览') : uiText('预览配置迁移') }}
      </button>
    </div>
    <template v-if="importing">
      <div class="op-row migration-wrap">
        <span class="counter">{{ uiText('新增') }} {{ importing.added }}</span>
        <span class="counter">{{ uiText('合并会话资料') }} {{ importing.merged }}</span>
        <span class="counter">{{ uiText('保留本机') }} {{ importing.kept }}</span>
        <span class="counter">{{ uiText('跳过') }} {{ importing.skipped }}</span>
        <small>{{ importing.tools }} {{ uiText('项运维配置') }}</small>
      </div>
      <div class="op-row">
        <select v-model="importGroup" :aria-label="uiText('导入分组')">
          <option value="">{{ uiText('全部分组') }}</option>
          <option v-for="g in incomingGroups" :value="g || 'ungrouped'" :key="g">
            {{ g || uiText('未分组') }}
          </option>
        </select>
        <input v-model="importSearch" class="grow" :placeholder="uiText('搜索会话、地址或分组')" />
        <button :disabled="busy" @click="selectIncoming(true)">{{ uiText('选择筛选结果') }}</button>
        <button :disabled="busy" @click="selectIncoming(false)">{{ uiText('取消选择') }}</button>
      </div>
      <div class="migration-list">
        <div v-for="row in incoming" :key="row.id" class="entry migration-entry">
          <input
            type="checkbox"
            :checked="chosen(row) || row.dependency"
            :disabled="busy || row.dependency"
            @change="toggle(row, ($event.target as HTMLInputElement).checked)"
            :aria-label="uiText('选择迁移会话')"
          />
          <div class="grow">
            <b>{{ row.name }}</b>
            <small>
              {{ row.user }}@{{ row.host }}:{{ row.port }} · {{ row.group || uiText('未分组') }}
            </small>
            <small v-if="row.identityFile">{{ row.identityFile }}</small>
          </div>
          <small>
            {{
              row.dependency
                ? uiText('自动包含依赖')
                : uiText(statusLabels[row.status] || row.status)
            }}
          </small>
          <small v-if="row.sshCredential || row.proxyCredential">
            {{ row.sshCredential ? 'SSH ' : '' }}{{ row.proxyCredential ? 'Proxy' : '' }}
          </small>
          <select
            :aria-label="uiText('冲突处理')"
            :disabled="busy || !chosen(row)"
            :value="decisions[row.id] || row.action"
            @change="decisions[row.id] = ($event.target as HTMLSelectElement).value"
          >
            <option v-if="row.status === 'new'" value="add">{{ uiText(actionLabels.add) }}</option>
            <option v-if="row.canMerge" value="keep">{{ uiText(actionLabels.keep) }}</option>
            <option v-if="row.canMerge" value="merge">{{ uiText(actionLabels.merge) }}</option>
            <option value="clone">{{ uiText(actionLabels.clone) }}</option>
            <option value="skip">{{ uiText(actionLabels.skip) }}</option>
          </select>
        </div>
      </div>
      <label v-if="importing.encrypted && importing.hasCredentials" class="check">
        <input type="checkbox" v-model="importCredentials" :disabled="busy" />
        {{ uiText('迁入加密包中的 SSH 和代理密码') }}
      </label>
      <template v-if="importCredentials">
        <p>{{ uiText('已有凭据会被保留。迁入密码前需要验证目标设备身份。') }}</p>
        <div class="op-row">
          <select v-model="auth" :aria-label="uiText('身份验证方式')">
            <option value="hello">Windows Hello</option>
            <option value="master">{{ uiText('应用主密码') }}</option>
          </select>
          <input
            v-if="auth === 'master'"
            class="grow"
            v-model="master"
            type="password"
            :aria-label="uiText('迁移授权主密码')"
            autocomplete="off"
          />
        </div>
      </template>
      <div class="op-row">
        <small class="grow" v-if="!approved">
          {{ uiText('选项已变化，请重新生成迁移预览。') }}
        </small>
        <small v-else class="grow">
          {{ uiText('确认后先创建本机配置快照，再写入选择的数据。') }}
        </small>
        <button
          class="primary"
          :disabled="busy || !approved || (importCredentials && auth === 'master' && !master)"
          @click="preview(true)"
        >
          {{ uiText('确认配置迁移') }}
        </button>
      </div>
    </template>
  </template>
  <p v-if="error" role="alert">{{ uiText(error) }}</p>
  <p v-if="notice" role="status">{{ uiText(notice) }}</p>
  <div v-if="warnings.length" class="migration-card">
    <b>{{ uiText('导入与转换提示') }}</b>
    <p v-for="w in warnings" :key="w">{{ w }}</p>
  </div>
</template>
<style scoped>
.op-row {
  flex-wrap: wrap;
}
.migration-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 12px;
  display: grid;
  gap: 9px;
}
.migration-wrap {
  flex-wrap: wrap;
}
.migration-list {
  max-height: 290px;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 7px;
  flex: none;
}
.entry {
  padding: 9px 10px;
  display: flex;
  gap: 9px;
  align-items: center;
  border-bottom: 1px solid var(--line);
}
.entry:last-child {
  border-bottom: 0;
}
.entry span,
.entry .grow {
  min-width: 0;
  overflow-wrap: anywhere;
}
.entry b,
.entry small {
  display: block;
}
.entry input {
  flex: none;
}
.migration-two {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.migration-entry select {
  max-width: 150px;
}
</style>
