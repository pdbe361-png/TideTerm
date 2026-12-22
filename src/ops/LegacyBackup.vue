<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { ref } from 'vue'
import { Download, FileUp } from 'lucide-vue-next'
import { invoke } from '@tauri-apps/api/core'
import { useSessions } from '../sessions/store'
import { useOps } from './store'
type Report = {
  stamp: string
  profiles: number
  updatedProfiles: number
  items: number
  snippets: number
  skipped: number
  settings: boolean
  code: number
  targets: string[]
}
const emit = defineEmits<{ lock: [v: boolean] }>()
const s = useSessions(),
  ops = useOps()
const exportCode = ref(false),
  importCode = ref(false),
  encrypted = ref(false),
  extended = ref(false),
  exportPassword = ref(''),
  confirmPassword = ref(''),
  importPassword = ref(''),
  encryptedFile = ref(false),
  replaceExisting = ref(false),
  file = ref<File>(),
  preview = ref<Report>(),
  error = ref(''),
  note = ref(''),
  busy = ref(false)
let contents = ''
function reset() {
  preview.value = undefined
  contents = ''
  importPassword.value = ''
  error.value = note.value = ''
}
function pick(event: Event) {
  reset()
  file.value = (event.target as HTMLInputElement).files?.[0]
  encryptedFile.value = !!file.value?.name.toLowerCase().endsWith('.tidebackup')
}
async function request(fn: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  emit('lock', true)
  error.value = note.value = ''
  try {
    await fn()
  } catch (e) {
    if (e === 'stale') reset()
    const messages: Record<string, string> = {
      stale: '备份内容或本机记录已变化，请重新选择文件并预览。',
      format: '备份格式无效或包含不受支持的数据。',
      large: '备份不能超过 8 MiB。',
      exists: '文件已存在，请另选新文件名。',
      write: '写入失败，请选择支持硬链接的可写目录，例如本机 NTFS。',
      extension: '请使用 .json 文件名。',
      cleanup: '临时文件清理失败，请核对目标目录。',
      collision: '相同 ID 的会话指向其他主机或登录身份，整批已取消。',
      password: '备份口令错误、太短或密文已损坏。',
      crypto: '加密操作失败，请重试。',
    }
    error.value = messages[String(e)] ?? '操作失败，请检查文件内容和本地存储。'
  } finally {
    busy.value = false
    emit('lock', false)
  }
}
function save() {
  void request(async () => {
    if (
      encrypted.value &&
      ([...exportPassword.value].length < 8 || exportPassword.value !== confirmPassword.value)
    ) {
      error.value = '请输入至少 8 个字符的口令，确认口令须一致。'
      return
    }
    const password = encrypted.value ? exportPassword.value : null
    const count = await invoke<number | null>('export_backup', {
      includeCode: exportCode.value,
      password,
      extended: extended.value,
    })
    exportPassword.value = confirmPassword.value = ''
    if (count !== null) note.value = '已创建备份 · ' + count + ' 个会话'
  })
}
function restore(apply: boolean) {
  void request(async () => {
    if (!apply) {
      if (!file.value) return
      if (file.value.size > 12582912) throw 'large'
      contents = await file.value.text()
      try {
        encryptedFile.value = JSON.parse(contents)?.format === 'TideTerm/secure-1'
      } catch {
        throw 'format'
      }
      if (encryptedFile.value && [...importPassword.value].length < 8) {
        error.value = '请输入加密备份的口令。'
        return
      }
    } else if (!preview.value) return
    const result = await invoke<Report>('restore_backup', {
      text: contents,
      apply,
      stamp: preview.value?.stamp ?? null,
      includeCode: importCode.value,
      password: encryptedFile.value ? importPassword.value : null,
      replaceExisting: replaceExisting.value,
    })
    if (!apply) {
      preview.value = result
      return
    }
    reset()
    note.value =
      '已恢复 ' +
      result.profiles +
      ' 个会话、更新 ' +
      result.updatedProfiles +
      ' 个会话资料、' +
      result.items +
      ' 条运维配置、' +
      result.snippets +
      ' 条快捷命令。跳过 ' +
      result.skipped +
      ' 条。' +
      (result.settings ? '界面设置重启后生效。' : '')
    await Promise.all([s.refresh(), ops.refresh()]).catch(
      () => (error.value = '已写入，请重启后检查会话列表。'),
    )
  })
}
</script>
<template>
  <p>
    {{
      uiText(
        '配置含服务器地址、用户名、分组、项目和界面偏好。可使用独立口令加密备份。凭据、私钥路径、信任指纹、终端正文与启动选项从导出数据中排除，恢复的插件默认停用。',
      )
    }}
  </p>
  <template v-if="!preview">
    <div class="backup-block">
      <h3>{{ uiText('导出配置 ·') }} {{ s.profiles.length }} {{ uiText('个会话') }}</h3>
      <label class="check">
        <input v-model="encrypted" type="checkbox" :disabled="busy" />
        {{ uiText('使用口令加密备份（完整设置、可跨设备恢复）') }}
      </label>
      <div v-if="encrypted" class="backup-secrets">
        <label>
          {{ uiText('备份口令') }}
          <input
            v-model="exportPassword"
            :aria-label="uiText('备份口令')"
            type="password"
            autocomplete="new-password"
            maxlength="256"
            :disabled="busy"
          />
        </label>
        <label>
          {{ uiText('确认口令') }}
          <input
            v-model="confirmPassword"
            :aria-label="uiText('确认备份口令')"
            type="password"
            autocomplete="new-password"
            maxlength="256"
            :disabled="busy"
          />
        </label>
        <small>{{ uiText('至少 8 个字符，请妥善保存口令。') }}</small>
      </div>
      <label v-else class="check">
        <input v-model="extended" type="checkbox" :disabled="busy" />
        {{ uiText('包含完整终端和工作区偏好（新版 JSON 格式）') }}
      </label>
      <label class="check">
        <input v-model="exportCode" type="checkbox" :disabled="busy" />
        {{ uiText('同时导出快捷命令和部署脚本（正文可能有敏感信息）') }}
      </label>
      <button class="ghost" :disabled="busy" @click="save">
        <Download :size="15" />
        {{ uiText('另存为备份') }}
      </button>
    </div>
    <div class="backup-block">
      <h3>{{ uiText('从备份恢复') }}</h3>
      <input
        type="file"
        :disabled="busy"
        :aria-label="uiText('选择配置备份')"
        accept=".json,.tidebackup"
        @change="pick"
      />
      <label v-if="encryptedFile" class="backup-secrets">
        {{ uiText('解密口令') }}
        <input
          v-model="importPassword"
          :aria-label="uiText('解密备份口令')"
          type="password"
          autocomplete="off"
          maxlength="256"
          :disabled="busy"
        />
      </label>
      <label class="check">
        <input v-model="replaceExisting" type="checkbox" :disabled="busy" />
        {{ uiText('恢复已有会话的名称、分组、收藏、备注和界面偏好') }}
      </label>
      <label class="check">
        <input type="checkbox" v-model="importCode" :disabled="busy" />
        {{ uiText('允许恢复可信来源的快捷命令和部署脚本') }}
      </label>
      <button class="ghost" :disabled="busy || !file" @click="restore(false)">
        <FileUp :size="15" />
        {{ uiText('预览恢复') }}
      </button>
    </div>
  </template>
  <template v-else>
    <h3>
      {{ file?.name }} {{ uiText('· 新增') }} {{ preview.profiles }} {{ uiText('个会话 ·') }}
      {{ preview.items }} {{ uiText('条运维配置 ·') }} {{ preview.snippets }}
      {{ uiText('条快捷命令 · 更新') }} {{ preview.updatedProfiles }} {{ uiText('个会话资料') }}
    </h3>
    <p>
      {{ uiText('跳过') }} {{ preview.skipped }} {{ uiText('条。按记录 ID 核对登录身份。')
      }}{{ preview.settings ? uiText('将补充界面偏好。') : '' }}{{ uiText('备份包含') }}
      {{ preview.code }}
      {{ uiText('条命令或脚本。恢复后不执行、不连接，密钥路径和密码需重新绑定。') }}
    </p>
    <div class="op-list">
      <div class="op-item" v-for="(name, i) in preview.targets" :key="i">{{ name }}</div>
    </div>
    <div class="op-actions">
      <button class="ghost" :disabled="busy" @click="reset">{{ uiText('取消') }}</button>
      <button
        class="primary"
        :disabled="
          busy ||
          !(
            preview.settings ||
            preview.profiles ||
            preview.updatedProfiles ||
            preview.items ||
            preview.snippets
          )
        "
        @click="restore(true)"
      >
        {{ uiText('确认恢复') }}
      </button>
    </div>
  </template>
  <p role="alert" v-if="error">{{ uiMessage(error) }}</p>
  <p role="status" v-if="note">{{ uiMessage(note) }}</p>
</template>
<style scoped>
.backup-block {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  align-items: flex-start;
  border: 1px solid var(--line);
  border-radius: 9px;
}
h3 {
  font-size: 14px;
  font-weight: 600;
}
.backup-secrets {
  display: grid;
  gap: 9px;
}
.backup-secrets label {
  display: flex;
  gap: 10px;
  align-items: center;
}
.backup-secrets input {
  min-width: 180px;
  padding: 7px 9px;
  color: var(--text);
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 6px;
}
</style>
