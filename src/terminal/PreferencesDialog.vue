<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  X,
  Paintbrush,
  RotateCcw,
  Settings2,
  MousePointer2,
  Keyboard,
  Sparkles,
  TextCursorInput,
  Check,
  PanelsTopLeft,
  FolderOpen,
  Monitor,
} from 'lucide-vue-next'
import ShortcutEditor from './ShortcutEditor.vue'
import { actionFor, actions } from './shortcuts'
import {
  defaults,
  terminalColors,
  terminalBackground,
  colorFields,
  colorValue,
  toolbarItems,
  statusItems,
  type ColorField,
  type ToolbarItem,
  type StatusItem,
  family,
  fonts,
  palettes,
  scrollLimits,
  shapes,
  wakeKeys,
  wakeModifiers,
  type DesktopStatus,
  type Preferences,
} from './preferences'
const props = defineProps<{
  model: Preferences
  size: number
  desktop: DesktopStatus
  save: (model: Preferences, size: number) => Promise<void>
}>()
const emit = defineEmits<{ close: []; restoreDock: [] }>()
const box = ref<HTMLDialogElement>()
const draft = ref<Preferences>({
  ...props.model,
  keys: { ...props.model.keys },
  customColors: { ...props.model.customColors },
  hiddenToolbar: [...props.model.hiddenToolbar],
  hiddenStatus: [...props.model.hiddenStatus],
})
const size = ref(props.size)
const theme = computed(() => terminalColors(draft.value))
function rangeFill(value: number, min: number, max: number) {
  return `${((value - min) / (max - min)) * 100}%`
}
const generalColors: ColorField[] = ['background', 'foreground', 'cursor', 'selectionBackground']
const ansiColors = (Object.keys(colorFields) as ColorField[]).filter(
  (key) => !generalColors.includes(key),
)
function chooseTheme(name: Preferences['theme']) {
  draft.value.theme = name
  draft.value.customTheme = false
}
function setColor(field: ColorField, event: Event) {
  draft.value.customColors[field] = (event.target as HTMLInputElement).value
}
function toggleTool(key: ToolbarItem) {
  const values = draft.value.hiddenToolbar
  draft.value.hiddenToolbar = values.includes(key)
    ? values.filter((v) => v !== key)
    : [...values, key]
}
function toggleStatus(key: StatusItem) {
  const values = draft.value.hiddenStatus
  draft.value.hiddenStatus = values.includes(key)
    ? values.filter((v) => v !== key)
    : [...values, key]
}
const sections = [
  { name: '终端外观', icon: Paintbrush },
  { name: '鼠标操作', icon: MousePointer2 },
  { name: '快捷键', icon: Keyboard },
  { name: '终端增强', icon: Sparkles },
  { name: '自动补全', icon: TextCursorInput },
  { name: '标签与工具栏', icon: PanelsTopLeft },
  { name: '文件管理', icon: FolderOpen },
  { name: '工作区布局', icon: PanelsTopLeft },
  { name: '桌面功能', icon: Monitor },
]
const wakeGroup = computed(() => draft.value.wakeShortcut.split('+').slice(0, -1).join('+'))
const wakeKey = computed(() => draft.value.wakeShortcut.split('+').at(-1) || 'T')
function setWakeShortcut(modifiers: string, key: string) {
  draft.value.wakeShortcut = modifiers + '+' + key
}
const section = ref(0)
const busy = ref(false),
  error = ref('')
