import { invoke } from '@tauri-apps/api/core'
import { ref } from 'vue'
import type { Tab } from '../sessions/store'
import { commandLine, ownershipPosition } from './commandLine'
import { permitted } from './privacy'
import type { Entry } from './catalog'

export const choices = [
  {
    key: 'commands',
    title: '远端命令',
    description: '用 /bin/sh 只读检查 PATH 中的可执行文件名，不运行这些程序。',
  },
  {
    key: 'paths',
    title: '文件与目录',
    description: '通过 SFTP 按需读取单层目录名称。相对路径依赖当前提示符或主机匹配的工作目录。',
  },
  {
    key: 'containers',
    title: 'Docker 容器',
    description: '用 docker ps -a 查询容器名称和状态，按子命令筛选合适的目标。',
  },
  {
    key: 'services',
    title: 'systemd 服务',
    description: '用 systemctl list-units 查询已加载的系统服务名称和状态。',
  },
] as const
export type Source = (typeof choices)[number]['key']
export type Candidate = { name: string; kind: string }
export type Request = {
  source: Source
  folder?: string
  fragment: string
  prefix: string
  directory?: boolean
  mode?: string
}

const pathCommands = new Set(
  'cd ls cat head tail less more vim vi nano nvim du stat file wc grep cp mv mkdir rmdir touch find realpath readlink source chmod chown chgrp'.split(
    ' ',
  ),
)
function pathRequest(
  done: string[],
  fragment: string,
  prefix: string,
  cwd?: string,
): Request | undefined {
  const cmd = done[0]
  if (
    !pathCommands.has(cmd) ||
    fragment.startsWith('-') ||
    (!fragment && !['cd', 'ls', 'chmod', 'chown', 'chgrp'].includes(cmd))
  )
    return
  if (cmd === 'chmod') {
    const mode = done.slice(1).find((word) => !word.startsWith('-'))
    if (
      !mode ||
      !/^(?:[0-7]{3,4}|[ugoa]*[+=-][rwxXstugo]+(?:,[ugoa]*[+=-][rwxXstugo]+)*)$/.test(mode)
    )
      return
  }
  if (cmd === 'chown' || cmd === 'chgrp') {
    const position = ownershipPosition(done)
    if (position !== 'path' && position !== 'reference') return
  }
  if (done.some((v) => /[;&|$()<>\x60]/.test(v))) return
  // Accept plain or already escaped words. Quoted or expanding words stay with the shell.
  const unescaped = fragment.replace(/\\./gu, '')
  if (
    /[\\'"$<>*?!{}\[\]\x60]/.test(unescaped) ||
    (fragment.startsWith('~') && !fragment.startsWith('~/'))
  )
    return
  const end = fragment.lastIndexOf('/') + 1
  const typed = fragment.slice(0, end)
  const folderPart = typed.replace(/\\(.)/gu, '$1')
  let folder = folderPart
  if (!folder.startsWith('/') && !folder.startsWith('~/')) {
    if (!cwd) return
    folder = cwd.replace(/\/?$/u, '/') + folderPart.replace(/^(?:\.\/)+/, '')
  }
  if (
    !/^(?:~?\/)/.test(folder) ||
    folder.includes('//') ||
    folder.split('/').some((p) => p === '.' || p === '..') ||
    folder.length > 2048 ||
    /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(folder)
  )
    return
  return {
    source: 'paths',
    folder,
    prefix: prefix + typed,
    fragment: fragment.slice(end).replace(/\\(.)/gu, '$1'),
    directory: cmd === 'cd',
  }
}
function pathEntries(req: Request, rows: Candidate[], input: string, limit: number) {
  const found: Entry[] = []
  for (const { kind, name } of rows) {
    const dir = kind === 'dir'
    if ((req.directory && !dir) || (!dir && kind !== 'file') || !name.startsWith(req.fragment))
      continue
    if (
      name.includes('/') ||
      name === '.' ||
      name === '..' ||
      /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(name) ||
      (name.startsWith('.') && !req.fragment.startsWith('.')) ||
      (name.startsWith('-') && !req.prefix.endsWith('/'))
    )
      continue
    const rest = name
      .slice(req.fragment.length)
      .replace(/[^\p{L}\p{N}\p{M}_+.,@%:-]/gu, (c) => '\\' + c)
    const text = input + rest + (dir ? '/' : '')
    if (text !== input && permitted(text))
      found.push({
        text,
        source: dir ? '目录' : '文件',
        help: dir ? '远端目录 · SFTP' : '远端文件 · SFTP',
      })
    if (found.length >= limit) break
  }
  return found
}

const dockerModes = new Map<string, string>([
  ['exec', 'running'],
  ['attach', 'running'],
  ['top', 'running'],
  ['stop', 'running'],
  ['kill', 'running'],
  ['pause', 'running'],
  ['stats', 'running'],
  ['unpause', 'paused'],
  ['start', 'stopped'],
  ['logs', 'all'],
  ['inspect', 'all'],
  ['restart', 'all'],
  ['rm', 'all'],
  ['wait', 'all'],
  ['diff', 'all'],
  ['port', 'running'],
])
function dockerRequest(words: string[], fragment: string, prefix: string): Request | undefined {
  if (words[0] !== 'docker' || fragment.startsWith('-')) return
  const at = words[1] === 'container' ? 2 : 1
  const mode = dockerModes.get(words[at])
  if (!mode) return
  for (let i = at + 1; i < words.length; i++) {
    const value = words[i]
    if (
      [
        '--tail',
        '-n',
        '--since',
        '--until',
        '--time',
        '--signal',
        '--workdir',
        '-w',
        '--user',
        '-u',
      ].includes(value)
    ) {
      if (!words[++i]) return
    } else if (
      !/^(?:-[itdf]+|--(?:follow|interactive|tty|timestamps|details|no-stream|force|latest|detach)|--(?:tail|since|until|time)=\S+)$/.test(
        value,
      )
    )
      return
  }
  return { source: 'containers', fragment, prefix, mode }
}
function serviceRequest(done: string[], fragment: string, prefix: string): Request | undefined {
  const [program, ...rest] = done
  if (program === 'journalctl') {
    if (rest.slice(0, -1).some((opt) => !/^(?:--(?:system|no-pager|follow)|-[fxeb]+)$/.test(opt)))
      return
    if (!/^(?:--unit|-[fxeb]*u)$/.test(rest.at(-1) ?? '') || fragment.startsWith('-')) return
    return { source: 'services', prefix, fragment }
  }
  if (program !== 'systemctl' || fragment.startsWith('-')) return
  const verb = rest.filter(
    (w) => !['--system', '--no-pager', '--full', '--quiet', '-l', '-q'].includes(w),
  )
  if (
    verb.length !== 1 ||
    ![
      'status',
      'start',
      'stop',
      'restart',
      'reload',
      'enable',
      'disable',
      'show',
      'cat',
      'is-active',
      'is-enabled',
      'try-restart',
      'reload-or-restart',
    ].includes(verb[0])
  )
    return
  return { source: 'services', fragment, prefix }
}
export function requestFor(input: string, cwd?: string): Request | undefined {
  if (!permitted(input)) return
  const line = commandLine(input)
  if (!line) return
  const { fragment, prefix, done } = line
  if (!done.length && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(fragment))
    return { source: 'commands', fragment, prefix }
  if (done[0] === 'systemctl' || done[0] === 'journalctl')
    return serviceRequest(done, fragment, prefix)
  if (done[0] === 'docker') return dockerRequest(done, fragment, prefix)
  return pathRequest(done, fragment, prefix, cwd)
}
export function renderCandidates(
  req: Request,
  rows: Candidate[],
  input: string,
  limit: number,
): Entry[] {
  if (req.source === 'paths') return pathEntries(req, rows, input, limit)
  const found: Entry[] = []
  for (const row of rows) {
    if (!row.name.startsWith(req.fragment)) continue
    let text = req.prefix + row.name,
      source = '远程',
      help = '当前主机可执行命令'
    if (req.source === 'containers') {
      if (req.mode !== 'all' && row.kind !== req.mode) continue
      source = '容器'
      help =
        (
          {
            running: '运行中',
            paused: '已暂停',
            stopped: '已停止',
            changing: '状态变化中',
          } as Record<string, string>
        )[row.kind] ?? 'Docker'
    }
    if (req.source === 'services') {
      source = '服务'
      help =
        (
          {
            active: '已激活',
            inactive: '未激活',
            failed: '失败',
            changing: '状态变化中',
          } as Record<string, string>
        )[row.kind] ?? 'systemd'
    }
    if (!text.startsWith(input) || text === input || !permitted(text)) continue
    found.push({ text, source, help })
    if (found.length >= limit) break
  }
  return found
}
type Cache = { rows: Candidate[]; expiry: number }
export function createRemoteHints(tab: Tab) {
  const id = { tabId: tab.tabId, connectionId: tab.connectionId }
  const granted = ref<Source[]>([]),
    status = ref('')
  let version = 0,
    key = '',
    stamp = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let pending: Promise<void> | undefined
  const cache = new Map<string, Cache>()
  function cancel() {
    stamp++
    clearTimeout(timer)
  }
  function reset() {
    cancel()
    version++
    key = ''
    status.value = ''
    granted.value = []
    cache.clear()
    tab.remoteHints = false
  }
  async function configure(sources: Source[]) {
    reset()
    const generation = version
    const next = await invoke<string>('allow_hints', { id, sources })
    if (generation !== version || tab.phase !== 'online' || id.connectionId !== tab.connectionId)
      return
    key = next
    granted.value = [...sources]
    tab.remoteHints = !!next
  }
  function complete(
    input: string,
    cwd: string | undefined,
    limit: number,
    show: (rows: Entry[]) => void,
  ) {
    cancel()
    if (
      !key ||
      tab.phase !== 'online' ||
      tab.target.type !== 'ssh' ||
      id.connectionId !== tab.connectionId
    )
      return
    const req = requestFor(input, cwd)
    if (!req || !granted.value.includes(req.source)) return
    const turn = stamp,
      session = key
    const cacheKey = req.source + '|' + (req.folder ?? '')
    function deliver() {
      const cached = cache.get(cacheKey)
      if (!cached || cached.expiry <= Date.now()) return false
      if (
        turn === stamp &&
        id.connectionId === tab.connectionId &&
        tab.phase === 'online' &&
        cached.rows.length
      )
        show(renderCandidates(req!, cached.rows, input, limit))
      return true
    }
    if (deliver()) return
    timer = setTimeout(async () => {
      // Wait for one active lookup, then only the latest request may proceed.
      if (pending) await pending
      if (
        turn !== stamp ||
        key !== session ||
        tab.phase !== 'online' ||
        id.connectionId !== tab.connectionId ||
        deliver()
      )
        return
      const query = async () => {
        if (cache.size >= 8) cache.delete(cache.keys().next().value!)
        try {
          const rows = await invoke<Candidate[]>('read_hints', {
            id,
            key: session,
            source: req.source,
            folder: req.folder,
          })
          if (key !== session) return
          cache.set(cacheKey, {
            rows,
            expiry: Date.now() + (req.source === 'commands' ? 60000 : 12000),
          })
          status.value = ''
        } catch {
          if (key !== session) return
          status.value = '上次查询不可用，已保留本地提示。可检查远端权限后重新应用。'
          cache.set(cacheKey, { rows: [], expiry: Date.now() + 5000 })
        }
      }
      pending = query()
      await pending
      pending = undefined
      if (turn === stamp && key === session) deliver()
    }, 180)
  }
  return { configure, complete, granted, cancel, reset, status }
}
