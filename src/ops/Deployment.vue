<script setup lang="ts">
import { profileBlocked } from '../ipc'
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { useSessions, uid } from '../sessions/store'
import { eligibleConnections, phases, type BatchCatalog, type Binding } from './batchModel'
import {
  blankTemplate,
  deployError,
  recoveryLabels,
  rollbackCandidates,
  stageDetail,
  stageTitle,
  unknownRow,
  type Revision,
  type Review,
  type Snapshot,
  type Template,
} from './deployModel'
import DeployTemplateForm from './DeployTemplateForm.vue'
import DeploymentResults from './DeploymentResults.vue'
import DeployHistory from './DeployHistory.vue'
import DeployParameters from './DeployParameters.vue'
const emit = defineEmits<{ close: [] }>()
const sessions = useSessions(),
  items = ref<BatchCatalog[]>([]),
  templates = ref<Revision[]>([]),
  versions = ref<Revision[]>([])
const draft = ref<Template>(blankTemplate()),
  saved = ref<Template>(),
  chosenId = ref(''),
  chosenRev = ref(0),
  view = ref<'template' | 'run' | 'review' | 'result' | 'history' | 'rollback'>('template')
const error = ref(''),
  status = ref(''),
  busy = ref(false),
  runIds = ref<string[]>([]),
  choices = ref<Record<string, string>>({}),
  release = ref(''),
  artifactPath = ref(''),
  values = ref<Record<string, string>>({}),
  keepOutput = ref(false),
  review = ref<Review>(),
  current = ref<Snapshot>(),
  rollbackSource = ref<Snapshot>(),
  checkedUnknown = ref(false)
