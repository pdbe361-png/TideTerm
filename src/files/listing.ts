import type { Entry } from './browser'
import { fileKind, type FileKind } from './fileKind'
import { uiText } from '../i18n'
export type FolderPrefs = { history: string[]; favorites: string[]; follow: boolean }

export const fileColumns = [
  { key: 'name', label: '名称', asc: 'name', desc: 'desc', width: 192, min: 96 },
  {
    key: 'modified',
    label: '修改时间',
    asc: 'modifiedAsc',
    desc: 'modified',
    width: 152,
    min: 100,
  },
  { key: 'type', label: '类型', asc: 'type', desc: 'typeDesc', width: 102, min: 58 },
  { key: 'size', label: '大小', asc: 'sizeAsc', desc: 'size', width: 82, min: 56 },
  {
    key: 'permissions',
    label: '权限',
    asc: 'permissions',
    desc: 'permissionsDesc',
    width: 106,
    min: 72,
  },
  { key: 'owner', label: '所有者', asc: 'owner', desc: 'ownerDesc', width: 92, min: 58 },
  { key: 'group', label: '分组', asc: 'group', desc: 'groupDesc', width: 92, min: 58 },
] as const
export type FileColumn = (typeof fileColumns)[number]
export type FileColumnKey = FileColumn['key']
export type FileSort = FileColumn['asc' | 'desc']
export type FileWidths = Partial<Record<FileColumnKey, number>>
export type FileView = {
  details: boolean
  sort: FileSort
  widths?: FileWidths
  columns?: FileColumnKey[]
  hiddenColumns?: FileColumnKey[]
}
const fileColumnKeys = fileColumns.map((column) => column.key)
export function orderedFileColumns(view: FileView) {
  const order = view.columns ?? fileColumnKeys
  return order.map((key) => fileColumns.find((column) => column.key === key)!).filter(Boolean)
}
export const maxFileColumnWidth = 960
export const clampFileColumnWidth = (column: FileColumn, width: number) =>
  Math.round(Math.max(column.min, Math.min(maxFileColumnWidth, width)))
export const defaultFileView = (): FileView => ({ details: true, sort: 'name' })
export function readFileView(raw: unknown): FileView {
  const next = defaultFileView()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return next
  const value = raw as Partial<FileView>
  if (typeof value.details === 'boolean') next.details = value.details
  if (fileColumns.some((col) => col.asc === value.sort || col.desc === value.sort))
    next.sort = value.sort!
  if (value.widths && typeof value.widths === 'object' && !Array.isArray(value.widths)) {
    const widths: FileWidths = {}
    for (const column of fileColumns) {
      const width = value.widths[column.key]
      if (
        typeof width === 'number' &&
        Number.isInteger(width) &&
        width >= column.min &&
        width <= maxFileColumnWidth
      )
        widths[column.key] = width
    }
    if (Object.keys(widths).length) next.widths = widths
  }
  if (
    Array.isArray(value.columns) &&
    value.columns.length === fileColumnKeys.length &&
    value.columns[0] === 'name' &&
    new Set(value.columns).size === fileColumnKeys.length &&
    value.columns.every((key) => fileColumnKeys.includes(key))
  )
    next.columns = value.columns.slice()
  if (Array.isArray(value.hiddenColumns)) {
    const hidden = [
      ...new Set(
        value.hiddenColumns.filter((key) => key !== 'name' && fileColumnKeys.includes(key)),
      ),
    ]
    if (hidden.length) next.hiddenColumns = hidden
  }
  return next
}
export function columnSort(current: FileSort, column: FileColumn): FileSort {
  return current === column.asc ? column.desc : column.asc
}

