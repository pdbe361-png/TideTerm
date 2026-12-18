<script setup lang="ts">
import type { Profile } from '../ipc'
defineProps<{ profile: Profile }>()
</script>
<template>
  <span v-if="profile.meta?.env" class="env-tag" :data-env="profile.meta.env">
    {{ profile.meta.env }}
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
  color: light-dark(#90c7ff, #225b83);
  background: light-dark(#193656, #dce7f1);
}
.env-tag[data-env='生产'] {
  color: light-dark(#ffad9e, #a9323c);
  background: light-dark(#51282c, #fbe8e9);
}
.env-tag[data-env='测试'] {
  color: light-dark(#f7cf86, #835915);
  background: light-dark(#45351f, #fbefd9);
}
</style>
