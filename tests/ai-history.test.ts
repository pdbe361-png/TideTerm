import { describe, expect, it } from 'vitest'
import { recentMessages, scopeFromKey, scopeKey, type ChatMessage } from '../src/ops/aiHistory'

describe('T284 AI chat history context bounds', () => {
  const pair = (number: number): ChatMessage[] => [
    { role: 'user', content: '问题' + number },
    { role: 'assistant', content: '回答' + number },
  ]
  it('sends at most the five latest complete turns in their original order', () => {
    const rows = Array.from({ length: 8 }, (_, i) => pair(i)).flat()
    expect(recentMessages(rows, 'next', '', 300)).toEqual(rows.slice(-10))
  })
  it('keeps both sides of a recent turn within the configured Unicode-character budget', () => {
    const rows: ChatMessage[] = [
      { role: 'user', content: '你'.repeat(100) },
      { role: 'assistant', content: '🌊'.repeat(100) },
    ]
    const result = recentMessages(rows, '问题', '摘要', 14)
    expect(result.map((item) => item.role)).toEqual(['user', 'assistant'])
    expect(result.reduce((n, item) => n + Array.from(item.content).length, 0)).toBe(10)
    expect(recentMessages(rows, '问题', '摘要', 4)).toEqual([])
  })
  it('round-trips conversation scope without embedding a connection identity', () => {
    const scope = { kind: 'session', id: 'fixture' } as const
    expect(scopeFromKey(scopeKey(scope))).toEqual(scope)
    expect(scopeFromKey('general')).toEqual({ kind: 'general' })
  })
})
