import { reactive } from 'vue'
import { invoke } from '@tauri-apps/api/core'
import type { Id } from '../ipc'

export type Entry = {
  name: string
  dir: boolean
  size: number
  special: boolean
  sizeKnown?: boolean
  modified?: number | null
  permissions?: number | null
  uid?: number | null
  gid?: number | null
  owner?: string | null
  group?: string | null
  symlink?: boolean
  readonly?: boolean | null
}
export type Listing = { path: string; parent: string | null; items: Entry[] }
export const empty = (): Listing => ({ path: '', parent: null, items: [] })
export const fmt = (size: number) => {
  if (size < 1024) return size + ' B'
  const n = Math.min(4, Math.floor(Math.log2(size) / 10))
  return (size / 1024 ** n).toFixed(1) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][n]
}
export function useDirectory(id?: Id) {
  const state = reactive({
    listing: empty(),
    path: '',
    busy: false,
    error: '',
    checked: [] as string[],
  })
  async function load(path: string) {
    if (!path || state.busy) return
    state.busy = true
    state.error = ''
    try {
      const listing = await invoke<Listing>(id ? 'ls_remote' : 'ls_local', { id, path })
      const allowed = new Set(listing.items.filter((e) => !e.special).map((e) => e.name))
      state.checked =
        listing.path === state.listing.path ? state.checked.filter((s) => allowed.has(s)) : []
      state.listing = listing
    } catch {
      state.error = id
        ? '无法打开远程目录，请检查路径和权限。'
        : '无法打开本地目录，请选择可读取的普通目录。'
    } finally {
      state.path = state.listing.path
      state.busy = false
    }
  }
  function child(name: string) {
    const base = state.listing.path
    return id
      ? base.replace(/\/$/, '') + '/' + name
      : base.replace(/[\\/]$/, '') + (base.includes('\\') ? '\\' : '/') + name
  }
  return { state, load, child }
}
export type Directory = ReturnType<typeof useDirectory>