const typeLabels: Record<FileKind, string> = {
  folder: '目录',
  symlink: '符号链接',
  special: '特殊文件',
  file: '文件',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  json: 'JSON 文档',
  markdown: 'Markdown',
  python: 'Python',
  go: 'Go',
  rust: 'Rust',
  web: '网页',
  style: '样式文件',
  vue: '组件文件',
  code: '代码文件',
  config: '配置文件',
  lock: '依赖锁文件',
  shell: '脚本',
  package: '软件包',
  database: '数据库',
  image: '图片',
  archive: '压缩包',
  text: '文本文件',
  log: '日志文件',
  pdf: 'PDF 文档',
  spreadsheet: '表格',
  document: '文档',
  presentation: '演示文稿',
  audio: '音频',
  video: '视频',
  key: '密钥或证书',
  binary: '二进制文件',
}
export function fileTypeLabel(entry: Entry) {
  if (entry.symlink) return uiText('符号链接')
  const kind = fileKind(entry)
  if (kind === 'file') {
    const index = entry.name.lastIndexOf('.')
    const extension = index >= 0 ? entry.name.slice(index + 1) : ''
    if (/^[a-zA-Z0-9_-]{1,12}$/.test(extension))
      return extension.toUpperCase() + ' ' + uiText('文件')
  }
  return uiText(typeLabels[kind])
}
export const fileOwner = (entry: Entry) =>
  entry.owner || (entry.uid == null ? '' : String(entry.uid))
export const fileGroup = (entry: Entry) =>
  entry.group || (entry.gid == null ? '' : String(entry.gid))
export function fileTime(seconds?: number | null) {
  if (seconds == null || !Number.isFinite(seconds)) return '—'
  const date = new Date(seconds * 1000)
  if (!Number.isFinite(date.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}
export function filePermissions(entry: Entry) {
  if (entry.permissions == null)
    return entry.readonly == null ? '—' : uiText(entry.readonly ? '只读' : '可写')
  const mode = entry.permissions
  const prefix =
    (
      {
        0o040000: 'd',
        0o120000: 'l',
        0o020000: 'c',
        0o060000: 'b',
        0o010000: 'p',
        0o140000: 's',
      } as Record<number, string>
    )[mode & 0o170000] || '-'
  let text = prefix
  for (const [index, shift] of [6, 3, 0].entries()) {
    const bits = (mode >> shift) & 7
    const special = mode & [0o4000, 0o2000, 0o1000][index]
    const execute = special
      ? index === 2
        ? bits & 1
          ? 't'
          : 'T'
        : bits & 1
          ? 's'
          : 'S'
      : bits & 1
        ? 'x'
        : '-'
    text += (bits & 4 ? 'r' : '-') + (bits & 2 ? 'w' : '-') + execute
  }
  return text
}

function sortValue(entry: Entry, key: FileColumn['key']): string | number | undefined {
  switch (key) {
    case 'name':
      return entry.name
    case 'modified':
      return entry.modified ?? undefined
    case 'type':
      return fileTypeLabel(entry)
    case 'size':
      return entry.sizeKnown === false ? undefined : entry.size
    case 'permissions':
      return entry.permissions == null
        ? entry.readonly == null
          ? undefined
          : Number(!entry.readonly)
        : entry.permissions & 0o7777
    case 'owner':
      return fileOwner(entry) || undefined
    case 'group':
      return fileGroup(entry) || undefined
  }
}
const fileCollator = new Intl.Collator('zh-CN', { numeric: true })
function compare(a: string | number, b: string | number) {
  return typeof a === 'number' && typeof b === 'number'
    ? a - b
    : fileCollator.compare(String(a), String(b))
}
export function sorted(items: Entry[], query: string, order: FileSort, hidden: boolean) {
  const word = query.trim().toLowerCase()
  const column =
    fileColumns.find((col) => col.asc === order || col.desc === order) ?? fileColumns[0]
  const direction = order === column.desc ? -1 : 1
  return items
    .filter((e) => (hidden || !e.name.startsWith('.')) && e.name.toLowerCase().includes(word))
    .map((entry) => ({ entry, value: sortValue(entry, column.key) }))
    .sort((a, b) => {
      const dir = Number(b.entry.dir) - Number(a.entry.dir)
      if (dir) return dir
      const left = a.value,
        right = b.value
      const byName = () => fileCollator.compare(a.entry.name, b.entry.name)
      if (left === undefined || right === undefined)
        return Number(left === undefined) - Number(right === undefined) || byName()
      return direction * compare(left, right) || byName()
    })
    .map(({ entry }) => entry)
}
export function pushPath(history: string[], path: string) {
  return [path, ...history.filter((p) => p !== path)].slice(0, 20)
}
