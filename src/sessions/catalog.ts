import { proxyKey } from '../ipc'
import type { Metadata, Profile } from '../ipc'
export const environments = ['生产', '测试', '开发']
export const details = (p?: Profile): Metadata => ({
  tags: '',
  owner: '',
  note: '',
  expires: '',
  env: '',
  pin: false,
  ...p?.meta,
})
export function findProfile(p: Profile, q: string) {
  const m = p.meta
  const text = [
    p.name,
    p.group || '未分组',
    p.host,
    p.port,
    p.user,
    m?.note,
    m?.owner,
    m?.tags,
    m?.env,
    m?.expires,
  ]
    .join(' ')
    .toLowerCase()
  return q
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((part) => text.includes(part))
}
export const tier = (p: Profile) => (p.meta?.pin ? 2 : p.favorite ? 1 : 0)
export function compare(a: Profile, b: Profile) {
  return (
    tier(b) - tier(a) ||
    (a.meta?.rank ?? 1e9) - (b.meta?.rank ?? 1e9) ||
    a.name.localeCompare(b.name)
  )
}
export function quickProfiles(rows: Profile[], stats: Record<string, { recent: number }>) {
  return {
    pinned: rows.filter((p) => p.meta?.pin).sort(compare),
    recent: rows
      .filter((p) => (stats[p.id]?.recent ?? 0) > 0)
      .sort((a, b) => (stats[b.id]?.recent ?? 0) - (stats[a.id]?.recent ?? 0) || compare(a, b))
      .slice(0, 8),
  }
}
export type Branch = {
  label: string
  path: string
  children: Branch[]
  items: Profile[]
  count: number
}
export function tree(profiles: Profile[]) {
  const roots: Branch[] = []
  const index = new Map<string, Branch>()
  for (const p of profiles) {
    // Preserve imported paths as stored, including nonstandard separators.
    const parts = p.group.split('/')
    const path = parts.length > 12 || parts.some((s) => !s) ? [p.group] : parts
    let children = roots
    let key = ''
    for (const name of path) {
      key = key ? key + '/' + name : name
      let node = index.get(key)
      if (!node) {
        node = { label: name || '未分组', path: key, children: [], count: 0, items: [] }
        index.set(key, node)
        children.push(node)
      }
      node.count++
      children = node.children
    }
    index.get(key)!.items.push(p)
  }
  for (const g of index.values()) g.items.sort(compare)
  return roots
}
export function visibleTreeOrder(
  nodes: Branch[],
  collapsed: readonly string[],
  forceOpen: boolean,
) {
  const order: string[] = []
  function visit(branch: Branch) {
    if (!forceOpen && collapsed.includes(branch.path)) return
    for (const child of branch.children) visit(child)
    for (const profile of branch.items) order.push(profile.id)
  }
  for (const node of nodes) visit(node)
  return order
}
export const expired = (p: Profile) =>
  !!p.meta?.expires && new Date(p.meta.expires + 'T23:59:59').getTime() < Date.now()
export type Change = { before: Profile; group: string; meta: Metadata }
export function dropped(
  rows: Profile[],
  source: string,
  group: string,
  target = '',
  after = false,
): Change[] {
  const p = rows.find((x) => x.id === source)
  if (!p || target === source) return []
  const next = rows
    .filter((x) => x.group === group && x.id !== source && tier(x) === tier(p))
    .sort(compare)
  const i = next.findIndex((x) => x.id === target)
  if (target && i < 0) throw Error('请在同一置顶或收藏层级中排序，也可拖到组名上移动')
  next.splice(i < 0 ? next.length : i + Number(after), 0, p)
  return next.flatMap((before, rank) =>
    before.group === group && before.meta?.rank === rank
      ? []
      : [{ before, group, meta: { ...details(before), rank } }],
  )
}
export function moveGroup(group: string, from: string, to: string) {
  return from && group.startsWith(from + '/')
    ? [to, group.slice(from.length + 1)].filter(Boolean).join('/')
    : to
}
export function changed(before: Profile, group: string, patch: Partial<Metadata>): Change {
  const meta = { ...details(before), ...patch }
  if (before.group !== group) delete meta.rank
  return { before, group, meta }
}
export const identity = (p: Profile) => {
  const login = [
    p.host.trim().toLowerCase(),
    p.port,
    p.user.trim(),
    p.jumpId || '',
    ...(p.proxy ? [proxyKey(p)] : []),
  ]
  return JSON.stringify(login)
}
export function duplicates(rows: Profile[]) {
  const counts = new Map<string, number>()
  for (const p of rows) counts.set(identity(p), (counts.get(identity(p)) || 0) + 1)
  return new Set(rows.filter((p) => counts.get(identity(p))! > 1).map((p) => p.id))
}
export function copyProfile(p: Profile, id: string, other = false): Profile {
  const meta = details(p)
  delete meta.rank
  meta.pin = false
  return {
    ...p,
    id,
    meta,
    name: p.name + (other ? ' · 新账号' : ' · 副本'),
    user: other ? '' : p.user,
    remember: false,
    ...(p.proxy ? { proxy: { ...p.proxy, remember: false } } : {}),
    keyPath: '',
    favorite: false,
  }
}
export function accounts(p: Profile, rows: Profile[]) {
  return rows.filter(
    (r) =>
      r.id !== p.id &&
      r.host.toLowerCase() === p.host.toLowerCase() &&
      r.port === p.port &&
      r.user !== p.user &&
      (r.jumpId || '') === (p.jumpId || '') &&
      JSON.stringify(proxyKey(r)) === JSON.stringify(proxyKey(p)),
  )
}
export type Preset = {
  id: string
  name: string
  group: string
  port: number
  user: string
  env: string
  owner: string
  tags: string
}
export function inherited(list: Preset[], group: string) {
  return list
    .filter((v) => v.group && (group === v.group || group.startsWith(v.group + '/')))
    .sort((a, b) => b.group.length - a.group.length)[0]
}
export function presetPatch(p: Profile, t: Preset, replace: boolean) {
  const m = details(p)
  for (const field of ['tags', 'env', 'owner'] as const)
    if (t[field] && (replace || !m[field])) m[field] = t[field]
  return changed(p, p.group, m)
}
