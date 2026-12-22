import { computed, ref, shallowReactive } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { Preferences } from './preferences'
import type { Target, Profile } from '../ipc'
import type { Tab } from '../sessions/store'
import type { Entry } from './catalog'
import { permitted } from './privacy'
export type RecordItem = Entry & { count: number; last: number; category: string; star: boolean }
type Archive = { id: number; text: string; last: number }
type Journal = { days: number; enabled: boolean; entries: RecordItem[]; archives: Archive[] }
export type HistoryPolicy = { scope: string; enabled: boolean }
export const journals = shallowReactive<Record<string, Journal>>({})
export const savedHints = ref<Entry[]>([])
export const pluginHints = ref<Entry[]>([])
const pending = new Map<string, Promise<unknown>>()
const held = new Map<string, number>()
const recent = new Set<string>()
const idleLimit = 32
function touch(key: string) {
  recent.delete(key)
  recent.add(key)
}
function trimIdle() {
  const idle = [...recent].filter((key) => !held.has(key) && !pending.has(key))
  for (const key of idle.slice(0, Math.max(0, idle.length - idleLimit))) {
    recent.delete(key)
    delete journals[key]
  }
}
// Keep the scopes that open terminals, the active hint query, or history views
// are using. Closing them leaves only a bounded cache of idle snapshots.
export function retainJournals(keys: Iterable<string>) {
  const values = [...new Set(keys)]
  for (const key of values) held.set(key, (held.get(key) ?? 0) + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    for (const key of values) {
      const count = held.get(key) ?? 0
      if (count <= 1) held.delete(key)
      else held.set(key, count - 1)
    }
    trimIdle()
  }
}
export function journalCacheStats() {
  return { cached: recent.size, held: held.size }
}
export const keyFor = (t: Target) =>
  t.type === 'ssh'
    ? JSON.stringify([
        t.profile.id,
        t.profile.host.toLowerCase(),
        t.profile.port,
        t.profile.user,
        t.profile.jumpId || '',
      ])
    : t.type === 'echo'
      ? 'echo'
      : 'local-' + t.shell
export function journal(key: string, op = 'read', extra: Record<string, unknown> = {}) {
  const update = async () => {
    const result = await invoke<Journal>('journal', { scope: key, request: { op, ...extra } })
    if (op === 'clearAll')
      for (const id of Object.keys(journals))
        journals[id] = { ...journals[id], entries: [], archives: [] }
    if (result) {
      journals[key] = result
      touch(key)
    }
    return result
  }
  const task = (pending.get(key) ?? Promise.resolve()).then(update, update)
  pending.set(key, task)
  const release = () => {
    if (pending.get(key) === task) pending.delete(key)
    trimIdle()
  }
  task.then(release, release)
  return task
}
export function historyPolicies(keys: string[], enabled?: boolean) {
  const scopes = [...new Set(keys)]
  if (!scopes.length) return Promise.resolve([] as HistoryPolicy[])
  const waiting = scopes.flatMap((scope) => {
    const task = pending.get(scope)
    return task ? [task] : []
  })
  const task = Promise.allSettled(waiting).then(async () => {
    const rows = await invoke<HistoryPolicy[]>('journal_policies', { scopes, enabled })
    for (const { scope, enabled } of rows) {
      const data = journals[scope]
      if (data && data.enabled !== enabled) journals[scope] = { ...data, enabled }
    }
    return rows
  })
  // Serialize with reads and hits on the same targets so a late cache update
  // cannot restore an earlier policy value after the batch transaction.
  for (const scope of scopes) pending.set(scope, task)
  const release = () => {
    for (const scope of scopes) if (pending.get(scope) === task) pending.delete(scope)
    trimIdle()
  }
  task.then(release, release)
  return task
}
export function loadJournal(t: Target) {
  const key = keyFor(t)
  const release = retainJournals([key])
  if (journals[key]) touch(key)
  if (!journals[key] && !pending.has(key)) void journal(key).catch(() => {})
  return release
}
export function track(t: Tab, command: string, notify: (text: string) => void, composer = false) {
  if (!permitted(command)) return
  if (composer && t.record)
    t.history = [command, ...t.history.filter((h) => h !== command)].slice(0, 100)
  if (composer && t.shellReady) return
  const key = keyFor(t.target)
  if (journals[key]?.enabled)
    void journal(key, 'hit', { command }).catch(() => notify('未能记录本条历史'))
}
export function hints(t: Tab) {
  const recent = t.history.map((text) => ({ text, source: '历史', help: '本标签记录' }))
  const data = journals[keyFor(t.target)]
  return [
    ...(data?.entries.filter(
      (r) => r.star || (data.enabled && (!data.days || Date.now() - r.last < data.days * 86400000)),
    ) ?? []),
    ...(t.recentCommands ?? []).map((text) => ({ text, source: '历史', help: '本次连接' })),
    ...recent,
    ...savedHints.value,
    ...pluginHints.value,
  ]
}
export const usage = (t: Tab) =>
  t.name + ' ' + (t.target.type === 'ssh' ? t.target.profile.group : '')
