import { defineStore } from 'pinia'
import { invoke } from '@tauri-apps/api/core'
import type { Profile } from '../ipc'
import { pluginHints } from '../terminal/journal'
import { permitted } from '../terminal/privacy'
export type Project = { kind: 'project'; members: string[] }
export type Script = { kind: 'script'; body: string }
import type { Layout } from './layout'
export type Rule = { contains: string; level: '错误' | '警告' | '成功' }
export type PluginCompletion = { text: string; help: string }
export type PluginTool = { name: string; command: string; help: string }
export type Plugin = {
  kind: 'plugin'
  enabled: boolean
  rules: Rule[]
  version?: string
  completions?: PluginCompletion[]
  tools?: PluginTool[]
}
export type Detail = Project | Script | Layout | Plugin
export type Item<T extends Detail = Detail> = { id: string; name: string; rev: number; detail: T }
export const endpoint = (p: Profile) =>
  (p.meta?.env ? '【' + p.meta.env + '】' : '') + p.user + '@' + p.host + ':' + p.port
export const message = (e: unknown) =>
  e === 'stale'
    ? '数据已变化，请重新打开后再操作。'
    : e === 'invalid'
      ? '内容不符合要求，请检查后重试。'
      : '操作未完成，请检查本地存储。'
export const useOps = defineStore('organizer', {
  state: () => ({ items: [] as Item[], projectId: '', startup: '' }),
  getters: {
    plugins: (s) => s.items.filter((v): v is Item<Plugin> => v.detail.kind === 'plugin'),
    projects: (s) => s.items.filter((v): v is Item<Project> => v.detail.kind === 'project'),
    project(): Item<Project> | undefined {
      return this.projects.find((i) => i.id === this.projectId)
    },
  },
  actions: {
    async readStartup() {
      this.startup = (await invoke<string>('startup_workspace', { select: null })) ?? ''
    },
    async setStartup(select: string) {
      this.startup = await invoke<string>('startup_workspace', { select })
    },
    async refresh() {
      this.items = (await invoke<Item[]>('ops_list')) ?? []
      pluginHints.value = this.plugins
        .filter((p) => p.detail.enabled)
        .flatMap((p) =>
          (p.detail.completions ?? [])
            .filter((c) => permitted(c.text))
            .map((c) => ({ text: c.text, help: c.help, source: '插件', category: p.name })),
        )
        .slice(0, 256)
      if (!this.project) this.projectId = ''
    },
    async put(item: Item) {
      await invoke('ops_put', { item })
      await this.refresh()
    },
    async remove({ id, rev }: Item) {
      await invoke('ops_delete', { id, rev })
      await this.refresh()
    },
  },
})
