<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { ref, onMounted } from 'vue'
import { invoke } from '@tauri-apps/api/core'
type Report = {
  profiles: number
  updatedProfiles: number
  items: number
  skipped: number
  stamp: string
  settings: boolean
  targets: string[]
}
type Info = {
  keys: string[]
  automatic: string[]
  automaticEnabled: boolean
  report?: Report
  isolated: boolean
}
const emit = defineEmits<{ restored: [] }>()
const keys = ref<string[]>([]),
  automatic = ref<string[]>([]),
  automaticEnabled = ref(true),
  replaceExisting = ref(false),
  key = ref(''),
  busy = ref(false),
  message = ref(''),
  preview = ref<Report>(),
  isolated = ref(false)
async function run(op: string) {
  if (busy.value) return
  const stamp = preview.value?.stamp
  busy.value = true
  preview.value = undefined
  message.value = ''
  try {
    const auto = key.value.startsWith('auto:')
    const r = await invoke<Info>('config_snapshots', {
      op,
      key: auto ? key.value.slice(5) : key.value,
      stamp,
      automatic: auto,
      replaceExisting: replaceExisting.value,
    })
    keys.value = r.keys
    automatic.value = r.automatic
    automaticEnabled.value = r.automaticEnabled
    isolated.value = r.isolated
    if (
      op === 'create' ||
      !(auto ? r.automatic.includes(key.value.slice(5)) : r.keys.includes(key.value))
    )
      key.value = r.keys[0] || (r.automatic[0] && 'auto:' + r.automatic[0]) || ''
    if (op === 'preview') preview.value = r.report
    if (op === 'check') message.value = '当前数据库检查通过'
    if (op === 'create') message.value = '已创建加密快照'
    if (op === 'apply') {
      message.value =
        '已恢复 ' +
        r.report?.profiles +
        ' 条会话、更新 ' +
        r.report?.updatedProfiles +
        ' 条会话资料。界面偏好重启后生效。'
      emit('restored')
    }
  } catch {
    message.value =
      op === 'check'
        ? '检查失败，请保留原库并检查磁盘。'
        : '操作失败，请检查快照完整性、Windows 账户和本机存储后重新预览。'
  } finally {
    busy.value = false
  }
}
function resetPreview() {
  preview.value = undefined
  message.value = ''
}
onMounted(() => void run('list'))
</script>
<template>
  <details :open="isolated" class="safety">
    <summary>{{ uiText('数据库与配置快照') }}</summary>
    <p v-if="isolated" role="alert">
      {{
        uiText('原库暂不可用，已切换到独立的 recovery 目录。恢复仅写入当前隔离库，不会覆盖原文件。')
      }}
    </p>
    <p>
      {{
        uiText(
          '本机 Windows 账户加密，保留最近 5 份手动快照和 7 份自动快照。版本升级或每日首次运行时创建自动配置快照。包含完整界面设置，会话资料、项目及布局，排除凭据、脚本、历史和终端输出。',
        )
      }}
    </p>
    <nav>
      <button :disabled="busy" @click="run('check')">{{ uiText('检查数据库') }}</button>
      <button :disabled="busy" @click="run('create')">{{ uiText('创建配置快照') }}</button>
      <button :disabled="busy || isolated" @click="run(automaticEnabled ? 'auto-off' : 'auto-on')">
        {{ automaticEnabled ? uiText('关闭自动快照') : uiText('开启自动快照') }}
      </button>
      <select
        v-model="key"
        :aria-label="uiText('选择配置快照')"
        :disabled="busy || (!keys.length && !automatic.length)"
        @change="resetPreview"
      >
        <option v-if="!keys.length && !automatic.length" value="">{{ uiText('尚无快照') }}</option>
        <option v-for="k in keys" :key="k" :value="k">
          {{ uiText('手动 ·') }} {{ new Date(Number(k.slice(0, 13))).toLocaleString() }} ·
          {{ k.slice(-5) }}
        </option>
        <option v-for="k in automatic" :key="'auto:' + k" :value="'auto:' + k">
          {{ uiText('自动 ·') }} {{ new Date(Number(k.slice(0, 13))).toLocaleString() }} ·
          {{ k.slice(-5) }}
        </option>
      </select>
      <button :disabled="busy || !key" @click="run('preview')">{{ uiText('预览恢复') }}</button>
    </nav>
    <label class="check">
      <input v-model="replaceExisting" type="checkbox" :disabled="busy" @change="resetPreview" />
      {{ uiText('恢复已有会话显示资料与界面设置') }}
    </label>
    <div v-if="preview" class="preview">
      <p>
        {{ uiText('将新增') }} {{ preview.profiles }} {{ uiText('条会话、更新') }}
        {{ preview.updatedProfiles }} {{ uiText('条会话资料、') }}{{ preview.items }}
        {{ uiText('条管理项') }}{{ preview.settings ? uiText('及基本偏好') : ''
        }}{{ uiText('，跳过') }} {{ preview.skipped }} {{ uiText('项。登录身份与凭据绑定保留。') }}
      </p>
      <p v-if="preview.targets.length">{{ preview.targets.join('、') }}</p>
      <button
        class="primary"
        :disabled="
          busy ||
          !(preview.profiles || preview.updatedProfiles || preview.items || preview.settings)
        "
        @click="run('apply')"
      >
        {{ uiText('确认恢复') }}
      </button>
      <button class="ghost" @click="preview = undefined">{{ uiText('取消恢复') }}</button>
    </div>
    <p role="status">{{ busy ? uiText('处理中…') : uiMessage(message) }}</p>
  </details>
</template>
<style scoped>
.safety {
  margin: 12px 0;
  padding: 12px;
  background: light-dark(#f4f7fa, #101925);
  border: 1px solid var(--line);
  border-radius: 8px;
}
summary {
  color: var(--mint);
  cursor: pointer;
}
p {
  margin-top: 8px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
[role='alert'] {
  color: light-dark(#835915, #ffc178);
}
.preview p {
  max-height: 85px;
  overflow: auto;
}
select {
  width: auto;
  min-width: 220px;
  flex: 1;
  color: light-dark(#225b83, #cfe3ff);
  background: light-dark(#e9f0f6, #172637);
  border-radius: 6px;
}
</style>