export function syncHints(
  rows: { name: string; body: string; star?: boolean; category?: string }[],
) {
  savedHints.value = rows
    .filter((s) => !s.body.includes('${') && permitted(s.body))
    .map((s) => ({
      text: s.body,
      help: s.name,
      source: '快捷',
      star: s.star,
      category: s.category,
    }))
}
export function relatedProfiles(
  target: Target,
  profiles: Profile[],
  mode: Preferences['hintScope'],
) {
  if (target.type !== 'ssh' || mode === 'target') return []
  const current = target.profile
  return profiles
    .filter(
      (p) =>
        p.id !== current.id &&
        (mode === 'all' || (!!current.group.trim() && p.group === current.group)),
    )
    .map((p) => ({ key: keyFor({ type: 'ssh', profile: p }), name: p.name || p.host }))
}
export function sharedHistory(sources: ReturnType<typeof relatedProfiles>): Entry[] {
  const entries: Entry[] = []
  for (const { key, name } of sources) {
    const data = journals[key]
    if (!data) continue
    for (const r of data.entries) {
      if (!r.star && (!data.enabled || (data.days && Date.now() - r.last >= data.days * 86400000)))
        continue
      if (permitted(r.text)) entries.push({ ...r, help: '来自 ' + name })
    }
  }
  return entries.sort((a, b) => Number(b.star) - Number(a.star) || b.last! - a.last!).slice(0, 500)
}
// Rebuild only when an entry, source, policy or time boundary changes.
// Do not retain or index prefixes typed into the terminal here.
export function hintSource(
  tab: Tab,
  peers: () => ReturnType<typeof relatedProfiles>,
  prefs: () => Preferences,
) {
  const epoch = ref(0)
  const snapshot = computed(() => {
    const p = prefs()
    const scope = p.hintHistory ? peers() : []
    const now = Math.max(epoch.value, Date.now())
    let until = Infinity
    if (p.hintHistory) {
      for (const key of [keyFor(tab.target), ...scope.map((r) => r.key)]) {
        const j = journals[key]
        if (!j?.enabled || !j.days) continue
        for (const r of j.entries) {
          const expiry = r.last + j.days * 86400000
          if (!r.star && expiry > now) until = Math.min(until, expiry)
        }
      }
    }
    const local = p.hintHistory ? hints(tab) : [...savedHints.value, ...pluginHints.value]
    const entries = [
      ...local.filter(
        (v) =>
          (v.source === '插件' || (v.source === '快捷' ? p.hintSaved : p.hintHistory)) &&
          permitted(v.text),
      ),
      ...sharedHistory(scope),
    ]
    return { entries, until }
  })
  return () => {
    if (snapshot.value.until <= Date.now()) epoch.value = Date.now()
    return snapshot.value.entries
  }
}
