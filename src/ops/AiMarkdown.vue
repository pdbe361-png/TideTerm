<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { uiText } from '../i18n'
import { renderAiMarkdown } from './aiMarkdown'

const props = defineProps<{ text: string; allowFill: boolean }>()
const emit = defineEmits<{ copy: [text: string]; fill: [command: string]; ready: [] }>()
const root = ref<HTMLElement>()
const reply = computed(() =>
  renderAiMarkdown(props.text, {
    copyCode: uiText('复制代码'),
    copyCommand: uiText('复制命令'),
    fill: uiText('填入命令栏'),
    code: uiText('代码'),
    image: uiText('图片'),
  }),
)
function updateFillButtons() {
  root.value
    ?.querySelectorAll<HTMLButtonElement>('button[data-ai-action="fill"]')
    .forEach((button) => {
      button.disabled = !props.allowFill
    })
}
function action(event: MouseEvent) {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-ai-action]')
  if (!button || !root.value?.contains(button) || button.disabled) return
  const block = reply.value.blocks[Number(button.dataset.aiBlock)]
  if (!block) return
  if (button.dataset.aiAction === 'copy') emit('copy', block.command || block.text)
  else if (button.dataset.aiAction === 'fill' && props.allowFill && block.command)
    emit('fill', block.command)
}
watch([() => reply.value.html, () => props.allowFill], updateFillButtons, { flush: 'post' })
onMounted(() => {
  updateFillButtons()
  emit('ready')
})
</script>
<template>
  <div ref="root" class="ai-markdown" v-html="reply.html" @click="action"></div>
</template>
<style scoped>
.ai-markdown {
  min-width: 0;
  line-height: 1.65;
  font-size: 13px;
  overflow-wrap: anywhere;
  user-select: text;
}
.ai-markdown :deep(p) {
  margin: 6px 0;
  color: inherit;
}
.ai-markdown :deep(h1),
.ai-markdown :deep(h2),
.ai-markdown :deep(h3),
.ai-markdown :deep(h4),
.ai-markdown :deep(h5),
.ai-markdown :deep(h6) {
  margin: 12px 0 5px;
  font-weight: 650;
  line-height: 1.4;
}
.ai-markdown :deep(h1) {
  font-size: 19px;
}
.ai-markdown :deep(h2) {
  font-size: 17px;
}
.ai-markdown :deep(h3) {
  font-size: 15px;
}
.ai-markdown :deep(ul),
.ai-markdown :deep(ol) {
  padding-left: 20px;
  margin: 6px 0;
}
.ai-markdown :deep(ul) {
  list-style: disc;
}
.ai-markdown :deep(ol) {
  list-style: decimal;
}
.ai-markdown :deep(blockquote) {
  border-left: 3px solid var(--mint);
  margin: 8px 0;
  padding: 3px 10px;
  color: var(--soft);
}
.ai-markdown :deep(code) {
  font-family: Consolas, 'Cascadia Mono', monospace;
  font-size: 12px;
}
.ai-markdown :deep(:not(pre) > code) {
  padding: 2px 4px;
  background: var(--sub);
  border-radius: 3px;
}
.ai-markdown :deep(.ai-code-block) {
  margin: 10px 0;
  border: 1px solid var(--line);
  border-radius: 7px;
  overflow: hidden;
  background: light-dark(#fff, #0b111a);
}
.ai-markdown :deep(figcaption) {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
  padding: 5px 7px;
  background: var(--sub);
  border-bottom: 1px solid var(--line);
}
.ai-markdown :deep(figcaption span) {
  flex: 1;
  min-width: 35px;
  color: var(--soft);
  font-size: 11px;
}
.ai-markdown :deep(figcaption button) {
  padding: 4px 6px;
  font-size: 11px;
  min-height: 24px;
}
.ai-markdown :deep(.ai-code-content) {
  padding: 8px;
  margin: 0;
  max-height: 350px;
  min-height: 0;
  border: 0;
  border-radius: 0;
  white-space: pre;
  overflow: auto;
  overflow-wrap: normal;
  background: light-dark(#fff, #0b111a);
}
.ai-markdown :deep(table) {
  display: block;
  max-width: 100%;
  overflow: auto;
  border-collapse: collapse;
  margin: 8px 0;
}
.ai-markdown :deep(th),
.ai-markdown :deep(td) {
  border: 1px solid var(--line);
  padding: 5px 8px;
  vertical-align: top;
}
.ai-markdown :deep(th) {
  background: var(--sub);
  font-weight: 600;
}
.ai-markdown :deep(.ai-md-link) {
  color: light-dark(#1555a3, #84baff);
  text-decoration: underline;
}
.ai-markdown :deep(.ai-md-image) {
  color: var(--soft);
  font-style: italic;
}
.ai-markdown :deep(.hljs-keyword),
.ai-markdown :deep(.hljs-selector-tag),
.ai-markdown :deep(.hljs-literal) {
  color: light-dark(#843ab1, #c7a6fe);
}
.ai-markdown :deep(.hljs-string),
.ai-markdown :deep(.hljs-regexp) {
  color: light-dark(#16734b, #a9dc9d);
}
.ai-markdown :deep(.hljs-number),
.ai-markdown :deep(.hljs-symbol) {
  color: light-dark(#98410d, #eaae87);
}
.ai-markdown :deep(.hljs-variable),
.ai-markdown :deep(.hljs-attr),
.ai-markdown :deep(.hljs-built_in),
.ai-markdown :deep(.hljs-title) {
  color: light-dark(#185c9b, #8ac2fc);
}
.ai-markdown :deep(.hljs-comment),
.ai-markdown :deep(.hljs-quote) {
  color: light-dark(#687b89, #8899ad);
  font-style: italic;
}
</style>
