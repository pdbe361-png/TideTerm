<script setup lang="ts">
import { uiText } from '../i18n'
import { Folder, FolderOpen, ChevronRight, ChevronDown } from 'lucide-vue-next'
import type { Branch } from './catalog'
import type { Profile } from '../ipc'
const props = defineProps<{ node: Branch; collapsed: readonly string[]; forceOpen: boolean }>()
const emit = defineEmits<{ toggle: [path: string, closed: boolean] }>()
defineSlots<{ default: (props: { p: Profile }) => unknown }>()
function toggle() {
  if (!props.forceOpen) emit('toggle', props.node.path, !props.collapsed.includes(props.node.path))
}
</script>
<template>
  <details :open="forceOpen || !collapsed.includes(node.path)" :data-group="node.path">
    <summary :title="node.path || uiText('未分组')" @click.prevent="toggle">
      <component
        :is="forceOpen || !collapsed.includes(node.path) ? ChevronDown : ChevronRight"
        :size="12"
        class="folder-chevron"
      />
      <component
        :is="forceOpen || !collapsed.includes(node.path) ? FolderOpen : Folder"
        :size="14"
      />
      <span class="truncate">{{ node.path ? node.label : uiText('未分组') }}</span>
      <small>{{ node.count }}</small>
    </summary>
    <GroupBranch
      v-for="child in node.children"
      :key="child.path"
      :node="child"
      :collapsed="collapsed"
      :force-open="forceOpen"
      @toggle="(path, closed) => emit('toggle', path, closed)"
      v-slot="{ p }"
    >
      <slot :p="p" />
    </GroupBranch>
    <template v-for="p in node.items" :key="p.id"><slot :p="p" /></template>
  </details>
</template>
<style scoped>
details details {
  margin-left: 9px;
  padding-left: 4px;
  border-left: 1px solid light-dark(#c7d4e1, #283646);
}
summary:hover {
  background: var(--highlight);
  border-radius: 5px;
}
.folder-chevron {
  color: var(--soft);
}
</style>
