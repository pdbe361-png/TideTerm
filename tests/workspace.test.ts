import { expect, it } from 'vitest'
import { changeWorkspace, defaultWorkspace, readWorkspace } from '../src/workspace/model'
import { quickProfiles } from '../src/sessions/catalog'
import type { Profile } from '../src/ipc'

it('T153 independent group and quick-section collapse preferences, including the ungrouped branch', () => {
  const a = changeWorkspace(defaultWorkspace(), { op: 'group', path: '云/北京', collapsed: true })
  const b = changeWorkspace(a, { op: 'group', path: '', collapsed: true })
  const c = changeWorkspace(b, { op: 'quick', section: 'recent', collapsed: true })
  expect(c.closedGroups).toEqual(['云/北京', ''])
  expect(c.closedQuick).toEqual(['recent'])
  expect(a.closedGroups).toEqual(['云/北京'])
  expect(
    changeWorkspace(c, { op: 'group', path: '云/北京', collapsed: false }).closedGroups,
  ).toEqual([''])
  expect(
    readWorkspace({
      closedGroups: ['', '', 42, 'bad\n'],
      closedQuick: ['recent', 'other'],
      sidebarWidth: 9000,
    }),
  ).toMatchObject({
    closedGroups: [''],
    closedQuick: ['recent'],
    sidebarWidth: 235,
  })
})
it('T153 quick lists use saved identity and successful login time, without changing group data', () => {
  const rows = Array.from(
    { length: 10 },
    (_, i) =>
      ({
        id: String(i),
        name: '节点' + i,
        group: '云/北京',
        meta: { pin: i === 2 || i === 9 },
      }) as Profile,
  )
  const before = JSON.stringify(rows)
  const stats = Object.fromEntries(rows.map((p, i) => [p.id, { recent: i }]))
  stats.deleted = { recent: 1000 }
  expect(quickProfiles(rows, stats).pinned.map((p) => p.id)).toEqual(['2', '9'])
  expect(quickProfiles(rows, stats).recent.map((p) => p.id)).toEqual([
    '9',
    '8',
    '7',
    '6',
    '5',
    '4',
    '3',
    '2',
  ])
  expect(JSON.stringify(rows)).toBe(before)
})
