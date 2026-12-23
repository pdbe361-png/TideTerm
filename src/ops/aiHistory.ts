export type ChatScope = { kind: 'general' } | { kind: 'session' | 'project'; id: string }

export type ChatMessage = {
  role: 'user' | 'assistant'
  content: string
  service?: string
  model?: string
  connection?: string
  safeContent?: string
}
export type ChatIntent = { id: string; revision: number; scope: ChatScope }
export type ChatSummary = ChatIntent & {
  updated: number
  title: string
  count: number
  model?: string | null
}
export type ChatConversation = { summary: ChatSummary; messages: ChatMessage[] }
export type ChatList = { items: ChatSummary[]; unavailable: number; total: number; stamp: string }
export type ScopeOption = { key: string; label: string }

export const scopeKey = (scope: ChatScope) =>
  scope.kind === 'general' ? 'general' : scope.kind + ':' + scope.id
export function scopeFromKey(key: string): ChatScope {
  const [kind, id] = key.split(':')
  if ((kind === 'session' || kind === 'project') && id) return { kind, id }
  return { kind: 'general' }
}

export function recentMessages(
  rows: ChatMessage[],
  question: string,
  context: string,
  maxChars: number,
) {
  let remaining = maxChars - Array.from(question).length - Array.from(context).length
  const result: Pick<ChatMessage, 'role' | 'content'>[] = []
  for (let i = rows.length - 2; i >= 0 && remaining > 1 && result.length < 10; i -= 2) {
    const first = rows[i],
      second = rows[i + 1]
    if (first.role !== 'user' || second.role !== 'assistant') break
    const user = Array.from(first.safeContent ?? first.content).slice(0, 16000)
    const assistant = Array.from(second.safeContent ?? second.content).slice(0, 16000)
    if (user.length + assistant.length > remaining && result.length) break
    const userLimit = Math.min(
      user.length,
      Math.max(1, remaining - 1),
      user.length + assistant.length > remaining ? Math.floor(remaining / 2) : user.length,
    )
    const assistantLimit = Math.min(assistant.length, remaining - userLimit)
    if (userLimit && assistantLimit) {
      result.unshift(
        { role: 'user', content: user.slice(0, userLimit).join('') },
        { role: 'assistant', content: assistant.slice(0, assistantLimit).join('') },
      )
      remaining -= userLimit + assistantLimit
    }
  }
  return result
}
