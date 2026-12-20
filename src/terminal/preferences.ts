import { defaultsForKeys, readKeys, type KeyMap } from './shortcuts'
import type { ITheme } from '@xterm/xterm'
import { readLanguage, type UiLanguage } from '../i18n'
import { defaultMonitorSettings, readMonitorSettings, type MonitorSettings } from '../monitor/model'
import {
  defaultExternalEditor,
  readExternalEditor,
  type ExternalEditor,
} from '../files/external-editor'

const tide = {
  background: '#0c1016',
  foreground: '#d6deed',
  cursor: '#65dfbc',
  selectionBackground: '#344960',
  black: '#151d29',
  red: '#ff8a91',
  green: '#67e2ba',
  yellow: '#eec484',
  blue: '#88aaff',
  magenta: '#d899ff',
  cyan: '#75bbff',
  white: '#f2f5f7',
  brightBlack: '#93a3ba',
}
export const palettes = {
  tide: { title: '深海', colors: tide },
  forest: {
    title: '松林',
    colors: {
      ...tide,
      background: '#0e1918',
      foreground: '#d6e8dd',
      green: '#91dfad',
      blue: '#88c1df',
      cursor: '#aff4bd',
      selectionBackground: '#335449',
    },
  },
  dusk: {
    title: '暮色',
    colors: {
      ...tide,
      background: '#1b1929',
      foreground: '#e5dff5',
      cyan: '#98d9ef',
      green: '#b6df9a',
      cursor: '#d9acff',
      selectionBackground: '#504366',
    },
  },
  paper: {
    title: '白纸',
    colors: {
      background: '#f7f8fa',
      foreground: '#232c40',
      cursor: '#095c74',
      selectionBackground: '#bdddf0',
      black: '#282936',
      red: '#ac3440',
      green: '#116748',
      yellow: '#8b5712',
      blue: '#1d58ad',
      magenta: '#804199',
      cyan: '#136379',
      white: '#48556b',
      brightBlack: '#59637a',
      brightRed: '#ac3440',
      brightGreen: '#107448',
      brightYellow: '#8a611b',
      brightBlue: '#254ea7',
      brightMagenta: '#733284',
      brightCyan: '#106580',
      brightWhite: '#404b5f',
    },
  },
} satisfies Record<string, { title: string; colors: ITheme }>
export const fonts = ['Cascadia Mono', 'Consolas', 'JetBrains Mono', 'Courier New'] as const
export const shapes = { bar: '竖线', block: '方块', underline: '下划线' }
export const scrollLimits = [1000, 5000, 10000, 20000, 50000, 100000]
export const colorFields = {
  background: '背景色',
  foreground: '文字色',
  cursor: '光标色',
  selectionBackground: '选区色',
  black: '黑',
  red: '红',
  green: '绿',
  yellow: '黄',
  blue: '蓝',
  magenta: '洋红',
  cyan: '青',
  white: '白',
  brightBlack: '亮黑',
  brightRed: '亮红',
  brightGreen: '亮绿',
  brightYellow: '亮黄',
  brightBlue: '亮蓝',
  brightMagenta: '亮洋红',
  brightCyan: '亮青',
  brightWhite: '亮白',
} as const
export type ColorField = keyof typeof colorFields
const fallbackColors: Partial<Record<ColorField, string>> = {
  brightBlack: '#555753',
  brightRed: '#ef2929',
  brightGreen: '#8ae234',
  brightYellow: '#fce94f',
  brightBlue: '#729fcf',
  brightMagenta: '#ad7fa8',
  brightCyan: '#34e2e2',
  brightWhite: '#eeeeec',
}
export const toolbarItems = {
  integration: 'Shell 集成',
  blocks: '命令块',
  tunnel: 'SSH 隧道',
  monitor: '系统监控',
  highlight: '日志高亮',
  output: '终端输出视图',
  composer: '命令栏',
  quickCommands: '快捷命令面板',
  vertical: '垂直分屏',
  horizontal: '水平分屏',
  customSplit: '自定义分屏',
  grid: '四宫格',
  syncScroll: '同步滚动',
  fullscreen: '全屏',
  files: '远程文件',
  reconnect: '重新连接',
  search: '查找内容',
  clear: '清除滚动历史',
  privacy: '敏感显示遮罩',
  font: '字号按钮',
} as const
export const statusItems = {
  name: '标签名称',
  hints: '智能提示与 Shell 状态',
  latency: 'SSH 心跳与空闲时间',
  renderer: '渲染模式',
  scroll: '磁盘回滚',
  remoteHints: '远程补全',
  size: '终端尺寸',
  encoding: '编码',
} as const
export type ToolbarItem = keyof typeof toolbarItems
export type StatusItem = keyof typeof statusItems
export const wakeModifiers = ['Ctrl+Alt', 'Ctrl+Shift', 'Alt+Shift'] as const
export const wakeKeys = [
  'Space',
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  ...Array.from({ length: 11 }, (_, i) => 'F' + (i + 1)),
]
export type DesktopStatus = {
  trayEnabled: boolean
  wakeShortcut: string
  trayFailed: boolean
  shortcutFailed: boolean
}
export function validWakeShortcut(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value === '' ||
      wakeModifiers.some(
        (prefix) =>
          value.startsWith(prefix + '+') && wakeKeys.includes(value.slice(prefix.length + 1)),
      ))
  )
}
export type Preferences = {
  monitor: MonitorSettings
  uiLanguage: UiLanguage
  theme: keyof typeof palettes
  uiTheme: 'dark' | 'light' | 'system'
  clipboardExpiry: number
  trayEnabled: boolean
  wakeShortcut: string
  checkUpdatesOnStart: boolean
  updateCheckPreferenceVersion: 1
  rememberWindowPlacement: boolean
  restoreLastTabs: boolean
  customTheme: boolean
  customColors: Partial<Record<ColorField, string>>
  opacity: number
  letterSpacing: number
  hiddenToolbar: ToolbarItem[]
  hiddenStatus: StatusItem[]
  font: (typeof fonts)[number]
  height: number
  shape: keyof typeof shapes
  blink: boolean
  scroll: number
  keys: KeyMap
  autoComplete: boolean
  hintHistory: boolean
  historyForNewSsh: boolean
  hintSaved: boolean
  hintBuiltin: boolean
  hintArgumentHelp: boolean
  hintParams: boolean
  hintKeys: boolean
  hintTab: 'candidate' | 'shell'
  hintRight: 'all' | 'word' | 'shell'
  hintMin: number
  hintDelay: number
  hintLimit: number
  hintScope: 'target' | 'group' | 'all'
  inlineHint: boolean
  suggestList: boolean
  systemNotify: boolean
  notifyDone: boolean
  keywords: string
  accent: string
  jsonHighlight: boolean
  commandHighlight: boolean
  showLineTimestamps: boolean
  showLineNumbers: boolean
  zoom: number
  autoCopy: boolean
  right: 'menu' | 'paste' | 'smart'
  tabPreview: boolean
  closeButton: 'hover' | 'always'
  confirmTabClose: boolean
  confirmInactiveClose: boolean
  autoReconnect: boolean
  directoryActivation: 'single' | 'double'
  fileActivation: 'single' | 'double'
  remoteFileAction: 'download' | 'edit' | 'external' | 'select'
  remoteFileActionPreferenceVersion: 1
  autoUploadExternalEdits: boolean
  localFileAction: 'upload' | 'select'
  externalEditor: ExternalEditor
}
export function defaults(): Preferences {
  return {
    monitor: defaultMonitorSettings(),
    uiLanguage: 'zh-CN',
    theme: 'tide',
    uiTheme: 'dark',
    clipboardExpiry: 0,
    trayEnabled: false,
    wakeShortcut: '',
    checkUpdatesOnStart: true,
    updateCheckPreferenceVersion: 1,
    rememberWindowPlacement: true,
    restoreLastTabs: false,
    customTheme: false,
    customColors: {},
    opacity: 100,
    letterSpacing: 0,
    hiddenToolbar: [],
    hiddenStatus: [],
    font: fonts[0],
    height: 136,
    shape: 'bar',
    blink: true,
    scroll: 5000,
    keys: { ...defaultsForKeys },
    autoComplete: true,
    hintHistory: true,
    historyForNewSsh: false,
    hintSaved: true,
    hintBuiltin: true,
    hintArgumentHelp: true,
    hintParams: true,
    hintKeys: true,
    hintTab: 'candidate',
    hintRight: 'all',
    hintMin: 1,
    hintDelay: 0,
    hintLimit: 5,
    hintScope: 'target',
    inlineHint: true,
    suggestList: true,
    systemNotify: false,
    notifyDone: false,
    keywords: '',
    accent: '#69dcff',
    jsonHighlight: true,
    commandHighlight: true,
    showLineTimestamps: true,
    showLineNumbers: true,
    zoom: 100,
    autoCopy: false,
    right: 'menu',
    tabPreview: true,
    closeButton: 'hover',
    confirmTabClose: true,
    confirmInactiveClose: false,
    autoReconnect: true,
    directoryActivation: 'single',
    fileActivation: 'double',
    remoteFileAction: 'external',
    remoteFileActionPreferenceVersion: 1,
    autoUploadExternalEdits: true,
    localFileAction: 'upload',
    externalEditor: defaultExternalEditor(),
  }
}
export function parsePreferences(raw: string | null): Preferences {
  const next = defaults()
  if (!raw) return next
  const v = JSON.parse(raw)
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('preferences')
  next.uiLanguage = readLanguage(v.uiLanguage)
  next.monitor = readMonitorSettings(v.monitor)
  next.externalEditor = readExternalEditor(v.externalEditor)
  if (typeof v.theme === 'string' && Object.hasOwn(palettes, v.theme)) next.theme = v.theme
  if (['dark', 'light', 'system'].includes(v.uiTheme)) next.uiTheme = v.uiTheme
  if ([0, 30, 60, 120, 300].includes(v.clipboardExpiry)) next.clipboardExpiry = v.clipboardExpiry
  if (typeof v.trayEnabled === 'boolean') next.trayEnabled = v.trayEnabled
  if (validWakeShortcut(v.wakeShortcut)) next.wakeShortcut = v.wakeShortcut
  // Older full settings records stored the former default of false. Apply the
  // new default once, and preserve choices saved with the new preference version.
  if (v.updateCheckPreferenceVersion === 1 && typeof v.checkUpdatesOnStart === 'boolean')
    next.checkUpdatesOnStart = v.checkUpdatesOnStart
  if (typeof v.rememberWindowPlacement === 'boolean')
    next.rememberWindowPlacement = v.rememberWindowPlacement
  if (typeof v.restoreLastTabs === 'boolean') next.restoreLastTabs = v.restoreLastTabs
  if (fonts.includes(v.font)) next.font = v.font
  if (typeof v.customTheme === 'boolean') next.customTheme = v.customTheme
  if (v.customColors && typeof v.customColors === 'object' && !Array.isArray(v.customColors)) {
    for (const key of Object.keys(colorFields) as ColorField[]) {
      const color = v.customColors[key]
      if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) next.customColors[key] = color
    }
  }
  if (Number.isInteger(v.opacity) && v.opacity >= 30 && v.opacity <= 100) next.opacity = v.opacity
  if (Number.isInteger(v.letterSpacing) && v.letterSpacing >= 0 && v.letterSpacing <= 4)
    next.letterSpacing = v.letterSpacing
  if (Array.isArray(v.hiddenToolbar))
    next.hiddenToolbar = [
      ...new Set<ToolbarItem>(
        v.hiddenToolbar.filter(
          (key: unknown) => typeof key === 'string' && Object.hasOwn(toolbarItems, key),
        ),
      ),
    ]
  if (Array.isArray(v.hiddenStatus))
    next.hiddenStatus = [
      ...new Set<StatusItem>(
        v.hiddenStatus.filter(
          (key: unknown) => typeof key === 'string' && Object.hasOwn(statusItems, key),
        ),
      ),
    ]
  if (Number.isInteger(v.height) && v.height >= 100 && v.height <= 180) next.height = v.height
  if (typeof v.shape === 'string' && Object.hasOwn(shapes, v.shape)) next.shape = v.shape
  if (['candidate', 'shell'].includes(v.hintTab)) next.hintTab = v.hintTab
  if (['all', 'word', 'shell'].includes(v.hintRight)) next.hintRight = v.hintRight
  if ([1, 2, 3, 4].includes(v.hintMin)) next.hintMin = v.hintMin
  if ([0, 80, 150, 300, 500].includes(v.hintDelay)) next.hintDelay = v.hintDelay
  if ([3, 5, 8, 10].includes(v.hintLimit)) next.hintLimit = v.hintLimit
  if (['target', 'group', 'all'].includes(v.hintScope)) next.hintScope = v.hintScope
  if (typeof v.blink === 'boolean') next.blink = v.blink
  for (const flag of [
    'inlineHint',
    'suggestList',
    'systemNotify',
    'notifyDone',
    'jsonHighlight',
    'commandHighlight',
    'showLineTimestamps',
    'showLineNumbers',
    'autoComplete',
    'hintHistory',
    'historyForNewSsh',
    'hintSaved',
    'hintBuiltin',
    'hintArgumentHelp',
    'hintParams',
    'hintKeys',
    'tabPreview',
    'confirmTabClose',
    'confirmInactiveClose',
    'autoReconnect',
  ] as const)
    if (typeof v[flag] === 'boolean') next[flag] = v[flag]
  if (typeof v.keywords === 'string') next.keywords = v.keywords.slice(0, 200)
  if (typeof v.accent === 'string' && /^#[0-9a-f]{6}$/i.test(v.accent)) next.accent = v.accent
  if ([85, 90, 100, 110, 125, 150].includes(v.zoom)) next.zoom = v.zoom
  next.keys = readKeys(v.keys)
  if (['single', 'double'].includes(v.directoryActivation))
    next.directoryActivation = v.directoryActivation
  const legacyFileDefaults =
    !Object.hasOwn(v, 'externalEditor') &&
    (v.fileActivation === undefined || v.fileActivation === 'single') &&
    (v.remoteFileAction === undefined || v.remoteFileAction === 'download')
  if (!legacyFileDefaults) {
    if (['single', 'double'].includes(v.fileActivation)) next.fileActivation = v.fileActivation
    const oldInternalDefault =
      v.remoteFileActionPreferenceVersion !== 1 &&
      v.remoteFileAction === 'edit' &&
      next.fileActivation === 'double'
    if (
      !oldInternalDefault &&
      ['download', 'edit', 'external', 'select'].includes(v.remoteFileAction)
    )
      next.remoteFileAction = v.remoteFileAction
  }
  if (typeof v.autoUploadExternalEdits === 'boolean')
    next.autoUploadExternalEdits = v.autoUploadExternalEdits
  if (['upload', 'select'].includes(v.localFileAction)) next.localFileAction = v.localFileAction
  if (['hover', 'always'].includes(v.closeButton)) next.closeButton = v.closeButton
  if (typeof v.autoCopy === 'boolean') next.autoCopy = v.autoCopy
  if (['menu', 'paste', 'smart'].includes(v.right)) next.right = v.right
  if (scrollLimits.includes(v.scroll)) next.scroll = v.scroll
  return next
}
export const family = (font: string) => '"' + font + '", Consolas, "Microsoft YaHei UI", monospace'
export function terminalColors(p: Preferences): ITheme {
  return { ...palettes[p.theme].colors, ...(p.customTheme ? p.customColors : {}) }
}
export function colorValue(p: Preferences, field: ColorField) {
  return terminalColors(p)[field] ?? fallbackColors[field] ?? '#d6deed'
}
export function terminalBackground(p: Preferences) {
  const color = colorValue(p, 'background')
  if (p.opacity === 100) return color
  const channels = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
  return 'rgba(' + channels.join(', ') + ', ' + p.opacity / 100 + ')'
}
export function terminalOptions(p: Preferences) {
  return {
    cursorBlink: p.blink,
    cursorStyle: p.shape,
    scrollback: p.scroll,
    fontFamily: family(p.font),
    lineHeight: p.height / 100,
    letterSpacing: p.letterSpacing,
    theme: terminalColors(p),
  }
}
