import { describe, it, expect } from 'vitest'
import { defaults, parsePreferences, terminalOptions } from '../src/terminal/preferences'
import { actionFor, defaultsForKeys, readKeys } from '../src/terminal/shortcuts'

describe('terminal preferences', () => {
  it('keeps the old defaults when there is no record', () => {
    expect(parsePreferences(null)).toEqual(defaults())
    expect(parsePreferences(null).checkUpdatesOnStart).toBe(true)
    expect(terminalOptions(defaults()).scrollback).toBe(5000)
  })
  it('validates desktop options and applies the enabled default to old update preferences', () => {
    const enabled = parsePreferences(
      JSON.stringify({
        trayEnabled: true,
        wakeShortcut: 'Ctrl+Alt+F9',
        checkUpdatesOnStart: true,
      }),
    )
    expect(enabled.trayEnabled).toBe(true)
    expect(enabled.wakeShortcut).toBe('Ctrl+Alt+F9')
    expect(enabled.checkUpdatesOnStart).toBe(true)
    const invalid = parsePreferences(
      JSON.stringify({
        trayEnabled: 'true',
        wakeShortcut: 'Ctrl+D',
        checkUpdatesOnStart: 1,
      }),
    )
    expect(invalid.trayEnabled).toBe(false)
    expect(invalid.wakeShortcut).toBe('')
    expect(invalid.checkUpdatesOnStart).toBe(true)
    const legacy = parsePreferences(JSON.stringify({ checkUpdatesOnStart: false, opacity: 65 }))
    expect(legacy.checkUpdatesOnStart).toBe(true)
    expect(legacy.opacity).toBe(65)
  })
  it('keeps a saved update opt-out and the new default during later settings round trips', () => {
    expect(parsePreferences(JSON.stringify(defaults())).checkUpdatesOnStart).toBe(true)
    const optedOut = { ...defaults(), checkUpdatesOnStart: false }
    const restored = parsePreferences(JSON.stringify(optedOut))
    expect(restored).toEqual(optedOut)
    expect(parsePreferences(JSON.stringify({ ...restored, zoom: 125 })).checkUpdatesOnStart).toBe(
      false,
    )
  })
  it('does not pass arbitrary strings or unsupported limits to the terminal', () => {
    const config = parsePreferences(
      JSON.stringify({
        theme: '__proto__',
        height: 200,
        font: 'unknown',
        shape: 'toString',
        scroll: 5000000,
        autoCopy: 1,
        right: 'unknown',
        text: 'unused',
        keys: null,
      }),
    )
    expect(config).toEqual(defaults())
  })
  it('preserves disabled shortcuts but discards collisions and malformed codes', () => {
    expect(readKeys({ ...defaultsForKeys, compose: '' }).compose).toBe('')
    expect(readKeys({ ...defaultsForKeys, copy: 'KeyP' })).toEqual(defaultsForKeys)
    expect(readKeys({ ...defaultsForKeys, ops: 'Tab' })).toEqual(defaultsForKeys)
  })

  it('T282 preserves a legacy user shortcut if its binding is also the new AI default', () => {
    const { assistant, ...legacy } = { ...defaultsForKeys, ops: 'KeyI' }
    expect(readKeys(legacy)).toMatchObject({ ops: 'KeyI', assistant: '' })
    expect(readKeys({ ...legacy, ops: 'KeyO' }).assistant).toBe(assistant)
  })
  it('leaves shell characters, composition and AltGr alone', () => {
    const key = {
      code: 'KeyD',
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      isComposing: false,
    }
    const keys = { ...defaultsForKeys, ops: 'KeyD' }
    expect(actionFor(key as KeyboardEvent, keys)).toBeUndefined()
    expect(actionFor({ ...key, shiftKey: true } as KeyboardEvent, keys)).toBe('ops')
    expect(
      actionFor({ ...key, shiftKey: true, isComposing: true } as KeyboardEvent, keys),
    ).toBeUndefined()
    expect(
      actionFor({ ...key, shiftKey: true, altKey: true } as KeyboardEvent, keys),
    ).toBeUndefined()
  })
})
it('T145 migrates old preferences and persists the native Tab policy', () => {
  expect(parsePreferences('{}').hintTab).toBe('candidate')
  expect(parsePreferences('{"hintTab":"shell"}').hintTab).toBe('shell')
  expect(parsePreferences('{"hintTab":"unknown"}').hintTab).toBe('candidate')
})
it('T154 R2 preserves the explicit close-confirmation choice and upgrades old preferences safely', () => {
  expect(parsePreferences('{}').confirmTabClose).toBe(true)
  expect(parsePreferences('{"confirmTabClose":false}').confirmTabClose).toBe(false)
  expect(parsePreferences('{"confirmTabClose":"false"}').confirmTabClose).toBe(true)
  expect(defaults().confirmTabClose).toBe(true)
})
it('T224 new SSH recording preference remains opt-in and persists explicit choices', () => {
  expect(defaults().historyForNewSsh).toBe(false)
  expect(parsePreferences('{}').historyForNewSsh).toBe(false)
  expect(parsePreferences('{"historyForNewSsh":true}').historyForNewSsh).toBe(true)
  expect(parsePreferences('{"historyForNewSsh":false}').historyForNewSsh).toBe(false)
  expect(parsePreferences('{"historyForNewSsh":"true"}').historyForNewSsh).toBe(false)
})
import { classicKeys, label, binding } from '../src/terminal/shortcuts'
it('T149 compatible preset maps scoped alternatives without consuming terminal control keys', () => {
  expect(readKeys(classicKeys)).toEqual(classicKeys)
  const event = (code: string, mods: Partial<KeyboardEvent> = {}) =>
    ({
      code,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      isComposing: false,
      ...mods,
    }) as KeyboardEvent
  expect(actionFor(event('KeyO', { altKey: true }), classicKeys)).toBe('picker')
  expect(actionFor(event('KeyR', { altKey: true }), classicKeys)).toBe('history')
  expect(actionFor(event('Insert', { ctrlKey: true }), classicKeys)).toBe('copy')
  expect(actionFor(event('Insert', { shiftKey: true }), classicKeys)).toBe('paste')
  expect(actionFor(event('KeyD', { ctrlKey: true }), classicKeys)).toBeUndefined()
  expect(actionFor(event('KeyR', { ctrlKey: true }), classicKeys)).toBeUndefined()
  expect(binding(event('KeyO', { altKey: true, ctrlKey: true }))).toBe('')
  expect(binding(event('KeyR', { altKey: true, isComposing: true }))).toBe('')
  expect(actionFor(event('KeyC', { ctrlKey: true, shiftKey: true }), classicKeys)).toBe('copy')
  expect(actionFor(event('KeyV', { ctrlKey: true, shiftKey: true }), classicKeys)).toBe('paste')
  expect(
    actionFor(event('KeyC', { ctrlKey: true, shiftKey: true }), { ...classicKeys, ops: 'KeyC' }),
  ).toBe('ops')
  expect(label('Alt+KeyR')).toBe('Alt+R')
  expect(readKeys({ ...classicKeys, ops: 'Alt+KeyO' })).toEqual(defaultsForKeys)
})
