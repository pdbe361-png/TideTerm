<script setup lang="ts">
import { ref } from 'vue'
import { uiText } from '../i18n'
import LegacyBackup from './LegacyBackup.vue'
import Migration from './Migration.vue'
const emit = defineEmits<{ lock: [busy: boolean] }>()
const migration = ref(false),
  busy = ref(false)
function locked(value: boolean) {
  busy.value = value
  emit('lock', value)
}
</script>
<template>
  <div class="op-row">
    <button :class="{ on: !migration }" :disabled="busy" @click="migration = false">
      {{ uiText('配置备份与恢复') }}
    </button>
    <button :class="{ on: migration }" :disabled="busy" @click="migration = true">
      {{ uiText('跨设备配置与凭据迁移') }}
    </button>
  </div>
  <Migration v-if="migration" @lock="locked" />
  <LegacyBackup v-else @lock="locked" />
</template>