function reset() {
  draft.value = defaults()
  size.value = 15
  error.value = ''
}
async function commit() {
  if (busy.value) return
  const shortcut = draft.value.wakeShortcut
  if (shortcut.startsWith('Ctrl+Shift+') && /^[A-Z]$/.test(wakeKey.value)) {
    const action = actionFor(
      {
        code: 'Key' + wakeKey.value,
        ctrlKey: true,
        shiftKey: true,
      } as KeyboardEvent,
      draft.value.keys,
    )
    if (action) {
      error.value = '唤起快捷键与「' + actions[action] + '」冲突，请调整组合。'
      return
    }
  }
  busy.value = true
  try {
    await props.save(draft.value, size.value)
    emit('close')
  } catch {
    error.value = '保存失败，原设置仍然有效，请重试。'
  } finally {
    busy.value = false
  }
}
onMounted(() => box.value?.showModal())
</script>
<template>
  <dialog
    ref="box"
    class="preferences"
    aria-labelledby="prefs-title"
    @cancel.prevent="!busy && emit('close')"
  >
    <header>
      <Settings2 :size="18" />
      <h2 id="prefs-title">终端设置</h2>
      <span class="grow" />
      <button class="icon" aria-label="关闭设置" @click="emit('close')" :disabled="busy">
        <X />
      </button>
    </header>
    <div class="body">
      <nav aria-label="设置分类">
        <button
          v-for="(entry, i) in sections"
          :key="entry.name"
          :class="{ selected: i === section }"
          :aria-pressed="i === section"
          @click="section = i"
        >
          <component :is="entry.icon" :size="16" />
          {{ entry.name }}
        </button>
      </nav>
      <div class="sheet">
        <section v-if="section === 0">
          <label class="field">
            界面主题
            <select v-model="draft.uiTheme" aria-label="界面主题">
              <option value="dark">深色</option>
              <option value="light">浅色</option>
              <option value="system">跟随 Windows 系统</option>
            </select>
          </label>
          <div class="preview-frame">
            <div
              class="preview"
              aria-label="终端预览"
              :style="{
                fontFamily: family(draft.font),
                fontSize: size + 'px',
                lineHeight: draft.height / 100,
                background: terminalBackground(draft),
                letterSpacing: draft.letterSpacing + 'px',
                color: theme.foreground,
              }"
            >
              <div>
                <span :style="{ color: theme.green }">tide@demo</span>
                <span :style="{ color: theme.cyan }">~/app</span>
                $ ls
              </div>
              <div>
                部署文档.md　
                <span :style="{ color: theme.blue }">logs/</span>
                　
                <span :style="{ color: theme.yellow }">app.yaml</span>
              </div>
              <div>
                <span :style="{ color: theme.green }">❯</span>
                <i
                  :class="[draft.shape, { blink: draft.blink }]"
                  :style="{ background: theme.cursor }"
                ></i>
              </div>
            </div>
          </div>
          <div class="themes">
            <button
              v-for="(item, key) in palettes"
              :key="key"
              :aria-pressed="draft.theme === key && !draft.customTheme"
              @click="chooseTheme(key)"
            >
              <i :style="{ background: item.colors.background, color: item.colors.green }">Aa</i>
              {{ item.title }}
              <Check v-if="draft.theme === key && !draft.customTheme" :size="13" />
            </button>
          </div>
          <label class="switch custom-toggle">
            <input type="checkbox" v-model="draft.customTheme" />
            自定义当前配色
          </label>
          <template v-if="draft.customTheme">
            <div class="palette-grid">
              <label v-for="field in generalColors" :key="field">
                {{ colorFields[field] }}
                <input
                  type="color"
                  :aria-label="'自定义' + colorFields[field]"
                  :value="colorValue(draft, field)"
                  @input="setColor(field, $event)"
                />
              </label>
            </div>
            <details class="ansi-colors">
              <summary>ANSI 16 色</summary>
              <div class="palette-grid">
                <label v-for="field in ansiColors" :key="field">
                  {{ colorFields[field] }}
                  <input
                    type="color"
                    :aria-label="'自定义' + colorFields[field]"
                    :value="colorValue(draft, field)"
                    @input="setColor(field, $event)"
                  />
                </label>
              </div>
            </details>
            <button class="ghost" @click="draft.customColors = {}">恢复当前主题配色</button>
          </template>
          <div class="fields">
            <label>
              <span>背景不透明度 {{ draft.opacity }}%</span>
              <input
                type="range"
                aria-label="背景不透明度"
                min="30"
                max="100"
                step="5"
                :style="{ '--range-fill': rangeFill(draft.opacity, 30, 100) }"
                v-model.number="draft.opacity"
              />
            </label>
            <label>
              <span>字符间距 {{ draft.letterSpacing }} px</span>
              <input
                type="range"
                aria-label="字符间距"
                min="0"
                max="4"
                step="1"
                :style="{ '--range-fill': rangeFill(draft.letterSpacing, 0, 4) }"
                v-model.number="draft.letterSpacing"
              />
            </label>
            <label>
              终端字体
              <select v-model="draft.font">
                <option v-for="f in fonts" :key="f">{{ f }}</option>
              </select>
            </label>
            <label>
              字号
              <select v-model.number="size" aria-label="字号">
                <option v-for="n in 16" :key="n" :value="n + 10">{{ n + 10 }} px</option>
              </select>
            </label>
            <label>
              <span>行高　{{ draft.height }}%</span>
              <input
                aria-label="行高"
                type="range"
                min="100"
                max="180"
                step="2"
                :style="{ '--range-fill': rangeFill(draft.height, 100, 180) }"
                v-model.number="draft.height"
              />
            </label>
            <label>
              回滚行数
              <select v-model.number="draft.scroll">
                <option v-for="count in scrollLimits" :key="count" :value="count">
                  {{ count }} 行
                </option>
              </select>
            </label>
            <label>
              光标样式
              <select v-model="draft.shape">
                <option v-for="(name, key) in shapes" :key="key" :value="key">{{ name }}</option>
              </select>
            </label>
            <label class="switch">
              <input type="checkbox" v-model="draft.blink" />
              光标闪烁
            </label>
          </div>
          <p>
            背景不透明度低于 100% 时使用 DOM
            渲染。字号、行高和字符间距可独立设置。减小回滚行数会清除超出范围的旧输出。
          </p>
        </section>
        <section v-else-if="section === 1" class="mouse">
          <h3>复制与粘贴</h3>
          <label class="field">
            剪贴板自动清理
            <select v-model.number="draft.clipboardExpiry" aria-label="剪贴板自动清理">
              <option :value="0">关闭</option>
              <option :value="30">30 秒后</option>
              <option :value="60">1 分钟后</option>
              <option :value="120">2 分钟后</option>
              <option :value="300">5 分钟后</option>
            </select>
          </label>
          <p>
            仅清理 TideTerm
            在开启设置后通过复制功能写入的剪贴板版本，后续复制的新内容会保留。应用正常退出时也会尝试清理尚未过期的内容。
          </p>
          <label class="switch">
            <input v-model="draft.autoCopy" type="checkbox" />
            选中文字后自动复制
          </label>
          <p>仅在终端中用鼠标选中后复制。开启后会替换系统剪贴板中的内容，选中敏感信息时请留意。</p>
          <h3>鼠标右键</h3>
          <label
            v-for="(desc, mode) in {
              menu: '打开右键菜单',
              paste: '直接粘贴',
              smart: '有选区时复制，否则粘贴',
            }"
            :key="mode"
            class="switch"
          >
            <input type="radio" v-model="draft.right" :value="mode" />
            {{ desc }}
          </label>
          <p>
            按住 Shift 再点右键可随时打开菜单。多行和控制字符仍然需要确认。远程程序接管鼠标时，可用
            Shift 访问本地菜单。
          </p>
        </section>
        <ShortcutEditor v-else-if="section === 2" v-model="draft.keys" />
        <section v-else-if="section === 4" class="mouse completion">
          <label class="switch lead">
            <input type="checkbox" v-model="draft.autoComplete" />
            启用终端自动补全
          </label>
          <p>登录后直接输入，例如 docker lo。只补齐文字，按 Enter 才执行。</p>
          <fieldset :disabled="!draft.autoComplete">
            <div class="fields">
              <label class="switch">
                <input type="checkbox" v-model="draft.inlineHint" />
                行内灰字预测
              </label>
              <label class="switch">
                <input
                  type="checkbox"
                  :disabled="!draft.hintBuiltin || !draft.suggestList"
                  v-model="draft.hintArgumentHelp"
                />
                显示参数用途提示
              </label>
              <label class="switch">
                <input type="checkbox" v-model="draft.suggestList" />
                显示候选列表
              </label>
              <label>
                输入几个字符后提示
                <select v-model.number="draft.hintMin" aria-label="最少字符">
                  <option v-for="n of [1, 2, 3, 4]" :value="n" :key="n">{{ n }} 个字符</option>
                </select>
              </label>
              <label>
                提示延迟
                <select v-model.number="draft.hintDelay" aria-label="提示延迟">
                  <option v-for="n of [0, 80, 150, 300, 500]" :value="n" :key="n">
                    {{ n ? n + ' 毫秒' : '立即' }}
                  </option>
                </select>
              </label>
              <label>
                最多显示
                <select v-model.number="draft.hintLimit" aria-label="最多候选">
                  <option v-for="n of [3, 5, 8, 10]" :value="n" :key="n">{{ n }} 条候选</option>
                </select>
              </label>
              <label>
                Tab 补全策略
                <select v-model="draft.hintTab" aria-label="Tab 补全策略">
                  <option value="candidate">优先本地候选</option>
                  <option value="shell">交给远端 Shell</option>
                </select>
              </label>
              <label>
                右方向键
                <select v-model="draft.hintRight" aria-label="右方向键">
                  <option value="all">补齐整条</option>
                  <option value="word">逐词补齐</option>
                  <option value="shell">交给终端</option>
                </select>
              </label>
            </div>
            <label class="switch">
              <input type="checkbox" v-model="draft.hintKeys" />
              显示列表时用 ↑ ↓ 选择
            </label>
            <p>Ctrl+Space 主动打开候选并启用 Tab 填入。Esc 收起，Ctrl+→ 逐词补齐。</p>
            <div class="fields sources">
              <label class="switch">
                <input type="checkbox" v-model="draft.hintBuiltin" />
                内置命令和参数
              </label>
              <label class="switch">
                <input type="checkbox" v-model="draft.hintSaved" />
                快捷命令
              </label>
              <label class="switch">
                <input type="checkbox" v-model="draft.hintHistory" />
                历史和收藏
              </label>
              <label class="switch">
                <input type="checkbox" :disabled="!draft.hintHistory" v-model="draft.hintParams" />
                从历史提取常用参数
              </label>
            </div>
            <label class="switch">
              历史推荐范围
              <select
                :disabled="!draft.hintHistory"
                v-model="draft.hintScope"
                aria-label="历史推荐范围"
              >
                <option value="target">仅当前目标</option>
                <option value="group">同一 SSH 分组</option>
                <option value="all">全部 SSH 会话</option>
              </select>
            </label>
            <p>
              本次连接临时保留最近 100
              条，重连或关闭历史推荐后清空。持久保存由命令历史管理单独控制。
            </p>
            <p>
              跨目标会展示其他已保存会话的命令，可能含主机名或路径。只共享已开启的历史和收藏，本次连接的临时记录不会共享。
            </p>
          </fieldset>
        </section>
        <section v-else-if="section === 3" class="mouse">
          <h3>SSH 连接恢复</h3>
          <label class="switch">
            <input type="checkbox" v-model="draft.autoReconnect" />
            SSH 网络断线后自动重连
          </label>
          <p>
            网络不可用时等待恢复。已连接过的会话逐步延长重试间隔，身份验证或主机指纹异常时停止重试。可在标签工具栏暂停或手动重连。
          </p>
          <h3>Shell 集成</h3>
          <label class="switch">
            <input type="checkbox" v-model="draft.notifyDone" />
            命令完成时在应用内提醒
          </label>
          <label class="switch">
            <input type="checkbox" v-model="draft.systemNotify" />
            命令完成时发送 Windows 通知
          </label>
          <p>
            仅发送完成状态和退出码。12 秒内合并系统提醒，窗口内逐条提示。Windows
            可能根据免打扰设置隐藏通知。
          </p>
          <p>普通 SSH 登录后可直接输入。需要识别退出码和命令块时，可在工具栏启用 Shell 集成。</p>
          <h3>日志与布局</h3>
          <label class="switch">
            关键字
            <input v-model="draft.keywords" maxlength="200" placeholder="多个关键字用逗号分隔" />
          </label>
          <label class="switch">
            高亮颜色
            <input type="color" v-model="draft.accent" />
          </label>
          <label class="switch">
            界面缩放
            <select v-model.number="draft.zoom">
              <option v-for="n in [85, 90, 100, 110, 125, 150]" :key="n" :value="n">
                {{ n }}%
              </option>
            </select>
          </label>
          <p>在工具栏开启日志高亮后生效。关键字按字面量匹配，忽略大小写。</p>
        </section>
        <section v-else-if="section === 5" class="mouse">
          <h3>标签页</h3>
          <label class="switch">
            <input type="checkbox" v-model="draft.tabPreview" />
            悬停或聚焦显示标签预览
          </label>
          <label class="switch">
            关闭按钮
            <select v-model="draft.closeButton" aria-label="标签关闭按钮显示方式">
              <option value="hover">当前标签明显显示，其余悬停显示</option>
              <option value="always">全部明显显示</option>
            </select>
          </label>
          <label class="switch">
            <input type="checkbox" v-model="draft.confirmTabClose" />
            关闭普通终端标签时要求确认
          </label>
          <label class="switch">
            <input
              type="checkbox"
              v-model="draft.confirmInactiveClose"
              :disabled="!draft.confirmTabClose"
            />
            关闭非当前标签时也要求确认
          </label>
          <p>
            普通标签的确认可记住或随时恢复。固定标签、正在传输或执行已知任务的标签仍会要求确认，受保护的标签需要先解除保护。
          </p>
          <h3>终端工具栏</h3>
          <div class="visibility-grid">
            <label class="switch" v-for="(label, key) in toolbarItems" :key="key">
              <input
                type="checkbox"
                :aria-label="'工具栏显示 ' + label"
                :checked="!draft.hiddenToolbar.includes(key)"
                @change="toggleTool(key)"
              />
              {{ label }}
            </label>
          </div>
          <button class="ghost" @click="draft.hiddenToolbar = []">显示全部工具</button>
          <h3>状态栏</h3>
          <div class="visibility-grid">
            <label class="switch" v-for="(label, key) in statusItems" :key="key">
              <input
                type="checkbox"
                :aria-label="'状态栏显示 ' + label"
                :checked="!draft.hiddenStatus.includes(key)"
                @change="toggleStatus(key)"
              />
              {{ label }}
            </label>
          </div>
          <button class="ghost" @click="draft.hiddenStatus = []">显示全部状态</button>
          <p>活动预测回显和配置恢复提醒保持可见。终端设置及标签导航始终可用。</p>
        </section>
        <section v-else-if="section === 6" class="mouse">
          <h3>文件与目录打开方式</h3>
          <label class="switch">
            目录打开方式
            <select v-model="draft.directoryActivation" aria-label="目录打开方式">
              <option value="single">单击打开</option>
              <option value="double">双击打开</option>
            </select>
          </label>
          <label class="switch">
            文件激活方式
            <select v-model="draft.fileActivation" aria-label="文件激活方式">
              <option value="single">单击激活</option>
              <option value="double">双击激活</option>
            </select>
          </label>
          <label class="switch">
            远程文件激活操作
            <select v-model="draft.remoteFileAction" aria-label="远程文件激活操作">
              <option value="download">下载预览</option>
              <option value="edit">打开远程文本编辑</option>
              <option value="select">仅选中</option>
            </select>
          </label>
          <label class="switch">
            本地文件激活操作
            <select v-model="draft.localFileAction" aria-label="本地文件激活操作">
              <option value="upload">上传预览</option>
              <option value="select">仅选中</option>
            </select>
          </label>
          <p>
            使用 Enter
            可直接激活选中的条目。上传、下载、删除及其他远程修改继续使用原有的目标核对与确认窗口。
          </p>
        </section>
        <section v-else-if="section === 7" class="mouse">
          <h3>面板停靠与尺寸</h3>
          <p>
            在命令历史、快捷命令和文件面板的标题栏选择左侧、右侧或底部。拖动边缘或聚焦分隔线后使用方向键调整尺寸。
          </p>
          <p>窄窗口会自动将部分面板移至底部，窗口加宽后恢复所选位置和尺寸。</p>
          <button type="button" class="ghost" @click="emit('restoreDock')">立即恢复默认布局</button>
        </section>
        <section v-else-if="section === 8" class="mouse">
          <h3>Windows 托盘</h3>
          <label class="switch">
            启用系统托盘
            <input type="checkbox" v-model="draft.trayEnabled" />
          </label>
          <p>
            保存后，点击窗口工具栏的收起按钮即可隐藏到系统托盘，SSH
            连接和后台任务继续运行。托盘图标可恢复窗口，也可通过右键退出。
          </p>
          <p v-if="desktop.trayFailed" role="alert">托盘图标创建失败，请检查系统通知区域。</p>
          <h3>全局唤起快捷键</h3>
          <label class="switch">
            启用全局唤起快捷键
            <input
              type="checkbox"
              :checked="!!draft.wakeShortcut"
              @change="
                draft.wakeShortcut = ($event.target as HTMLInputElement).checked ? 'Ctrl+Alt+T' : ''
              "
            />
          </label>
          <template v-if="draft.wakeShortcut">
            <div class="wake-keys">
              <select
                aria-label="唤起修饰键"
                :value="wakeGroup"
                @change="setWakeShortcut(($event.target as HTMLSelectElement).value, wakeKey)"
              >
                <option v-for="group in wakeModifiers" :key="group" :value="group">
                  {{ group }}
                </option>
              </select>
              <select
                aria-label="唤起键"
                :value="wakeKey"
                @change="setWakeShortcut(wakeGroup, ($event.target as HTMLSelectElement).value)"
              >
                <option v-for="key in wakeKeys" :key="key" :value="key">{{ key }}</option>
              </select>
            </div>
          </template>
          <p v-if="desktop.shortcutFailed" role="alert">
            上次快捷键注册失败，可能已被其他应用占用，请另选组合后保存。
          </p>
          <p v-else-if="desktop.wakeShortcut" role="status">已注册 {{ desktop.wakeShortcut }}</p>
          <p>从其他应用、最小化或托盘状态快速打开当前窗口。应用锁启用时仍需正常解锁。</p>
          <h3>版本检查</h3>
          <label class="switch">
            启动时检查发布版本
            <input type="checkbox" v-model="draft.checkUpdatesOnStart" />
          </label>
          <p>
            开启后查询 TideTerm 的公开发布版本。有新版本时在工具栏提示，可进入版本说明和文件校验。
          </p>
        </section>
      </div>
    </div>
    <div class="bottom">
      <button class="reset" :disabled="busy" @click="reset" title="恢复全部终端设置，保存后生效">
        <RotateCcw :size="14" />
        恢复默认
      </button>
      <span class="grow" />
      <span v-if="error" role="alert">{{ error }}</span>
      <button class="ghost" :disabled="busy" @click="emit('close')">取消</button>
      <button class="primary" :disabled="busy" @click="commit">保存设置</button>
    </div>
  </dialog>
