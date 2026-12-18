import { commandLine } from './commandLine'
import { permitted } from './privacy'
import type { Entry } from './catalog'

// Options may be reused for the same command. Only known resource positions
// are allowed to contribute values. Never split quoted values into suggestions.
const families = new Set(['docker', 'git', 'kubectl', 'systemctl', 'podman', 'npm'])
const resources = new Set([
  'docker logs',
  'docker inspect',
  'docker compose logs',
  'systemctl status',
  'kubectl logs',
  'kubectl describe',
  'cd',
  'ls',
  'tail',
  'cat',
  'less',
  'du',
])
const values = new Set([
  '-u',
  '--unit',
  '-n',
  '--namespace',
  '-f',
  '--file',
  '--tail',
  '--since',
  '--until',
  '--format',
  '--filter',
  '--context',
  '--name',
  '-C',
])
function split(args: string[]) {
  const n = args[0] === 'docker' && args[1] === 'compose' ? 3 : families.has(args[0]) ? 2 : 1
  if (args.length < n || args.slice(0, n).some((a) => !/^[\w.-]+$/.test(a))) return
  return { base: args.slice(0, n).join(' '), rest: args.slice(n) }
}
function takesValue(base: string, flag: string) {
  return values.has(flag) && (flag !== '-f' || ['docker compose', 'kubectl apply'].includes(base))
}
function position(base: string, done: string[]) {
  const last = done.at(-1)
  if (last && takesValue(base, last)) {
    if (
      (base === 'journalctl' && ['-u', '--unit'].includes(last)) ||
      (base.startsWith('kubectl ') && ['-n', '--namespace'].includes(last))
    )
      return last
    return ''
  }
  return resources.has(base) ? 'resource' : ''
}
// History entries are usually immutable. Guard the text too for in-place edits.
const parsed = new WeakMap<Entry, { text: string; base: string; rest: string[] }>()
function previousCommand(item: Entry) {
  if (item.source !== '历史') return
  const cached = parsed.get(item)
  if (cached && cached.text === item.text) return cached
  if (!permitted(item.text) || /[;&|<>\x60$]/.test(item.text)) return
  const args = commandLine(item.text + ' ')
  const old = args && split(args.done)
  if (!old) return
  const value = { text: item.text, ...old }
  parsed.set(item, value)
  return value
}
export function historyOptions(text: string, entries: Entry[]): Entry[] {
  const current = commandLine(text)
  if (!current) return []
  const match = split(current.done)
  if (!match || match.rest.includes('--')) return []
  const { base, rest } = match
  const role = position(base, rest)
  const result = new Map<string, Entry>()
  for (const item of entries) {
    const old = previousCommand(item)
    if (!old || old.base !== base) continue
    const seen = new Set<string>()
    for (const [i, arg] of old.rest.entries()) {
      if (arg === '--') break
      if (!arg.startsWith(current.fragment) || seen.has(arg) || rest.includes(arg)) continue
      const flag = /^--?[a-zA-Z][\w-]{0,35}$/.test(arg)
      if (flag && takesValue(base, rest.at(-1) || '')) continue
      if (
        !flag &&
        (!role ||
          !/^[\p{L}\p{N}_./~][\p{L}\p{N}_.:/~-]{0,119}$/u.test(arg) ||
          role !== position(base, old.rest.slice(0, i)))
      )
        continue
      seen.add(arg)
      const full = current.prefix + arg + (flag ? ' ' : '')
      if (!permitted(full)) continue
      const entry = result.get(full) ?? {
        text: full,
        help: base + ' · 常用' + (flag ? '选项' : '参数'),
        source: '历史参数',
      }
      entry.count = (entry.count ?? 0) + (item.count ?? 1)
      entry.last = Math.max(entry.last ?? 0, item.last ?? 0)
      result.set(full, entry)
    }
  }
  return [...result.values()].sort((a, b) => b.count! - a.count!)
}
