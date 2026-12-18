<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { ref, watch, inject } from 'vue'
import { Sparkles } from 'lucide-vue-next'
import { useSessions } from '../sessions/store'
import { captureKey } from './analysis'
import { diagnose, type Finding } from './diagnose'
const read = inject(captureKey)!,
  s = useSessions()
const enabled = ref(false),
  text = ref(''),
  findings = ref<Finding[]>(),
  notice = ref('')
function clear() {
  text.value = ''
  findings.value = undefined
  notice.value = ''
}
function selection() {
  clear()
  const sample = read()
  if (sample?.scope !== '终端选区') {
    notice.value = '请先在当前终端选中文字，或手动输入错误信息。'
    return
  }
  text.value = sample.lines.join('\n').slice(0, 16384)
}
watch(enabled, clear)
watch(text, () => (findings.value = undefined))
watch(
  () => s.active?.connectionId,
  () => {
    enabled.value = false
    clear()
  },
)
</script>
<template>
  <div class="op-row">
    <span class="counter">{{ uiText('本机离线') }}</span>
    <p class="grow">{{ uiText('根据中英文故障样本推荐排查方向') }}</p>
    <label class="check">
      <input type="checkbox" v-model="enabled" />
      {{ uiText('仅本次启用') }}
    </label>
  </div>
  <template v-if="!enabled">
    <div class="empty-ops">
      <Sparkles :size="28" />
      <b>{{ uiText('本地故障分类') }}</b>
      <p>{{ uiText('使用 TF-IDF 和最近邻分类，覆盖 7 类常见报错。无需 API 密钥。') }}</p>
      <p>{{ uiText('仅分析你指定的文字。不会连接云端、执行命令或保存内容。') }}</p>
    </div>
  </template>
  <template v-else>
    <textarea
      v-model="text"
      :aria-label="uiText('错误信息')"
      rows="5"
      spellcheck="false"
      maxlength="16384"
      :placeholder="uiText('输入待分析的错误信息，请先去除密码、私钥和令牌')"
    ></textarea>
    <div class="op-row">
      <button class="ghost" @click="selection">{{ uiText('读取终端选区') }}</button>
      <button @click="clear">{{ uiText('清空') }}</button>
      <small class="grow">{{ uiText('共 16,384 字符，前 200 行，每行取前 2,048 字符') }}</small>
      <button class="primary" :disabled="!text.trim()" @click="findings = diagnose(text)">
        {{ uiText('本地分析') }}
      </button>
    </div>
    <p v-if="notice && !text">{{ uiMessage(notice) }}</p>
    <template v-if="findings">
      <p v-if="!findings.length" role="status">
        {{ uiText('没有足够相似的样本，无法判断。可以补充原始报错行。') }}
      </p>
      <template v-else>
        <p>{{ uiText('以下为相似样本，分值表示文本相似度。请结合实际环境核实原因。') }}</p>
        <div class="op-list">
          <div class="op-item" v-for="f in findings" :key="f.title">
            <div class="grow">
              <b>{{ uiMessage(f.title) }}</b>
              <p>{{ uiMessage(f.advice) }}</p>
              <small>
                {{ uiText('第') }} {{ f.line }} {{ uiText('行 · 参考样本') }}
                {{ uiMessage(f.example) }}
              </small>
            </div>
            <span class="counter">{{ Math.round(f.score * 100) }}%</span>
          </div>
        </div>
      </template>
    </template>
  </template>
</template>