let polling: ReturnType<typeof setInterval> | undefined
let checking: Promise<void> | undefined
let disposed = false
const active = computed(() => !!current.value && current.value.header.endedAt === null)
const sameDraft = computed(
  () => !!saved.value && JSON.stringify(draft.value) === JSON.stringify(saved.value),
)
const latest = computed(() => templates.value.find((t) => t.id === chosenId.value)?.rev ?? 0)
const recovering = computed(() => view.value === 'rollback' || !!review.value?.rollback)
const candidates = computed(() =>
  rollbackSource.value ? rollbackCandidates(rollbackSource.value) : [],
)
const recoveryTemplate = computed(() => rollbackSource.value?.header.template)
const reviewTemplate = computed(() =>
  review.value?.rollback ? recoveryTemplate.value : saved.value,
)
const memberProfiles = computed(() =>
  (recovering.value
    ? candidates.value.map((row) => row.target.profileId)
    : (saved.value?.members ?? [])
  ).flatMap((id) => sessions.profiles.find((p) => p.id === id) ?? []),
)
const hasUnknown = computed(() =>
  candidates.value.some((row) => runIds.value.includes(row.target.profileId) && unknownRow(row)),
)
const canRollback = computed(
  () =>
    !active.value &&
    runIds.value.length > 0 &&
    bindings.value.length === runIds.value.length &&
    (!hasUnknown.value || checkedUnknown.value),
)
const bindings = computed<Binding[]>(() =>
  runIds.value.flatMap((id) => {
    const profile = memberProfiles.value.find((p) => p.id === id)
    if (!profile) return []
    const pool = eligibleConnections(profile, sessions.tabs),
      tab = pool.find((t) => t.connectionId === choices.value[id]) ?? pool[0]
    return tab ? [{ profileId: id, id: { tabId: tab.tabId, connectionId: tab.connectionId } }] : []
  }),
)
const canPreview = computed(
  () =>
    sameDraft.value &&
    !active.value &&
    runIds.value.length > 0 &&
    bindings.value.length === runIds.value.length &&
    !!release.value.trim() &&
    (!saved.value?.artifactName || !!artifactPath.value.trim()),
)
function choice(profile: string, connection: string) {
  choices.value = { ...choices.value, [profile]: connection }
}
function resetRun() {
  runIds.value = [...(saved.value?.members ?? [])]
  values.value = {}
  release.value = ''
  artifactPath.value = ''
  keepOutput.value = false
}
async function refresh() {
  items.value = await invoke<BatchCatalog[]>('batch_catalog_list')
  templates.value = await invoke<Revision[]>('deploy_template_list')
}
async function loadRevision() {
  if (!chosenId.value || !chosenRev.value) return
  draft.value = await invoke<Template>('deploy_template_read', {
    id: chosenId.value,
    rev: chosenRev.value,
  })
  saved.value = JSON.parse(JSON.stringify(draft.value))
  resetRun()
}
async function loadHead() {
  error.value = status.value = ''
  busy.value = true
  try {
    if (!chosenId.value) {
      newTemplate()
      return
    }
    versions.value = await invoke<Revision[]>('deploy_template_versions', { id: chosenId.value })
    chosenRev.value = versions.value[0]?.rev ?? 0
    await loadRevision()
  } catch (reason) {
    error.value = deployError(reason)
  } finally {
    busy.value = false
  }
}
async function revisionChanged() {
  busy.value = true
  try {
    await loadRevision()
    error.value = status.value = ''
  } catch (reason) {
    error.value = deployError(reason)
  } finally {
    busy.value = false
  }
}
function newTemplate() {
  chosenId.value = ''
  chosenRev.value = 0
  versions.value = []
  saved.value = undefined
  draft.value = blankTemplate()
  resetRun()
  view.value = 'template'
  error.value = status.value = ''
}
async function save(asNew = false) {
  if (busy.value || !draft.value.name.trim()) return
  busy.value = true
  error.value = status.value = ''
  try {
    const template = JSON.parse(JSON.stringify(draft.value)) as Template
    if (asNew) {
      template.id = uid()
      template.rev = 0
    }
    const result = await invoke<Template>('deploy_template_save', { template })
    chosenId.value = result.id
    chosenRev.value = result.rev
    draft.value = result
    saved.value = JSON.parse(JSON.stringify(result))
    await refresh()
    versions.value = await invoke<Revision[]>('deploy_template_versions', { id: result.id })
    resetRun()
    status.value = '部署模板版本已保存。'
  } catch (reason) {
    error.value = deployError(reason)
  } finally {
    busy.value = false
  }
}
async function archive() {
  if (!saved.value || busy.value || saved.value.rev !== latest.value) return
  busy.value = true
  try {
    await invoke('deploy_template_archive', { id: saved.value.id, rev: saved.value.rev })
    await refresh()
    newTemplate()
    status.value = '部署模板已归档。'
  } catch (reason) {
    error.value = deployError(reason)
  } finally {
    busy.value = false
  }
}
function showRun() {
  if (sameDraft.value && !active.value) {
    if (rollbackSource.value) {
      rollbackSource.value = undefined
      resetRun()
    }
    view.value = 'run'
    error.value = ''
  }
}
function showRollback(source: Snapshot) {
  if (active.value || busy.value) return
  rollbackSource.value = source
  checkedUnknown.value = false
  runIds.value = []
  values.value = {}
  keepOutput.value = false
  error.value = status.value = ''
  view.value = 'rollback'
}
function rollbackConnection(id: string) {
  const profile = memberProfiles.value.find((p) => p.id === id)
  return profile && eligibleConnections(profile, sessions.tabs).length
    ? uiText('已连接')
    : uiText('待连接')
}
async function prepareRollback() {
  if (!rollbackSource.value || !canRollback.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const prepared = await invoke<Review>('deploy_rollback_preview', {
      request: {
        run: rollbackSource.value.header.run,
        targets: bindings.value,
        values: recoveryTemplate.value?.rollback.script.trim() ? values.value : {},
        checkedUnknown: checkedUnknown.value,
        keepOutput: keepOutput.value,
      },
    })
    if (disposed) {
      await invoke('deploy_discard_preview', { token: prepared.token }).catch(() => {})
      return
    }
    review.value = prepared
    view.value = 'review'
  } catch (reason) {
    error.value = deployError(reason)
  } finally {
    busy.value = false
  }
}
async function file() {
  const path = await invoke<string | null>('deploy_choose_artifact')
  if (path) artifactPath.value = path
}
async function prepare() {
  if (!canPreview.value || busy.value || !saved.value) return
  busy.value = true
  error.value = ''
  try {
    const prepared = await invoke<Review>('deploy_preview', {
      request: {
        template: { id: saved.value.id, rev: saved.value.rev },
        release: release.value.trim(),
        targets: bindings.value,
        artifactPath: saved.value.artifactName ? artifactPath.value.trim() : null,
        values: values.value,
        keepOutput: keepOutput.value,
      },
    })
    if (disposed) {
      await invoke('deploy_discard_preview', { token: prepared.token }).catch(() => {})
      return
    }
    review.value = prepared
    view.value = 'review'
  } catch (reason) {
    error.value = deployError(reason)
  } finally {
    busy.value = false
  }
}
async function discard() {
  const token = review.value?.token
  const rollback = review.value?.rollback
  review.value = undefined
  if (token) await invoke('deploy_discard_preview', { token }).catch(() => {})
  if (view.value === 'review') view.value = rollback ? 'rollback' : 'run'
}
async function checkStatus(force = false) {
  if (checking) {
    await checking
    if (!force) return
  }
  if (disposed) return
  const known =
    !force && current.value
      ? {
          run: current.value.header.run,
          sequence: current.value.header.sequence,
        }
      : null
  const task = invoke<Snapshot | null>('deploy_status', { known }).then((snapshot) => {
    if (snapshot && !disposed) current.value = snapshot
  })
  checking = task
  try {
    await task
  } finally {
    if (checking === task) checking = undefined
  }
}
async function start() {
  if (!review.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await invoke('deploy_start', { token: review.value.token })
    const rollback = review.value.rollback
    review.value = undefined
    values.value = {}
    if (rollback) {
      rollbackSource.value = undefined
      resetRun()
    }
    view.value = 'result'
    await checkStatus(true).catch(() => {})
  } catch (reason) {
    error.value = deployError(reason)
    await discard()
  } finally {
    busy.value = false
  }
}
async function control(action: string, gate?: string) {
  if (!current.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    await invoke('deploy_control', { run: current.value.header.run, action, gate: gate ?? null })
    await checkStatus(true)
  } catch (reason) {
    error.value = deployError(reason)
  } finally {
    busy.value = false
  }
}
function connectMissing() {
  for (const profile of memberProfiles.value.filter(
    (p) => runIds.value.includes(p.id) && !eligibleConnections(p, sessions.tabs).length,
  )) {
    const connecting = sessions.tabs.some(
      (t) =>
        t.target.type === 'ssh' &&
        t.target.profile.id === profile.id &&
        !t.dormant &&
        t.phase !== 'offline',
    )
    if (
      !connecting &&
      !profileBlocked(profile) &&
      profile.user &&
      (profile.auth !== 'key' || profile.keyPath)
    )
      sessions.open({ type: 'ssh', profile }, profile.name)
  }
  emit('close')
}
onMounted(async () => {
  try {
    await refresh()
    if (templates.value.length) {
      chosenId.value = templates.value[0].id
      await loadHead()
    }
    await checkStatus()
    if (active.value) view.value = 'result'
    if (!disposed) polling = setInterval(() => void checkStatus().catch(() => {}), 750)
  } catch (reason) {
    error.value = deployError(reason)
  }
})
onBeforeUnmount(() => {
  disposed = true
  clearInterval(polling)
  void discard()
  values.value = {}
})
</script>
<template>
  <div class="deployment">
    <div class="op-row wrap">
      <button
        :class="{ primary: view === 'template' }"
        :disabled="busy || view === 'review'"
        @click="view = 'template'"
      >
        {{ uiText('部署模板') }}
      </button>
      <button
        :class="{ primary: view === 'run' || (view === 'review' && !review?.rollback) }"
        :disabled="busy || !sameDraft || view === 'review' || active"
        @click="showRun"
      >
        {{ uiText('发起部署') }}
      </button>
      <button
        v-if="current"
        :class="{ primary: view === 'result' }"
        :disabled="busy || view === 'review'"
        @click="view = 'result'"
      >
        {{ uiText('部署执行结果') }}{{ active ? ' · ' + uiText('运行中') : '' }}
      </button>
      <button
        :class="{ primary: view === 'history' || recovering }"
        :disabled="busy || view === 'review'"
        @click="view = 'history'"
      >
        {{ uiText('部署历史') }}
      </button>
      <span class="grow"></span>
      <small v-if="recovering && recoveryTemplate">
        {{ recoveryTemplate.name }} · R{{ recoveryTemplate.rev }}
      </small>
      <small v-else-if="saved">{{ saved.name }} · R{{ saved.rev }}</small>
    </div>
    <p v-if="error" role="alert">{{ uiText(error) }}</p>
    <p v-if="status" role="status">{{ uiText(status) }}</p>
    <template v-if="view === 'template'">
      <div class="op-row wrap">
        <select
          v-model="chosenId"
          :aria-label="uiText('已保存部署模板')"
          :disabled="busy"
          @change="loadHead"
        >
          <option value="">{{ uiText('新建部署模板') }}</option>
          <option v-for="item in templates" :key="item.id" :value="item.id">
            {{ item.name }} · R{{ item.rev }}
          </option>
        </select>
        <select
          v-if="chosenId"
          v-model.number="chosenRev"
          :aria-label="uiText('部署模板版本')"
          :disabled="busy"
          @change="revisionChanged"
        >
          <option v-for="v in versions" :key="v.rev" :value="v.rev">
            R{{ v.rev }} · {{ new Date(v.createdAt).toLocaleString() }}
          </option>
        </select>
        <button :disabled="busy" @click="newTemplate">{{ uiText('新建部署模板') }}</button>
        <button v-if="saved && saved.rev === latest" :disabled="busy" @click="archive">
          {{ uiText('归档部署模板') }}
        </button>
      </div>
      <DeployTemplateForm
        v-model="draft"
        :items="items"
        :choices="choices"
        :busy="busy"
        @reload="refresh"
        @choice="choice"
        @connect="emit('close')"
      />
      <div class="op-actions">
        <button v-if="saved" :disabled="busy" @click="save(true)">
          {{ uiText('另存部署模板') }}
        </button>
        <button
          class="primary"
          :disabled="
            busy ||
            !draft.name.trim() ||
            !draft.members.length ||
            !draft.directory ||
            (!!chosenId && draft.rev !== latest)
          "
          @click="save()"
        >
          {{ uiText('保存部署模板版本') }}
        </button>
        <button :disabled="busy || !sameDraft || active" @click="showRun">
          {{ uiText('使用此版本发起部署') }}
        </button>
      </div>
    </template>
    <template v-else-if="view === 'run' && saved">
      <section class="deploy-section">
        <h3>{{ uiText('部署版本与发布文件') }}</h3>
        <label class="field">
          {{ uiText('发布版本标识') }}
          <input
            v-model.trim="release"
            maxlength="80"
            :placeholder="uiText('例如 2026.12.1')"
            :disabled="busy"
          />
        </label>
        <div v-if="saved.artifactName" class="op-row wrap">
          <label class="field grow">
            {{ uiText('本地发布文件路径') }}
            <input v-model="artifactPath" :disabled="busy" />
          </label>
          <button :disabled="busy" @click="file">{{ uiText('选择发布文件') }}</button>
        </div>
        <small>
          {{ saved.directory }}{{ saved.artifactName ? ' / ' + saved.artifactName : '' }}
        </small>
        <label>
          <input v-model="keepOutput" type="checkbox" :disabled="busy" />
          {{ uiText('保存部署步骤脱敏输出') }}
        </label>
      </section>
      <section class="deploy-section">
        <h3>{{ uiText('本次部署目标') }} · {{ bindings.length }} / {{ runIds.length }}</h3>
        <div class="op-row wrap">
          <button :disabled="busy" @click="runIds = [...saved!.members]">
            {{ uiText('选择全部目标') }}
          </button>
          <button :disabled="busy" @click="runIds = []">{{ uiText('清空') }}</button>
          <button v-if="bindings.length !== runIds.length" :disabled="busy" @click="connectMissing">
            {{ uiText('连接离线部署目标') }}
          </button>
        </div>
        <div class="deploy-target-list">
          <label v-for="profile in memberProfiles" :key="profile.id">
            <input type="checkbox" v-model="runIds" :value="profile.id" :disabled="busy" />
            <span class="grow">{{ profile.name }} · {{ profile.host }}:{{ profile.port }}</span>
            <small>
              {{
                eligibleConnections(profile, sessions.tabs).length
                  ? uiText('已连接')
                  : uiText('待连接')
              }}
            </small>
          </label>
        </div>
      </section>
      <DeployParameters v-model="values" :parameters="saved.parameters" :busy="busy" />
      <div class="op-actions">
        <button class="primary" :disabled="busy || !canPreview" @click="prepare">
          {{ uiText('预览自动化部署') }}
        </button>
      </div>
    </template>
    <template v-else-if="view === 'rollback' && rollbackSource && recoveryTemplate">
      <section class="deploy-section">
        <h3>
          {{ uiText('回滚范围') }} · {{ rollbackSource.header.release }} · R{{
            recoveryTemplate.rev
          }}
        </h3>
        <small>
          {{
            uiText(
              '请选择要恢复的历史部署目标。预览会读取远端当前文件和备份，验证通过后仍需人工确认。',
            )
          }}
        </small>
        <div class="op-row wrap">
          <button
            :disabled="busy"
            @click="
              runIds = candidates
                .filter((row) => memberProfiles.some((p) => p.id === row.target.profileId))
                .map((row) => row.target.profileId)
            "
          >
            {{ uiText('选择可回滚目标') }}
          </button>
          <button :disabled="busy" @click="runIds = []">{{ uiText('清空') }}</button>
          <button v-if="bindings.length !== runIds.length" :disabled="busy" @click="connectMissing">
            {{ uiText('连接离线部署目标') }}
          </button>
          <small>{{ bindings.length }} / {{ runIds.length }} {{ uiText('已连接') }}</small>
        </div>
        <div class="deploy-target-list">
          <label v-for="row in candidates" :key="row.target.profileId">
            <input
              type="checkbox"
              :aria-label="uiText('回滚目标') + ' ' + row.target.name"
              v-model="runIds"
              :value="row.target.profileId"
              :disabled="busy || !memberProfiles.some((p) => p.id === row.target.profileId)"
            />
            <span class="grow">
              {{ row.target.name }} · {{ row.target.endpoint }}
              <br />
              <small>{{ row.paths.destination || row.paths.directory }}</small>
            </span>
            <small>
              {{ uiText(phases[row.phase]) }} · {{ rollbackConnection(row.target.profileId) }}
            </small>
          </label>
        </div>
        <label v-if="hasUnknown">
          <input type="checkbox" v-model="checkedUnknown" :disabled="busy" />
          {{ uiText('已核对所选目标的未知远端状态') }}
        </label>
        <label>
          <input v-model="keepOutput" type="checkbox" :disabled="busy" />
          {{ uiText('保存部署步骤脱敏输出') }}
        </label>
      </section>
      <DeployParameters
        v-if="recoveryTemplate.rollback.script.trim()"
        v-model="values"
        :parameters="recoveryTemplate.parameters"
        :busy="busy"
      />
      <div class="op-actions">
        <button :disabled="busy" @click="view = 'history'">{{ uiText('返回历史') }}</button>
        <button class="primary" :disabled="busy || !canRollback" @click="prepareRollback">
          {{ uiText('预览回滚') }}
        </button>
      </div>
    </template>
    <template v-else-if="view === 'review' && review && reviewTemplate">
      <section class="deploy-section">
        <h3>
          {{ uiText(review.rollback ? '回滚执行预览' : '部署执行预览') }} · {{ review.release }} ·
          R{{ review.template.rev }}
        </h3>
        <p>
          {{
            uiText(
              review.rollback
                ? '确认恢复或移除的文件、已核验的备份及配置的回滚脚本。'
                : '确认以下认证目标、路径、发布文件及完整工作流。',
            )
          }}
        </p>
        <div v-if="review.artifact && !review.rollback">
          <b>{{ review.artifact.name }}</b>
          · {{ review.artifact.bytes }} B
          <br />
          <code class="break-all">SHA-256 {{ review.artifact.sha256 }}</code>
        </div>
        <div class="deploy-steps">
          <div v-for="(stage, i) in review.stages" :key="i">
            <b>{{ i + 1 }}. {{ uiText(stageTitle(stage, reviewTemplate)) }}</b>
            <small v-if="stage.timeoutSeconds">{{ stage.timeoutSeconds }} s</small>
            <small v-if="stageDetail(stage, reviewTemplate)">
              {{ stageDetail(stage, reviewTemplate) }}
            </small>
          </div>
        </div>
      </section>
      <section class="deploy-section">
        <h3>{{ uiText('已核验部署目标') }} · {{ review.targets.length }}</h3>
        <details
          v-for="row in review.targets"
          :key="row.target.profileId"
          :open="review.rollback ? true : undefined"
        >
          <summary>
            {{ row.target.name }} · {{ row.target.endpoint }} · {{ uiText(row.target.environment) }}
          </summary>
          <p>
            {{ uiText('主机指纹') }}
            <code>{{ row.target.fingerprint }}</code>
          </p>
          <p v-if="row.target.proxy">{{ uiText('代理') }} · {{ row.target.proxy }}</p>
          <p v-for="(hop, index) in row.target.hops ?? []" :key="index">
            {{ uiText('跳板机') }} {{ index + 1 }} ·
            <span v-if="hop.proxy">{{ hop.proxy }} →</span>
            {{ hop.endpoint }} · {{ hop.fingerprint }}
          </p>
          <p v-if="row.target.jump && !row.target.hops?.length">
            {{ row.target.jump }} · {{ row.target.jumpFingerprint }}
          </p>
          <p>{{ uiText('部署路径') }} {{ row.paths.destination || row.paths.directory }}</p>
          <p v-if="row.paths.upload">{{ uiText('远端暂存文件路径') }} {{ row.paths.upload }}</p>
          <p v-if="row.paths.backup">{{ uiText('远端备份') }} {{ row.paths.backup }}</p>
          <div v-if="row.recovery" class="deploy-proofs">
            <b>{{ uiText(recoveryLabels[row.recovery.action]) }}</b>
            <div v-if="row.recovery.current">
              {{ uiText('回滚前文件') }} · {{ row.recovery.current.bytes }} B
              <code>SHA-256 {{ row.recovery.current.sha256 }}</code>
            </div>
            <div v-if="row.recovery.backup">
              {{ uiText('已核验备份 SHA-256') }}
              <code>{{ row.recovery.backup.sha256 }}</code>
            </div>
            <div v-if="row.recovery.action === 'restore' && row.recovery.original">
              {{ uiText('目标恢复版本 SHA-256') }}
              <code>{{ row.recovery.original.sha256 }}</code>
            </div>
            <small v-if="row.recovery.unknownChecked">{{ uiText('已确认核对未知状态') }}</small>
          </div>
          <pre v-for="script in row.scripts" :key="script.index" class="deploy-script"
            >{{ uiText(script.name === 'rollbackScript' ? '执行回滚脚本' : script.name) }}{{ '\n'
            }}{{ script.body }}</pre>
        </details>
      </section>
      <div class="op-actions">
        <button :disabled="busy" @click="discard">{{ uiText('返回修改') }}</button>
        <button class="primary" :disabled="busy" @click="start">
          {{ uiText(review.rollback ? '确认并开始回滚预检' : '确认并开始部署预检') }}
        </button>
      </div>
    </template>
    <DeploymentResults
      v-else-if="view === 'result' && current"
      :snapshot="current"
      :live="true"
      :busy="busy"
      @control="control"
    />
    <DeployHistory
      v-else-if="view === 'history'"
      :allow-rollback="!active"
      @rollback="showRollback"
    />
  </div>
</template>
<style>
.deployment {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.deployment .deploy-section {
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--sub);
  padding: 12px;
  display: grid;
  gap: 9px;
  min-width: 0;
}
.deployment details.deploy-section:not([open]) > *:not(summary) {
  display: none;
}
.deployment .deploy-section h3 {
  margin: 0;
}
.deployment .deploy-section label.field {
  display: grid;
  gap: 4px;
  margin: 0;
}
.deployment .wrap {
  flex-wrap: wrap;
}
.deployment .deploy-target-list {
  max-height: 220px;
  overflow: auto;
}
.deployment .deploy-target-list label {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 7px;
  border-bottom: 1px solid var(--line);
}
.deployment .deploy-steps {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.deployment .deploy-steps div {
  display: flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--line);
  padding: 6px 8px;
  border-radius: 6px;
}
.deployment .deploy-script {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 240px;
  overflow: auto;
}
.deployment .grow {
  min-width: 0;
}
.deployment .deploy-section > details {
  border-bottom: 1px solid var(--line);
  padding: 6px 0;
}
.deployment .deploy-section > details > summary {
  cursor: pointer;
}
</style>
