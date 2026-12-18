<script setup lang="ts">
import { uiText, uiMessage } from '../i18n'
import { ref } from 'vue'
import { environments, inherited, type Preset } from './catalog'
import { uid, useSessions } from './store'
const sessions = useSessions()
const fresh = (): Preset => ({
  id: uid(),
  name: '',
  group: '',
  user: '',
  port: 22,
  env: '',
  owner: '',
  tags: '',
})
const draft = ref(fresh()),
  confirm = ref(''),
  msg = ref('')
const emit = defineEmits<{ back: [] }>()
async function update(remove?: string) {
  try {
    await sessions.templates(remove ? undefined : draft.value, remove)
    msg.value = remove ? '已删除模板，原有会话不变' : '模板已保存，原有会话不变'
    draft.value = fresh()
    confirm.value = ''
  } catch {
    msg.value = '请检查名称、分组是否重复，以及输入长度'
  }
}
</script>
<template>
  <div class="templates">
    <div class="heading">
      <button @click="emit('back')">{{ uiText('返回会话') }}</button>
      <h3>{{ uiText('模板与分组默认值') }}</h3>
    </div>
    <p>
      {{
        uiText(
          '新建会话按最近的上级分组填入，手动修改优先。已有会话可在批量修改中预览应用环境、标签和负责人。',
        )
      }}
    </p>
    <form @submit.prevent="update()">
      <label>
        {{ uiText('模板名称') }}
        <input
          required
          maxlength="60"
          v-model.trim="draft.name"
          :placeholder="uiText('例　应用服务器')"
        />
      </label>
      <label>
        {{ uiText('默认分组路径') }}
        <input
          maxlength="160"
          v-model.trim="draft.group"
          :placeholder="uiText('留空仅作为手选模板')"
        />
      </label>
      <label>
        {{ uiText('默认用户名') }}
        <input v-model.trim="draft.user" maxlength="128" />
      </label>
      <label>
        {{ uiText('默认端口') }}
        <input v-model.number="draft.port" type="number" min="1" max="65535" required />
      </label>
      <label>
        {{ uiText('默认环境') }}
        <select v-model="draft.env">
          <option value="">{{ uiText('不指定') }}</option>
          <option v-for="e of environments" :key="e">{{ uiMessage(e) }}</option>
        </select>
      </label>
      <label>
        {{ uiText('默认标签') }}
        <input v-model.trim="draft.tags" maxlength="160" />
      </label>
      <label>
        {{ uiText('默认负责人') }}
        <input v-model.trim="draft.owner" maxlength="80" />
      </label>
      <div class="actions">
        <button class="ghost" type="button" @click="draft = fresh()">{{ uiText('重置') }}</button>
        <button class="primary">{{ uiText('保存模板') }}</button>
      </div>
    </form>
    <p role="status">{{ uiMessage(msg) }}</p>
    <div class="preset" v-for="t in sessions.presets" :key="t.id">
      <span class="grow">
        {{ t.name }} · {{ t.group || uiText('手选') }} · {{ uiMessage(t.env) || uiText('未标记') }}
        <small>
          　{{ uiText('匹配') }}
          {{
            sessions.profiles.filter((p) => inherited(sessions.presets, p.group)?.id === t.id)
              .length
          }}
          {{ uiText('条') }}
        </small>
      </span>
      <button @click="draft = { ...t }">{{ uiText('编辑模板') }}</button>
      <template v-if="confirm === t.id">
        <button @click="confirm = ''">{{ uiText('取消') }}</button>
        <button @click="update(t.id)">{{ uiText('确认删除模板') }}</button>
      </template>
      <button v-else @click="confirm = t.id">{{ uiText('删除模板') }}</button>
    </div>
  </div>
</template>
<style scoped>
.templates {
  padding: 14px 20px;
  overflow: auto;
  flex: 1;
}
.heading,
.preset {
  display: flex;
  align-items: center;
  gap: 15px;
}
.preset {
  border-top: 1px solid var(--line);
  padding: 13px 4px;
}
button:not(.primary) {
  color: var(--mint);
}
form {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 13px 20px;
}
label {
  display: grid;
  gap: 5px;
}
p {
  margin: 10px 0 15px;
  color: var(--soft);
  line-height: 1.6;
}
small {
  color: var(--soft);
}
</style>
