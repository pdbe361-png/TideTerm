<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { ref, computed, defineAsyncComponent, onMounted } from 'vue'
import {
  X,
  Activity,
  FolderKanban,
  PanelsTopLeft,
  ListChecks,
  FileCode2,
  Container,
  Boxes,
  ChartColumn,
  PanelsLeftBottom,
  Archive,
  Puzzle,
  Sparkles,
  ShieldCheck,
  LockKeyhole,
  Settings2,
} from 'lucide-vue-next'
import Batch from './Batch.vue'
import BatchOperations from './BatchOperations.vue'
import Multiplexer from './Multiplexer.vue'
import Scripts from './Scripts.vue'
import Docker from './Docker.vue'
import Services from './Services.vue'
import Logs from './Logs.vue'
import Layouts from './Layouts.vue'
import Backup from './Backup.vue'
import Plugins from './Plugins.vue'
import Assistant from './Assistant.vue'
import Projects from './Projects.vue'
import KnownHosts from './KnownHosts.vue'
import Audit from './Audit.vue'
import SecuritySettings from './SecuritySettings.vue'
import Configuration from './Configuration.vue'
import type { MonitorSettings } from '../monitor/model'
import type { ProfileBatchStart } from './profileBatch'
import type { MaintenanceRequest } from './versionManagement'
import { useOps, message } from './store'
import './center.css'
const Dashboard = defineAsyncComponent(() => import('../monitor/Dashboard.vue'))
const Deployment = defineAsyncComponent(() => import('./Deployment.vue'))
const pages = [
  { title: '项目管理', icon: FolderKanban, component: Projects },
  { title: '综合监控', icon: Activity, component: Dashboard },
  { title: '批量操作', icon: ListChecks, component: Batch },
  { title: '批量运维', icon: ListChecks, component: BatchOperations },
  { title: '部署脚本', icon: FileCode2, component: Scripts },
  { title: '自动化部署', icon: FileCode2, component: Deployment },
  { title: '容器管理', icon: Container, component: Docker },
  { title: '服务管理', icon: Boxes, component: Services },
  { title: '日志分析', icon: ChartColumn, component: Logs },
  { title: '终端复用', icon: PanelsTopLeft, component: Multiplexer },
  { title: '工作区', icon: PanelsLeftBottom, component: Layouts },
  { title: '配置备份', icon: Archive, component: Backup },
  { title: '主机指纹', icon: ShieldCheck, component: KnownHosts },
  { title: '操作审计', icon: ListChecks, component: Audit },
  { title: '应用锁定', icon: LockKeyhole, component: SecuritySettings },
  { title: '配置与版本', icon: Settings2, component: Configuration },
  { title: '插件管理', icon: Puzzle, component: Plugins },
  { title: 'AI 辅助', icon: Sparkles, component: Assistant },
]
const ops = useOps()
const props = defineProps<{
  batchStart?: ProfileBatchStart
  releaseVersion?: string
  monitorStart?: boolean
  assistantStart?: string
  saveMonitorSettings: (settings: MonitorSettings) => Promise<void>
}>()
const emit = defineEmits<{
  close: []
  maintenance: [plan: MaintenanceRequest]
  attach: [connection: string, command: string]
  dockAssistant: [text: string]
}>()
function attach(connection: string, command: string) {
  emit('attach', connection, command)
}
function requestMaintenance(plan: MaintenanceRequest) {
  emit('maintenance', plan)
}
const start = ref(props.batchStart)
const active = ref(
    props.assistantStart
      ? pages.findIndex((page) => page.component === Assistant)
      : props.batchStart
        ? pages.findIndex((page) => page.component === Batch)
        : props.releaseVersion
          ? pages.findIndex((page) => page.component === Configuration)
          : props.monitorStart
            ? pages.findIndex((page) => page.component === Dashboard)
            : 0,
  ),
  view = computed(() => pages[active.value]),
  err = ref(''),
  locked = ref(false)
const dialog = ref<HTMLDialogElement>()
onMounted(() => {
  dialog.value?.showModal()
  ops.refresh().catch((e) => (err.value = message(e)))
})
function close() {
  if (!locked.value) emit('close')
}
const assistantDraft = ref(props.assistantStart || '')
function analyze(text: string) {
  assistantDraft.value = text
  choose(pages.findIndex((page) => page.component === Assistant))
}
function choose(index: number) {
  if (index !== active.value) start.value = undefined
  active.value = index
}
</script>
<template>
  <dialog
    ref="dialog"
    class="ops-center veil"
    :aria-label="uiText('运维中心')"
    @cancel.prevent="close"
  >
    <div class="op-nav">
      <strong>
        <PanelsTopLeft :size="19" />
        {{ uiText('运维中心') }}
      </strong>
      <button
        v-for="(v, i) in pages"
        :key="v.title"
        :disabled="locked"
        :class="{ selected: i === active }"
        @click="choose(i)"
      >
        <component :is="v.icon" :size="16" />
        {{ uiMessage(v.title) }}
      </button>
    </div>
    <section class="op-detail">
      <header class="op-row">
        <h2 class="grow">{{ uiMessage(view.title) }}</h2>
        <button class="icon" :aria-label="uiText('关闭运维中心')" :disabled="locked" @click="close">
          <X />
        </button>
      </header>
      <div class="op-content" :key="view.title">
        <p v-if="err" role="alert">{{ uiMessage(err) }}</p>
        <component
          v-else
          :is="view.component"
          :key="view.title"
          v-bind="
            view.component === Batch
              ? { start }
              : view.component === Configuration
                ? { releaseVersion }
                : view.component === Dashboard
                  ? { saveSettings: saveMonitorSettings }
                  : view.component === Assistant
                    ? { draft: assistantDraft }
                    : {}
          "
          @close="close"
          @lock="locked = $event"
          @attach="attach"
          @dock="emit('dockAssistant', $event)"
          @analyze="analyze"
          v-on="view.component === Configuration ? { execute: requestMaintenance } : {}"
        />
      </div>
    </section>
  </dialog>
</template>
