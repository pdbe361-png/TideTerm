<script setup lang="ts">
import { computed } from 'vue'
import type { Component } from 'vue'
import {
  Folder,
  File,
  FileQuestion,
  FileCode,
  FileJson,
  FileText,
  FileImage,
  FileArchive,
  FileAudio,
  FileVideo,
  FileSpreadsheet,
  FileTerminal,
  FileLock,
  FileKey,
  FileCog,
  Database,
  FileDigit,
  Package,
  Presentation,
  ScrollText,
  CodeXml,
  Link2,
} from 'lucide-vue-next'
import type { Entry } from './browser'
import { fileKind, type FileKind } from './fileKind'

const props = defineProps<{ entry: Pick<Entry, 'name' | 'dir' | 'special' | 'symlink'> }>()
const kind = computed(() => fileKind(props.entry))
type IconDesign = { icon: Component; badge?: string; tone: string }
const designs: Record<FileKind, IconDesign> = {
  folder: { icon: Folder, tone: 'blue' },
  symlink: { icon: Link2, tone: 'cyan' },
  special: { icon: FileQuestion, tone: 'muted' },
  file: { icon: File, tone: 'muted' },
  javascript: { icon: FileCode, badge: 'JS', tone: 'gold' },
  typescript: { icon: FileCode, badge: 'TS', tone: 'blue' },
  json: { icon: FileJson, tone: 'gold' },
  markdown: { icon: FileText, badge: 'MD', tone: 'violet' },
  python: { icon: FileCode, badge: 'PY', tone: 'blue' },
  go: { icon: FileCode, badge: 'GO', tone: 'cyan' },
  rust: { icon: FileCode, badge: 'RS', tone: 'orange' },
  web: { icon: CodeXml, tone: 'orange' },
  style: { icon: FileCode, tone: 'violet' },
  vue: { icon: FileCode, tone: 'green' },
  code: { icon: FileCode, tone: 'blue' },
  config: { icon: FileCog, tone: 'cyan' },
  lock: { icon: FileLock, tone: 'teal' },
  shell: { icon: FileTerminal, tone: 'green' },
  package: { icon: Package, tone: 'orange' },
  database: { icon: Database, tone: 'violet' },
  image: { icon: FileImage, tone: 'cyan' },
  archive: { icon: FileArchive, tone: 'violet' },
  text: { icon: FileText, tone: 'muted' },
  log: { icon: ScrollText, tone: 'gold' },
  pdf: { icon: FileText, tone: 'red' },
  spreadsheet: { icon: FileSpreadsheet, tone: 'green' },
  document: { icon: FileText, tone: 'blue' },
  presentation: { icon: Presentation, tone: 'orange' },
  audio: { icon: FileAudio, tone: 'violet' },
  video: { icon: FileVideo, tone: 'red' },
  key: { icon: FileKey, tone: 'gold' },
  binary: { icon: FileDigit, tone: 'muted' },
}
const design = computed(() => designs[kind.value])
</script>

<template>
  <span class="file-kind-icon" :data-file-kind="kind" :data-tone="design.tone" aria-hidden="true">
    <span v-if="design.badge" class="kind-badge">{{ design.badge }}</span>
    <component v-else :is="design.icon" :size="kind === 'folder' ? 16 : 15" :stroke-width="1.8" />
  </span>
</template>

<style scoped>
.file-kind-icon {
  display: inline-grid;
  place-items: center;
  flex: 0 0 16px;
  width: 16px;
  height: 16px;
  color: var(--kind-color, light-dark(#59738d, #98adc4));
}
.kind-badge {
  display: grid;
  place-items: center;
  width: 15px;
  height: 13px;
  font:
    800 8.5px/1 'Segoe UI',
    sans-serif;
  letter-spacing: -0.25px;
  border-radius: 3px;
  border: 1px solid color-mix(in srgb, var(--kind-color) 65%, transparent);
  background: color-mix(in srgb, var(--kind-color) 15%, transparent);
  color: inherit;
}
[data-tone='blue'] {
  --kind-color: light-dark(#356dc6, #83b5f7);
}
[data-tone='gold'] {
  --kind-color: light-dark(#8b6209, #eac968);
}
[data-tone='violet'] {
  --kind-color: light-dark(#7448ba, #c4a1fa);
}
[data-tone='green'] {
  --kind-color: light-dark(#11744e, #6fdf9c);
}
[data-tone='cyan'] {
  --kind-color: light-dark(#08778b, #70d3e6);
}
[data-tone='teal'] {
  --kind-color: light-dark(#13766b, #70dac4);
}
[data-tone='orange'] {
  --kind-color: light-dark(#a44918, #f4a06c);
}
[data-tone='red'] {
  --kind-color: light-dark(#ad3948, #ff929e);
}
[data-tone='muted'] {
  --kind-color: light-dark(#59738d, #98adc4);
}
</style>
