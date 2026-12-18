<script setup lang="ts">
import type { Outcome } from './jobs'
defineProps<{ result?: Outcome; error: string; running: boolean }>()
defineEmits<{ cancel: [] }>()
</script>
<template>
  <div v-if="running" class="op-row">
    <p class="grow">等待远端返回。关闭通道无法保证远程进程停止。</p>
    <button class="ghost" @click="$emit('cancel')">关闭执行通道</button>
  </div>
  <p v-if="error" role="alert">{{ error }}</p>
  <template v-if="result">
    <p :role="result.status === 0 ? 'status' : 'alert'">
      {{
        result.status === 0
          ? '执行成功'
          : result.status === null
            ? '未收到退出码，请核对状态'
            : '执行失败'
      }}{{ result.status !== null ? ' · 退出码 ' + result.status : ''
      }}{{ result.truncated ? ' · 输出已截断' : '' }}
    </p>
    <pre v-if="result.stdout || result.stderr" class="job-output">{{
      [result.stdout, result.stderr].filter(Boolean).join('\n')
    }}</pre>
  </template>
</template>
