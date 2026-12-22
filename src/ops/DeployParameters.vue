<script setup lang="ts">
import { uiText } from '../i18n'
import type { Parameter } from './batchModel'
defineProps<{ parameters: Parameter[]; busy: boolean }>()
const values = defineModel<Record<string, string>>({ required: true })
</script>
<template>
  <section v-if="parameters.length" class="deploy-section">
    <h3>{{ uiText('本次部署参数') }}</h3>
    <label v-for="parameter in parameters" :key="parameter.name" class="field">
      {{ parameter.label }} ({{ parameter.name }})
      <select
        v-if="parameter.kind === 'choice' || parameter.kind === 'boolean'"
        :value="values[parameter.name] ?? parameter.default"
        :disabled="busy"
        @change="values[parameter.name] = ($event.target as HTMLSelectElement).value"
      >
        <option value="">—</option>
        <option
          v-for="v in parameter.kind === 'boolean' ? ['true', 'false'] : parameter.choices"
          :key="v"
          :value="v"
        >
          {{ v }}
        </option>
      </select>
      <input
        v-else
        :type="parameter.kind === 'secret' ? 'password' : 'text'"
        :value="values[parameter.name] ?? parameter.default"
        maxlength="2048"
        :disabled="busy"
        @input="values[parameter.name] = ($event.target as HTMLInputElement).value"
      />
    </label>
  </section>
</template>
