import { expect, it } from 'vitest'
import {
  fileColumns,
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
