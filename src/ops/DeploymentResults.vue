<script setup lang="ts">
import { computed, ref } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import { uiText } from '../i18n'
import { phases } from './batchModel'
import {
  recoveryLabels,
  resultReason,
  stageDetail,
  stageTitle,
  type Proof,
  type Snapshot,
} from './deployModel'
const props = defineProps<{ snapshot: Snapshot; live?: boolean; busy?: boolean }>()
const emit = defineEmits<{ control: [action: string, gate?: string] }>()
const indexNotice = ref('')
async function index(profileId: string, name: string, text: string) {
  try {
    await invoke('log_import_text', { id: null, profileId, name: '部署任务 · ' + name, text })
    indexNotice.value = '已保存到实时日志中心'
  } catch {
    indexNotice.value = '日志中心操作失败，请重试'
  }
}
const header = computed(() => props.snapshot.header)
const active = computed(() => props.live && !header.value.endedAt)
const gateTargets = computed(() =>
  props.snapshot.rows.filter((r) => header.value.gate?.targets.includes(r.target.profileId)),
)
const date = (at: number) => new Date(at).toLocaleString()
function proofText(proof: Proof) {
  return `${proof.bytes} B · ${proof.mode.toString(8).padStart(3, '0')} · ${proof.uid ?? '—'}:${proof.gid ?? '—'}`
}
</script>
<template>
  <section class="deploy-section deploy-results" :aria-label="uiText('部署执行结果')">
    <div class="op-row wrap">
      <h3 class="grow">
        <span v-if="header.parent">{{ uiText('回滚记录') }} ·</span>
        {{ header.template.name }} · {{ header.release }} · R{{ header.template.rev }}
      </h3>
      <small>{{ date(header.startedAt) }}</small>
    </div>
    <div class="op-row wrap">
      <b>{{ uiText('发布批次') }} {{ header.wave }} / {{ header.totalWaves }}</b>
      <span>{{ uiText('目标') }} {{ header.targetCount }}</span>
      <span v-if="header.endedAt" class="grow">
        {{ uiText('已结束') }} · {{ date(header.endedAt) }}
      </span>
      <span v-else class="grow">{{ uiText(header.paused ? '已暂停' : '正在执行') }}</span>
      <template v-if="active">
        <button
          v-if="!header.stopReason"
          :disabled="busy"
          @click="emit('control', header.paused ? 'resume' : 'pause')"
        >
          {{ uiText(header.paused ? '继续派发' : '暂停派发') }}
        </button>
        <button
          v-if="!header.stopReason"
          :disabled="busy"
          @click="emit('control', 'cancelPending')"
        >
          {{ uiText('停止后续步骤') }}
        </button>
        <button :disabled="busy" class="danger" @click="emit('control', 'cancelAll')">
          {{ uiText('取消执行中的步骤') }}
        </button>
      </template>
    </div>
    <p v-if="indexNotice" role="status">{{ uiText(indexNotice) }}</p>
    <div class="deploy-counts">
      <div v-for="(count, kind) in header.counts" :key="kind">
        <small>{{ uiText(kind === 'incomplete' ? '未完成' : phases[kind]) }}</small>
        <b :class="'deploy-' + kind">{{ count }}</b>
      </div>
    </div>
    <p v-if="header.stopReason" role="status">{{ uiText(resultReason(header.stopReason)) }}</p>
    <p v-if="header.counts.unknown" role="alert">
      {{ uiText('有服务器的远端状态未知，请核对实际文件、备份与命令执行情况后再执行后续操作。') }}
    </p>
    <section v-if="active && header.gate" class="deploy-gate">
      <strong>
        {{ uiText('等待人工确认') }} ·
        {{ uiText(stageTitle(header.stages[header.gate.stage], header.template)) }}
      </strong>
      <span>{{ uiText('本批实际目标') }} · {{ gateTargets.length }}</span>
      <ul>
        <li v-for="row in gateTargets" :key="row.target.profileId">
          {{ row.target.name }} · {{ row.target.endpoint }} · {{ uiText(row.target.environment) }} ·
          {{ row.paths.destination || row.paths.directory }}
        </li>
      </ul>
      <div class="op-actions">
        <button
          class="primary"
          :disabled="busy || header.paused"
          @click="emit('control', 'approve', header.gate!.id)"
        >
          {{ uiText(header.parent ? '确认继续本批回滚' : '确认继续本批部署') }}
        </button>
      </div>
    </section>
    <details v-for="row in snapshot.rows" :key="row.target.profileId" class="deploy-target-result">
      <summary>
        <span :class="'deploy-' + row.phase">{{ uiText(phases[row.phase]) }}</span>
        <b>{{ row.target.name }}</b>
        · {{ row.target.endpoint }}
        <small>
          {{ uiText('批次') }} {{ row.wave }} ·
          {{ row.steps.filter((s) => s.phase === 'succeeded').length }} / {{ row.steps.length }}
        </small>
      </summary>
      <div class="deploy-proofs">
        <b v-if="row.recovery">{{ uiText(recoveryLabels[row.recovery.action]) }}</b>
        <div>
          {{ uiText('部署路径') }}
          <code>{{ row.paths.destination || row.paths.directory }}</code>
        </div>
        <div v-if="row.paths.upload">
          {{ uiText('远端暂存文件路径') }}
          <code>{{ row.paths.upload }}</code>
        </div>
        <div v-if="row.facts.freeBytes !== null">
          {{ uiText('磁盘可用 / 需要') }} · {{ row.facts.freeBytes }} /
          {{ row.facts.requiredBytes }} B
        </div>
        <div v-if="row.facts.original">
          {{ uiText(header.parent ? '回滚前文件' : '原文件') }} ·
          {{ proofText(row.facts.original) }}
          <code>{{ row.facts.original.sha256 }}</code>
        </div>
        <div v-if="row.facts.backup">
          {{ uiText('远端备份') }}
          <code>{{ row.paths.backup }}</code>
          <code>{{ row.facts.backup.sha256 }}</code>
        </div>
        <div v-if="row.facts.published">
          {{ uiText(header.parent ? '回滚后文件' : '已发布文件') }} ·
          {{ proofText(row.facts.published) }}
          <code>{{ row.facts.published.sha256 }}</code>
        </div>
        <div v-if="row.facts.removed">{{ uiText('已核验新增文件移除') }}</div>
      </div>
      <div v-for="(step, i) in row.steps" :key="i" class="deploy-step-result">
        <div class="op-row wrap">
          <b class="grow">
            {{ i + 1 }}. {{ uiText(stageTitle(header.stages[i], header.template)) }}
          </b>
          <small :class="'deploy-' + step.phase">{{ uiText(phases[step.phase]) }}</small>
          <small v-if="step.attempts > 1">{{ uiText('尝试次数') }} {{ step.attempts }}</small>
          <small v-if="step.startedAt && step.finishedAt">
            {{ ((step.finishedAt - step.startedAt) / 1000).toFixed(1) }} s
          </small>
          <small v-if="step.exitCode !== null">{{ uiText('退出码') }} {{ step.exitCode }}</small>
          <button
            v-if="step.output?.stdout || step.output?.stderr"
            @click="
              index(
                row.target.profileId,
                row.target.name,
                [step.output.stdout, step.output.stderr].filter(Boolean).join('\n'),
              )
            "
          >
            {{ uiText('索引到日志中心') }}
          </button>
        </div>
        <small v-if="step.reason">{{ uiText(resultReason(step.reason)) }}</small>
        <small v-if="stageDetail(header.stages[i], header.template)">
          {{ stageDetail(header.stages[i], header.template) }}
        </small>
        <code v-if="step.detail">{{ uiText(resultReason(step.detail)) }}</code>
        <pre v-if="step.output?.stdout || step.output?.stderr" class="deploy-script">{{
          [step.output.stdout, step.output.stderr].filter(Boolean).join('\n')
        }}</pre>
        <small v-if="step.truncated">{{ uiText('步骤输出已截断') }}</small>
      </div>
    </details>
  </section>
</template>
<style>
.deployment .deploy-counts {
  display: grid;
  gap: 6px;
  grid-template-columns: repeat(5, minmax(0, 1fr));
}
.deployment .deploy-counts > div {
  display: grid;
  gap: 4px;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 8px;
}
.deployment .deploy-counts > div b {
  font-size: 18px;
}
.deployment .deploy-gate {
  border: 1px solid var(--accent);
  border-radius: 8px;
  padding: 10px;
  display: grid;
  gap: 7px;
}
.deployment .deploy-gate ul {
  max-height: 155px;
  overflow: auto;
  margin: 0;
  padding-left: 20px;
}
.deployment .deploy-target-result > summary small {
  float: right;
}
.deployment .deploy-step-result {
  display: grid;
  gap: 4px;
  padding: 7px;
  border-top: 1px solid var(--line);
}
.deployment .deploy-proofs {
  display: grid;
  gap: 5px;
  margin: 8px 0;
}
.deployment .deploy-proofs code,
.deployment .deploy-step-result code {
  display: block;
  overflow-wrap: anywhere;
}
.deployment .deploy-succeeded {
  color: var(--accent);
}
.deployment .deploy-failed,
.deployment .deploy-unknown {
  color: var(--danger, #ff9c99);
}
</style>
