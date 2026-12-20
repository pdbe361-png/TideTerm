import { expect, it } from 'vitest'
import {
  fileColumns,
  clampFileColumnWidth,
  columnSort,
  fileGroup,
  fileOwner,
  filePermissions,
  fileTime,
  fileTypeLabel,
  readFileView,
  sorted,
} from '../src/files/listing'
import type { Entry } from '../src/files/browser'
import { changeWorkspace, defaultWorkspace } from '../src/workspace/model'
const entry = (name: string, values: Partial<Entry> = {}): Entry => ({
  name,
  dir: false,
  size: 0,
  special: false,
  ...values,
})
const rows = [
  entry('new.json', { modified: 30, permissions: 0o100600, uid: 10, gid: 21, size: 30 }),
  entry('old.js', { modified: 10, permissions: 0o100755, owner: 'app', group: 'web', size: 90 }),
  entry('unknown.ext', { sizeKnown: false }),
  entry('folder', { dir: true, modified: 20, permissions: 0o040755 }),
]
const names = (order: Parameters<typeof sorted>[2]) =>
  sorted(rows, '', order, true).map((row) => row.name)
it('T219 sorts detailed columns in either direction with missing fields last and directories first', () => {
  expect(names('modified')).toEqual(['folder', 'new.json', 'old.js', 'unknown.ext'])
  expect(names('modifiedAsc')).toEqual(['folder', 'old.js', 'new.json', 'unknown.ext'])
  expect(names('size')).toEqual(['folder', 'old.js', 'new.json', 'unknown.ext'])
  expect(names('permissions')).toEqual(['folder', 'new.json', 'old.js', 'unknown.ext'])
  expect(names('owner')).toEqual(['folder', 'new.json', 'old.js', 'unknown.ext'])
  expect(names('groupDesc')).toEqual(['folder', 'old.js', 'new.json', 'unknown.ext'])
  expect(columnSort('modifiedAsc', fileColumns[1])).toBe('modified')
  expect(sorted(rows, 'json', 'type', true).map((row) => row.name)).toEqual(['new.json'])
  expect(fileTypeLabel(rows[0])).toBe('JSON 文档')
  expect(fileTypeLabel(rows[2])).toBe('EXT 文件')
})
it('T219 shows POSIX types and permissions, special flags, local read-only and server names or IDs', () => {
  expect(filePermissions(rows[1])).toBe('-rwxr-xr-x')
  expect(filePermissions(entry('link', { symlink: true, permissions: 0o120777 }))).toBe(
    'lrwxrwxrwx',
  )
  expect(filePermissions(entry('folder', { dir: true, permissions: 0o041770 }))).toBe('drwxrwx--T')
  expect(filePermissions(entry('file', { permissions: 0o104755 }))).toBe('-rwsr-xr-x')
  expect(filePermissions(entry('local', { readonly: true }))).toBe('只读')
  expect(fileTime(null)).toBe('—')
  expect(fileTime(1700000000)).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
  expect(fileOwner(rows[0])).toBe('10')
  expect(fileGroup(rows[1])).toBe('web')
  expect(readFileView({ details: false, sort: 'groupDesc' })).toEqual({
    details: false,
    sort: 'groupDesc',
  })
})

it('T225 file column widths validate and update independently of sorting and each side', () => {
  expect(clampFileColumnWidth(fileColumns[0], 10)).toBe(96)
  expect(clampFileColumnWidth(fileColumns[1], 1200)).toBe(960)
  expect(
    readFileView({ widths: { name: 138, modified: 110, group: 0, type: 'wide', other: 100 } }),
  ).toEqual({
    details: true,
    sort: 'name',
    widths: { name: 138, modified: 110 },
  })
  let layout = defaultWorkspace()
  layout = changeWorkspace(layout, { op: 'fileWidth', local: false, column: 'name', width: 140 })
  layout = changeWorkspace(layout, {
    op: 'fileWidth',
    local: false,
    column: 'modified',
    width: 128,
  })
  layout = changeWorkspace(layout, { op: 'fileWidth', local: true, column: 'name', width: 200 })
  layout = changeWorkspace(layout, { op: 'fileView', local: false, sort: 'size' })
  expect(layout.filesRemoteView).toEqual({
    details: true,
    sort: 'size',
    widths: { name: 140, modified: 128 },
  })
  expect(layout.filesLocalView.widths).toEqual({ name: 200 })
  layout = changeWorkspace(layout, { op: 'fileWidth', local: false, column: 'name', width: null })
  expect(layout.filesRemoteView.widths).toEqual({ modified: 128 })
  layout = changeWorkspace(layout, { op: 'fileWidth', local: true, column: null, width: null })
  expect(layout.filesLocalView.widths).toBeUndefined()
  expect(layout.filesRemoteView.widths).toEqual({ modified: 128 })
})
