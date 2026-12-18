import { afterEach, expect, it } from 'vitest'
import { setLanguage, uiAction, uiMessage, uiText } from '../src/i18n'
import { parsePreferences } from '../src/terminal/preferences'
import { displayHintHelp } from '../src/terminal/catalog'

afterEach(() => setLanguage('zh-CN'))

it('T178 preserves legacy preferences and supports only the defined interface languages', () => {
  expect(parsePreferences(null).uiLanguage).toBe('zh-CN')
  expect(parsePreferences('{"uiLanguage":"en-US"}').uiLanguage).toBe('en-US')
  expect(parsePreferences('{"uiLanguage":"other"}').uiLanguage).toBe('zh-CN')
})

it('T178 translates application messages, retains dynamic values and respects shortcut names', () => {
  setLanguage('en-US')
  expect(uiText('生产')).toBe('Production')
  expect(uiMessage('已创建备份 · 85 个会话')).toBe('Backup created · 85 sessions')
  expect(uiMessage('已保存并校验 · 原内容备份为 测试.bak')).toBe(
    'Saved and verified · Original content backed up to 测试.bak',
  )
  expect(uiMessage('用户数据原值')).toBe('用户数据原值')
  expect(displayHintHelp({ source: '快捷', text: 'echo test', help: '生产' })).toBe('生产')
  expect(uiAction('确认', '关闭')).toBe('Confirm Close')
  setLanguage('zh-CN')
  expect(uiAction('确认', '关闭')).toBe('确认关闭')
  expect(displayHintHelp({ source: '历史参数', text: 'ls -la', help: 'ls · 常用选项' })).toBe(
    'ls · 常用选项',
  )
})
