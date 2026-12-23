export const actions = {
  picker: '搜索标签',
  search: '查找终端',
  compose: '命令栏',
  ops: '运维中心',
  copy: '复制选区',
  paste: '粘贴文本',
  settings: '终端设置',
  history: '命令历史管理',
  assistant: 'AI 助手',
}
export type Action = keyof typeof actions
export type KeyMap = Record<Action, string>
export const defaultsForKeys: KeyMap = {
  picker: 'KeyK',
  search: 'KeyF',
  compose: 'KeyP',
  ops: 'KeyO',
  copy: 'KeyC',
  paste: 'KeyV',
  settings: 'KeyS',
  history: 'KeyH',
  assistant: 'KeyI',
}
export const classicKeys: KeyMap = {
  ...defaultsForKeys,
  picker: 'Alt+KeyO',
  history: 'Alt+KeyR',
  copy: 'Ctrl+Insert',
  paste: 'Shift+Insert',
}
export const names = Object.keys(actions) as Action[]
const alternate = ['Alt+KeyO', 'Alt+KeyR', 'Ctrl+Insert', 'Shift+Insert']
const valid = (code: unknown) =>
  typeof code === 'string' &&
  (!code || /^(Key[A-Z]|Digit[0-9])$/.test(code) || alternate.includes(code))
export const label = (code: string) =>
  code
    ? alternate.includes(code)
      ? code.replace('Key', '')
      : 'Ctrl+Shift+' + code.slice(-1)
    : '未绑定'
export function readKeys(raw: unknown): KeyMap {
  const normal = { ...defaultsForKeys }
  if (!raw || typeof raw !== 'object') return normal
  const map = Object.fromEntries(names.map((n) => [n, (raw as KeyMap)[n]])) as KeyMap
  if (!('history' in raw)) map.history = Object.values(map).includes('KeyH') ? '' : 'KeyH'
  if (!('assistant' in raw)) map.assistant = Object.values(map).includes('KeyI') ? '' : 'KeyI'
  const assigned = Object.values(map).filter(Boolean)
  if (Object.values(map).some((v) => !valid(v)) || new Set(assigned).size !== assigned.length)
    return normal
  return map
}
export function binding(e: KeyboardEvent) {
  if (e.isComposing || e.keyCode === 229 || e.metaKey) return ''
  if (e.altKey && !e.ctrlKey && !e.shiftKey && ['KeyO', 'KeyR'].includes(e.code))
    return 'Alt+' + e.code
  if (!e.altKey && e.code === 'Insert' && e.ctrlKey !== e.shiftKey)
    return e.ctrlKey ? 'Ctrl+Insert' : 'Shift+Insert'
  if (!e.altKey && e.ctrlKey && e.shiftKey && /^(Key[A-Z]|Digit[0-9])$/.test(e.code)) return e.code
  return ''
}
export function actionFor(e: KeyboardEvent, keys: KeyMap) {
  const code = binding(e)
  if (!code) return
  const assigned = names.find((n) => keys[n] === code)
  if (assigned) return assigned
  // Preserve the familiar terminal clipboard chords when the Insert
  // alternatives are selected, unless the user assigned those chords elsewhere.
  if (code === 'KeyC' && keys.copy === 'Ctrl+Insert') return 'copy'
  if (code === 'KeyV' && keys.paste === 'Shift+Insert') return 'paste'
}