</template>
<style scoped>
.wake-keys {
  display: flex;
  gap: 8px;
  margin: 10px 0;
}
.wake-keys select {
  flex: 1;
}
.preferences {
  width: min(754px, calc(94vw / var(--ui-zoom, 1)));
  max-height: calc(94vh / var(--ui-zoom, 1));
  margin: auto;
  color: light-dark(#225b83, #d8e5f5);
  background: var(--panel);
  border: 1px solid light-dark(#c7d4e1, #344457);
  border-radius: 14px;
  box-shadow: 0 24px 90px #0009;
  font-size: 13px;
  overflow: hidden;
}
.preferences[open] {
  display: flex;
  flex-direction: column;
}
.preferences::backdrop {
  background: #030a14aa;
}
header,
.bottom,
.themes {
  display: flex;
  align-items: center;
  gap: 10px;
}
header,
.bottom {
  padding: 13px 20px;
  flex: none;
}
header {
  border-bottom: 1px solid var(--line);
  color: var(--mint);
}
h2 {
  font-size: 16px;
  font-weight: 600;
  color: light-dark(#225b83, #ecf4ff);
}
.bottom {
  border-top: 1px solid var(--line);
  flex-wrap: wrap;
}
.mouse h3 {
  font-size: 15px;
  font-weight: 600;
  margin: 6px 0 13px;
}
.mouse h3:not(:first-child) {
  margin-top: 26px;
  padding-top: 20px;
  border-top: 1px solid var(--line);
}
.mouse label {
  font-size: 14px;
  color: light-dark(#225b83, #e0e9f4);
}
.mouse p {
  margin: 6px 0;
}
.reset {
  color: var(--soft);
}
.reset:hover {
  color: var(--mint);
}
.body {
  display: grid;
  grid-template-columns: 150px minmax(0, 1fr);
  height: min(465px, calc(94vh / var(--ui-zoom, 1) - 125px));
  min-height: 0;
  flex: 1 1 auto;
}
nav {
  overflow-y: auto;
  min-height: 0;
  background: light-dark(#f4f7fa, #101722);
  border-right: 1px solid var(--line);
  padding: 16px 10px;
}
nav button {
  width: 100%;
  justify-content: flex-start;
  color: light-dark(#33485d, #b1c4d9);
  padding: 11px;
  border-radius: 7px;
  margin-bottom: 5px;
}
nav button.selected {
  color: var(--mint);
  background: light-dark(#e9f0f6, #183330);
}
nav button:hover:not(.selected) {
  background: var(--highlight);
}
.sheet {
  overflow: auto;
  min-height: 0;
  padding: 20px 24px;
}
.preview-frame {
  background: linear-gradient(135deg, #33435d 0%, #52677e 50%, #29394e 100%);
  border-radius: 9px;
}
.custom-toggle {
  margin-bottom: 9px;
}
.palette-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  margin: 12px 0;
}
.palette-grid label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  color: var(--soft);
  font-size: 12px;
}
.palette-grid input[type='color'] {
  width: 30px;
  height: 24px;
  padding: 1px;
  border: 1px solid var(--line);
  border-radius: 4px;
}
.ansi-colors {
  margin: 9px 0;
  color: var(--soft);
}
.ansi-colors summary {
  cursor: pointer;
}
.visibility-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 12px;
  margin: 12px 0;
}
.visibility-grid .switch {
  font-size: 13px;
  padding: 4px;
  min-width: 0;
}
.preview {
  padding: 14px 18px;
  border: 1px solid light-dark(#c7d4e1, #344457);
  border-radius: 9px;
  overflow: auto;
  white-space: nowrap;
}
.preview i {
  display: inline-block;
  width: 0.58em;
  height: 1em;
  vertical-align: middle;
}
.preview .bar {
  width: 2px;
}
.preview .underline {
  height: 2px;
  vertical-align: baseline;
}
.blink {
  animation: pulse 1.15s steps(2) infinite;
}
@keyframes pulse {
  50% {
    opacity: 0.3;
  }
}
.themes {
  margin: 14px 0 18px;
}
.themes button {
  border-radius: 7px;
  padding: 6px;
  flex: 1;
  border: 1px solid light-dark(#c7d4e1, #334252);
  gap: 5px;
  color: light-dark(#33485d, #bfcddf);
}
.themes button[aria-pressed='true'] {
  border-color: var(--mint);
  color: var(--mint);
  background: light-dark(#e9f0f6, #16312e);
}
.themes i {
  font: 600 13px Consolas;
  padding: 4px;
  border-radius: 4px;
}
.fields {
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  gap: 12px 22px;
}
label {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 5px;
  color: light-dark(#33485d, #c1cedd);
  font-size: 12px;
}
.completion .lead {
  color: var(--mint);
  font-weight: 600;
}
.completion fieldset:disabled {
  opacity: 0.55;
}
.completion fieldset {
  border: 0;
  padding: 0;
  min-width: 0;
}
.completion .fields {
  gap: 8px 20px;
  margin: 10px 0;
}
.completion .sources {
  padding-top: 8px;
  border-top: 1px solid var(--line);
  row-gap: 0;
}
.completion label {
  font-size: 13px;
}
label.switch {
  flex-direction: row;
  align-items: center;
  align-self: end;
  min-height: 33px;
  gap: 9px;
}
select {
  background: light-dark(#f4f7fa, #0f151e);
  border: 1px solid light-dark(#c7d4e1, #334252);
  border-radius: 6px;
  padding: 7px 10px;
  color: light-dark(#225b83, #e5ecf4);
  font-size: 13px;
}
input {
  accent-color: var(--mint);
}
input[type='range'] {
  appearance: none;
  height: 33px;
  width: 100%;
  margin: 0;
  background: transparent;
  cursor: pointer;
  --range-track: light-dark(#d8e1e9, #364455);
}
input[type='range']::-webkit-slider-runnable-track {
  height: 6px;
  border-radius: 999px;
  background: linear-gradient(
    to right,
    var(--mint) 0 var(--range-fill),
    var(--range-track) var(--range-fill) 100%
  );
}
input[type='range']::-webkit-slider-thumb {
  appearance: none;
  width: 14px;
  height: 14px;
  margin-top: -4px;
  border: 0;
  border-radius: 50%;
  background: var(--mint);
}
input[type='range']:focus-visible {
  outline: 2px solid var(--mint);
  outline-offset: 2px;
  border-radius: 6px;
}
input[type='checkbox'] {
  width: 15px;
  height: 15px;
}
p {
  color: var(--soft);
  line-height: 1.6;
  font-size: 12px;
  margin-top: 14px;
}
[role='alert'] {
  color: light-dark(#835915, #ffb691);
}
</style>
