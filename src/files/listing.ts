import type { Entry } from './browser'
export type FolderPrefs = { history: string[]; favorites: string[]; follow: boolean }
export function sorted(items: Entry[], query: string, order: string, hidden: boolean) {
  const word = query.trim().toLowerCase()
  return items
    .filter((e) => (hidden || !e.name.startsWith('.')) && e.name.toLowerCase().includes(word))
    .sort((a, b) => {
      const dir = Number(b.dir) - Number(a.dir)
      const byName = a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
      return dir || (order === 'size' ? b.size - a.size : order === 'desc' ? -byName : 0) || byName
    })
}
export function pushPath(history: string[], path: string) {
  return [path, ...history.filter((p) => p !== path)].slice(0, 20)
}
