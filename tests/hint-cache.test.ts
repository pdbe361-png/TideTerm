import { it, expect, vi } from 'vitest'
import { reactive } from 'vue'
import { hintSource, journals, keyFor } from '../src/terminal/journal'
import { historyOptions } from '../src/terminal/learned'
import type { Preferences } from '../src/terminal/preferences'
import type { Tab } from '../src/sessions/store'
it('T137 keeps candidates between strokes but respects TTL, editing, clearing and preferences', () => {
  vi.useFakeTimers()
  const tab = reactive({
    target: { type: 'echo' },
    history: [],
    recentCommands: ['docker logs demo', 'echo --token demo'],
  }) as unknown as Tab
  const key = keyFor(tab.target)
  const prefs = reactive({ hintHistory: true, hintSaved: false }) as Preferences
  try {
    const entry = {
      text: 'docker logs sample',
      category: '',
      help: '',
      source: '历史',
      last: Date.now() - 86400000 + 50,
      star: false,
      count: 1,
    }
    journals[key] = { enabled: true, days: 1, entries: [entry], archives: [] }
    const read = hintSource(
      tab,
      () => [],
      () => prefs,
    )
    const before = read()
    expect(before).toHaveLength(2)
    expect(read()).toBe(before)
    expect(historyOptions('docker logs sa', before)[0]?.text).toBe('docker logs sample')
    vi.advanceTimersByTime(51)
    expect(read()).toHaveLength(1)
    tab.recentCommands = ['docker logs changed']
    expect(read()[0].text).toBe('docker logs changed')
    const copy = read()[0]
    expect(historyOptions('docker logs ch', [copy])).toHaveLength(1)
    copy.text = 'docker logs secret'
    expect(historyOptions('docker logs ch', [copy])).toHaveLength(0)
    prefs.hintHistory = false
    expect(read()).toEqual([])
    prefs.hintHistory = true
    tab.recentCommands = []
    delete journals[key]
    expect(read()).toEqual([])
  } finally {
    delete journals[key]
    vi.useRealTimers()
  }
})
