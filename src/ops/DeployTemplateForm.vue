<script setup lang="ts">
import { uiText } from '../i18n'
import { computed } from 'vue'
import BatchTargets from './BatchTargets.vue'
import type { BatchCatalog, Parameter } from './batchModel'
import { checkLabels, defaultCheck, type Check, type Template } from './deployModel'

const draft = defineModel<Template>({ required: true })
const props = defineProps<{
  items: BatchCatalog[]
  choices: Record<string, string>
  busy: boolean
}>()
const emit = defineEmits<{
  reload: []
  connect: []
  choice: [profile: string, connection: string]
}>()
const fileMode = computed({
  get: () => draft.value.newFileMode.toString(8).padStart(3, '0'),
  set: (value: string) => {
    if (/^[0-7]{1,3}$/.test(value)) draft.value.newFileMode = parseInt(value, 8)
  },
})
const kinds = [
  ['text', '文本'],
  ['integer', '整数'],
  ['choice', '选项'],
  ['boolean', '布尔'],
  ['secret', '敏感参数'],
] as const
function addParameter() {
  let i = draft.value.parameters.length + 1
  while (draft.value.parameters.some((p) => p.name === 'ARG' + i)) i++
  draft.value.parameters.push({
    name: 'ARG' + i,
    label: 'ARG' + i,
    kind: 'text',
    default: '',
    choices: [],
    required: true,
  })
}
function changeKind(parameter: Parameter) {
  parameter.default = ''
  parameter.choices = []
}
function addStep() {
  let index = draft.value.steps.length + 1
  while (draft.value.steps.some((p) => p.name === 'Step ' + index)) index++
  draft.value.steps.push({
    name: 'Step ' + index,
    beforePublish: false,
    confirmBefore: false,
    body: '',
    timeoutSeconds: 120,
  })
}
function moveStep(i: number, offset: number) {
  const next = i + offset
  if (next < 0 || next >= draft.value.steps.length) return
  const [step] = draft.value.steps.splice(i, 1)
  draft.value.steps.splice(next, 0, step)
}
function addCheck() {
  draft.value.health.push({
    check: defaultCheck('http'),
    timeoutSeconds: 10,
    attempts: 3,
    intervalSeconds: 3,
  })
}
function setCheck(i: number, event: Event) {
  draft.value.health[i].check = defaultCheck(
    (event.target as HTMLSelectElement).value as Check['kind'],
  )
}
function setPort(enabled: boolean) {
  draft.value.preflight.port = enabled ? { port: 8080, listening: true } : null
}
</script>
<template>
  <section class="deploy-section">
    <h3>{{ uiText('部署模板设置') }}</h3>
    <div class="deploy-grid">
      <label class="field">
        {{ uiText('部署模板名称') }}
        <input
          v-model.trim="draft.name"
          :disabled="busy"
          maxlength="80"
          :placeholder="uiText('例如应用发布')"
        />
      </label>
      <label class="field">
        {{ uiText('部署环境限制') }}
        <select v-model="draft.environment" :disabled="busy">
          <option value="">{{ uiText('全部环境') }}</option>
          <option value="@none">{{ uiText('未设置环境') }}</option>
          <option v-for="v in ['生产', '测试', '开发']" :key="v" :value="v">{{ uiText(v) }}</option>
        </select>
      </label>
      <label class="field">
        {{ uiText('远端部署目录') }}
        <input v-model.trim="draft.directory" :disabled="busy" :placeholder="'/opt/app'" />
      </label>
      <label class="field">
        {{ uiText('发布文件名') }}
        <input
          v-model.trim="draft.artifactName"
          :disabled="busy"
          :placeholder="uiText('例如 app.tar.gz，脚本部署可留空')"
        />
      </label>
      <label class="field" v-if="draft.artifactName">
        {{ uiText('新文件权限（八进制）') }}
        <input v-model="fileMode" :disabled="busy" maxlength="3" inputmode="numeric" />
      </label>
    </div>
    <small>
      {{ uiText('选择已有普通远端目录。已有文件发布时保留属主和权限，并先建立独立备份。') }}
    </small>
  </section>
  <section class="deploy-section">
    <h3>{{ uiText('部署目标会话') }}</h3>
    <BatchTargets
      v-model="draft.members"
      :items="props.items"
      :choices="props.choices"
      :busy="busy"
      @reload="emit('reload')"
      @connect="emit('connect')"
      @choice="(profile, connection) => emit('choice', profile, connection)"
    />
  </section>
  <details class="deploy-section" :open="draft.parameters.length > 0 || undefined">
    <summary>{{ uiText('部署参数定义') }} · {{ draft.parameters.length }}</summary>
    <div v-for="(p, i) in draft.parameters" :key="i" class="deploy-parameters">
      <input
        v-model.trim="p.name"
        :aria-label="uiText('参数标识') + ' ' + (i + 1)"
        maxlength="32"
        :disabled="busy"
        @change="p.name = p.name.toUpperCase()"
      />
      <input
        v-model="p.label"
        :aria-label="uiText('参数名称') + ' ' + (i + 1)"
        maxlength="80"
        :disabled="busy"
      />
      <select
        v-model="p.kind"
        :aria-label="uiText('参数类型') + ' ' + (i + 1)"
        :disabled="busy"
        @change="changeKind(p)"
      >
        <option v-for="[kind, label] in kinds" :key="kind" :value="kind">
          {{ uiText(label) }}
        </option>
      </select>
      <input
        v-if="p.kind === 'choice'"
        :value="p.choices.join(',')"
        :aria-label="uiText('参数选项') + ' ' + (i + 1)"
        :disabled="busy"
        @input="
          p.choices = ($event.target as HTMLInputElement).value
            .split(/[,，]/)
            .map((v) => v.trim())
            .filter(Boolean)
        "
      />
      <input
        v-if="p.kind !== 'secret'"
        v-model="p.default"
        :aria-label="uiText('默认值') + ' ' + (i + 1)"
        :disabled="busy"
      />
      <label>
        <input type="checkbox" v-model="p.required" :disabled="busy" />
        {{ uiText('必填') }}
      </label>
      <button :disabled="busy" @click="draft.parameters.splice(i, 1)">{{ uiText('删除') }}</button>
    </div>
    <button :disabled="busy || draft.parameters.length >= 16" @click="addParameter">
      {{ uiText('添加部署参数') }}
    </button>
    <p>
      <code>$TIDE_PARAM_NAME</code>
      ·
      <code>$TIDE_RELEASE_VERSION</code>
      ·
      <code>$TIDE_DEPLOY_DIR</code>
      ·
      <code>$TIDE_DEPLOY_FILE</code>
      ·
      <code>$TIDE_DEPLOY_BACKUP</code>
    </p>
  </details>
  <section class="deploy-section">
    <h3>{{ uiText('部署预检设置') }}</h3>
    <div class="deploy-grid">
      <label class="field">
        {{ uiText('最低可用磁盘空间（MiB）') }}
        <input
          type="number"
          v-model.number="draft.preflight.minFreeMib"
          min="0"
          max="2000000"
          :disabled="busy"
        />
      </label>
      <label class="field">
        {{ uiText('预检要求的运行服务') }}
        <input v-model.trim="draft.preflight.service" placeholder="app.service" :disabled="busy" />
      </label>
      <label>
        <input
          type="checkbox"
          :checked="!!draft.preflight.port"
          :disabled="busy"
          @change="setPort(($event.target as HTMLInputElement).checked)"
        />
        {{ uiText('预检端口状态') }}
      </label>
      <div v-if="draft.preflight.port" class="op-row">
        <input
          :aria-label="uiText('预检端口')"
          type="number"
          min="1"
          max="65535"
          v-model.number="draft.preflight.port.port"
          :disabled="busy"
        />
        <select
          :aria-label="uiText('要求的端口状态')"
          v-model="draft.preflight.port.listening"
          :disabled="busy"
        >
          <option :value="true">{{ uiText('正在监听') }}</option>
          <option :value="false">{{ uiText('未监听') }}</option>
        </select>
      </div>
    </div>
  </section>
  <section class="deploy-section">
    <div class="op-row">
      <h3 class="grow">{{ uiText('自定义部署步骤') }}</h3>
      <button :disabled="busy || draft.steps.length >= 12" @click="addStep">
        {{ uiText('添加部署脚本步骤') }}
      </button>
    </div>
    <p>
      {{
        uiText('每个步骤在远端部署目录执行。前置脚本可准备环境，后置脚本可构建、解包或重启服务。')
      }}
    </p>
    <section v-for="(step, i) in draft.steps" :key="i" class="step-card">
      <div class="op-row wrap">
        <input
          class="grow"
          v-model.trim="step.name"
          :aria-label="uiText('步骤名称') + ' ' + (i + 1)"
          :disabled="busy"
          maxlength="80"
        />
        <select
          v-model="step.beforePublish"
          :aria-label="uiText('步骤位置') + ' ' + (i + 1)"
          :disabled="busy"
        >
          <option :value="true">{{ uiText('发布前') }}</option>
          <option :value="false">{{ uiText('发布后') }}</option>
        </select>
        <label>
          {{ uiText('超时（秒）') }}
          <input
            type="number"
            v-model.number="step.timeoutSeconds"
            min="5"
            max="3600"
            :aria-label="uiText('步骤超时') + ' ' + (i + 1)"
            :disabled="busy"
          />
        </label>
        <button :disabled="busy || i === 0" @click="moveStep(i, -1)">↑</button>
        <button :disabled="busy || i === draft.steps.length - 1" @click="moveStep(i, 1)">↓</button>
        <button :disabled="busy" @click="draft.steps.splice(i, 1)">{{ uiText('删除') }}</button>
      </div>
      <textarea
        v-model="step.body"
        rows="3"
        :aria-label="uiText('部署步骤脚本') + ' ' + (i + 1)"
        spellcheck="false"
        :disabled="busy"
      ></textarea>
      <label>
        <input v-model="step.confirmBefore" type="checkbox" :disabled="busy" />
        {{ uiText('此步骤前人工确认') }}
      </label>
    </section>
  </section>
  <section class="deploy-section">
    <h3>{{ uiText('部署调度与确认') }}</h3>
    <div class="deploy-grid">
      <label class="field">
        {{ uiText('同时执行上限') }}
        <input
          type="number"
          v-model.number="draft.schedule.concurrency"
          min="1"
          max="8"
          :disabled="busy"
        />
      </label>
      <label class="field">
        {{ uiText('每批目标') }}
        <input
          type="number"
          v-model.number="draft.schedule.batchSize"
          min="1"
          max="100"
          :disabled="busy"
        />
      </label>
      <label class="field">
        {{ uiText('文件与预检步骤超时（秒）') }}
        <input
          type="number"
          v-model.number="draft.schedule.timeoutSeconds"
          min="5"
          max="3600"
          :disabled="busy"
        />
      </label>
      <label>
        <input type="checkbox" v-model="draft.schedule.stopOnFailure" :disabled="busy" />
        {{ uiText('失败后停止排队') }}
      </label>
      <label>
        <input type="checkbox" v-model="draft.approveEachBatch" :disabled="busy" />
        {{ uiText('每批预检后人工确认') }}
      </label>
      <label>
        <input
          type="checkbox"
          v-model="draft.approvePublish"
          :disabled="busy || !draft.artifactName"
        />
        {{ uiText('原子发布前再次确认') }}
      </label>
    </div>
  </section>
  <section class="deploy-section">
    <div class="op-row">
      <h3 class="grow">{{ uiText('发布健康检查') }}</h3>
      <button :disabled="busy || draft.health.length >= 8" @click="addCheck">
        {{ uiText('添加健康检查') }}
      </button>
    </div>
    <section v-for="(health, i) in draft.health" :key="i" class="step-card">
      <div class="op-row wrap">
        <select
          :value="health.check.kind"
          :aria-label="uiText('健康检查类型') + ' ' + (i + 1)"
          @change="setCheck(i, $event)"
          :disabled="busy"
        >
          <option v-for="(label, key) in checkLabels" :value="key" :key="key">
            {{ uiText(label) }}
          </option>
        </select>
        <template v-if="health.check.kind === 'http'">
          <input
            class="grow"
            v-model.trim="health.check.url"
            :aria-label="uiText('健康检查地址') + ' ' + (i + 1)"
            :disabled="busy"
          />
          <input
            type="number"
            min="100"
            max="599"
            v-model.number="health.check.status"
            :aria-label="uiText('期望状态码') + ' ' + (i + 1)"
            :disabled="busy"
          />
        </template>
        <input
          v-else-if="health.check.kind === 'port'"
          type="number"
          min="1"
          max="65535"
          v-model.number="health.check.port"
          :aria-label="uiText('健康检查端口') + ' ' + (i + 1)"
          :disabled="busy"
        />
        <input
          v-else-if="health.check.kind === 'service'"
          class="grow"
          v-model.trim="health.check.unit"
          :aria-label="uiText('健康检查对象') + ' ' + (i + 1)"
          :disabled="busy"
          placeholder="app.service"
        />
        <input
          v-else
          class="grow"
          v-model.trim="health.check.name"
          :aria-label="uiText('健康检查对象') + ' ' + (i + 1)"
          :disabled="busy"
        />
        <button :disabled="busy" @click="draft.health.splice(i, 1)">{{ uiText('删除') }}</button>
      </div>
      <div class="op-row wrap">
        <label>
          {{ uiText('检测超时（秒）') }}
          <input
            type="number"
            v-model.number="health.timeoutSeconds"
            min="5"
            max="120"
            :disabled="busy"
          />
        </label>
        <label>
          {{ uiText('最多尝试次数') }}
          <input type="number" v-model.number="health.attempts" min="1" max="10" :disabled="busy" />
        </label>
        <label>
          {{ uiText('重试间隔（秒）') }}
          <input
            type="number"
            v-model.number="health.intervalSeconds"
            min="1"
            max="30"
            :disabled="busy"
          />
        </label>
      </div>
    </section>
  </section>
  <section class="deploy-section">
    <h3>{{ uiText('回滚步骤配置') }}</h3>
    <div class="op-row wrap" v-if="draft.artifactName">
      <label>
        <input
          type="checkbox"
          v-model="draft.rollback.restoreArtifact"
          :disabled="busy"
          @change="!draft.rollback.restoreArtifact && (draft.rollback.removeNewArtifact = false)"
        />
        {{ uiText('核验并恢复原始发布文件') }}
      </label>
      <label>
        <input
          type="checkbox"
          v-model="draft.rollback.removeNewArtifact"
          :disabled="busy || !draft.rollback.restoreArtifact"
        />
        {{ uiText('首次发布时允许回滚移除新增文件') }}
      </label>
    </div>
    <label class="field">
      {{ uiText('回滚脚本（可选）') }}
      <textarea
        rows="3"
        v-model="draft.rollback.script"
        :disabled="busy"
        spellcheck="false"
      ></textarea>
    </label>
    <label>
      {{ uiText('回滚脚本超时（秒）') }}
      <input
        type="number"
        v-model.number="draft.rollback.timeoutSeconds"
        min="5"
        max="3600"
        :disabled="busy"
      />
    </label>
    <label v-if="draft.health.length">
      <input type="checkbox" v-model="draft.rollback.checkHealth" :disabled="busy" />
      {{ uiText('回滚后执行模板健康检查') }}
    </label>
  </section>
</template>
<style scoped>
.deploy-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  align-items: start;
}
.deploy-parameters {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 8px 0;
  align-items: center;
}
.deploy-parameters input:not([type='checkbox']) {
  flex: 1 1 105px;
  min-width: 90px;
}
.step-card {
  display: grid;
  gap: 7px;
  padding: 10px;
  margin: 8px 0;
  border: 1px solid var(--line);
  border-radius: 6px;
}
.step-card input[type='number'],
.deploy-section input[type='number'] {
  max-width: 120px;
}
.wrap {
  flex-wrap: wrap;
}
.step-card textarea {
  width: 100%;
  resize: vertical;
}
.deploy-section > summary {
  cursor: pointer;
}
@media (max-width: 800px) {
  .deploy-grid {
    grid-template-columns: 1fr;
  }
}
</style>
