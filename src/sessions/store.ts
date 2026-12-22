import { identity, type Change, type Preset } from './catalog'
import type { FileQueue } from '../files/queue'
import type { TunnelInfo, TunnelRestore, TunnelRecovery } from '../terminal/tunnelModel'
import { defineStore } from 'pinia'
import { invoke } from '@tauri-apps/api/core'
import type { Profile, Target, Id } from '../ipc'
import type { RecoveryNotice } from '../stability/reconnect'

type Stat = { id: string; count: number; recent: number; failure: string }
export type Tab = Id & {
  dormant?: boolean
  temporary?: boolean
  protected?: boolean
  masked?: boolean
  pinned?: boolean
  color?: string
  unread?: boolean
  transfer?: string
  cwd?: string
  fileManager?: boolean
  fileLayoutDual?: boolean
  fileLayoutExpanded?: boolean
  fileLocalDirectory?: string
  fileQueue?: FileQueue
  name: string
  target: Target
  phase: string
  reason: string
  retries: number
  recovery?: RecoveryNotice
  everOnline?: boolean
  onlineSince?: number
  jumpProfile?: Profile | null
  routeHops?: Profile[]
  routeIndex?: number
  autoRecovering?: boolean
  ping?: number
  remoteHints?: boolean
  predictInput?: boolean
  predictAuto?: boolean
  predicting?: boolean
  rolling?: boolean
  missed?: number
  activity?: number
  cols: number
  rows: number
  renderer?: string
  forward?: { local: number; host: string; port: number }
  tunnels?: TunnelInfo[]
  pendingTunnels?: TunnelRestore[]
  tunnelRecovery?: TunnelRecovery
  highlight?: boolean
  outputView?: boolean
  shellReady?: boolean
  nativeReady?: boolean
  recentCommands?: string[]
  lastResult?: string
  record: boolean
  history: string[]
}
export const uid = () => crypto.randomUUID()
export const useSessions = defineStore('sessions', {
  state: () => ({
    tabs: [] as Tab[],
    closedTabs: [] as Pick<Tab, 'target' | 'name' | 'color' | 'temporary'>[],
    activeId: '',
    profiles: [] as Profile[],
    presets: [] as Preset[],
    stats: {} as Record<string, Stat>,
  }),
  getters: {
    active: (s) => s.tabs.find((t) => t.tabId === s.activeId),
    liveCount: (s) => s.tabs.reduce((count, t) => count + Number(!t.dormant), 0),
  },
  actions: {
    async statistics(id?: string, failure?: string) {
      if (id && !this.profiles.some((p) => p.id === id)) return
      const rows = await invoke<Stat[]>('connection_stats', { id, failure })
      for (const r of rows ?? []) this.stats[r.id] = r
    },
    async templates(save?: Preset, remove?: string) {
      this.presets = (await invoke<Preset[]>('session_templates', { save, remove })) ?? []
    },
    async refresh() {
      this.profiles = (await invoke<Profile[]>('profiles')) ?? []
      // Reclassification takes effect immediately on the same login identity.
      // Never redirect an open connection to a new host, user or jump server.
      const current = new Map(this.profiles.map((p) => [p.id, p]))
      for (const tab of this.tabs) {
        if (tab.target.type !== 'ssh' || tab.temporary) continue
        const before = tab.target.profile
        const saved = current.get(before.id)
        if (saved && identity(before) === identity(saved) && saved.meta?.env !== before.meta?.env) {
          tab.target = { ...tab.target, profile: { ...before, meta: saved.meta } }
        }
      }
    },
    async arrange(changes: Change[]) {
      if (!changes.length) return
      const expected = changes.map((c) => c.before)
      const updates = changes.map((c) => ({ id: c.before.id, group: c.group, meta: c.meta }))
      await invoke('batch_profiles', { expected, action: { kind: 'arrange', updates } })
      await this.refresh()
    },
    async save(profile: Profile, expected?: Profile) {
      await invoke('save_profile', { profile, expected, newOnly: !expected })
      await this.refresh()
    },
    async remove(expected: Profile) {
      await invoke('remove_profile', { id: expected.id, expected })
      await this.refresh()
    },
    open(target: Target = { type: 'echo' }, name = '本地回显', dormant = false) {
      const tabId = uid()
      this.tabs.push({
        tabId,
        connectionId: uid(),
        retries: 0,
        record: false,
        history: [],
        target,
        temporary: target.type === 'ssh' && !this.profiles.some((p) => p.id === target.profile.id),
        name,
        dormant,
        phase: dormant ? 'offline' : 'connecting',
        reason: '',
        cols: 0,
        rows: 0,
      })
      this.activeId = tabId
    },
    reopen() {
      const last = this.closedTabs.pop()
      if (!last) return
      this.open(last.target, last.name, true)
      if (this.active) {
        this.active.color = last.color
        this.active.temporary = last.temporary
      }
    },
    close(tabId: string) {
      const i = this.tabs.findIndex((t) => t.tabId === tabId)
      if (i < 0) return
      const { name, color, target, temporary } = this.tabs[i]
      this.closedTabs.push({ name, color, target, temporary })
      if (this.closedTabs.length > 20) this.closedTabs.shift()
      this.tabs.splice(i, 1)
      if (this.activeId === tabId)
        this.activeId = this.tabs[Math.min(i, this.tabs.length - 1)]?.tabId ?? ''
    },
  },
})
