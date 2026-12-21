import { reactive, ref } from 'vue'

// Keep the target selection when the user temporarily leaves to authenticate.
export const batchSelection = {
  selected: ref<string[]>([]),
  choices: reactive<Record<string, string>>({}),
}
