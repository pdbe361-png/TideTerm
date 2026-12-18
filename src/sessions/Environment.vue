<script setup lang="ts">
import { uiMessage } from '../i18n'
import type { Profile } from '../ipc'
defineProps<{ profile: Profile }>()
</script>
<template>
  <span v-if="profile.meta?.env" class="env-tag" :data-env="profile.meta.env">
    {{ uiMessage(profile.meta.env) }}
  </span>
</template>
<style>
.env-tag {
  display: inline-flex;
  align-items: center;
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 16px;
  font-weight: 600;
  letter-spacing: 0.03em;
  color: light-dark(#225b83, #90c7ff);
  background: light-dark(#dce7f1, #193656);
}
.env-tag[data-env='生产'] {
  color: light-dark(#a9323c, #ffad9e);
  background: light-dark(#fbe8e9, #51282c);
}
.env-tag[data-env='测试'] {
  color: light-dark(#835915, #f7cf86);
  background: light-dark(#fbefd9, #45351f);
}
</style>
