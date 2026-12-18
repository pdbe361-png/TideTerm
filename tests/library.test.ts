import { it, expect } from 'vitest'
import { compare, tree, findProfile, details, expired } from '../src/sessions/catalog'
import type { Profile } from '../src/ipc'
const p = (id: string, group = '云/北京/主机'): Profile => ({
  id,
  name: '节点' + id,
  group,
  port: 22,
  host: 'node.invalid',
  user: 'tester',
  auth: 'password',
  remember: true,
  favorite: false,
  keyPath: '',
  blocked: false,
})
it('T86 hierarchy, ranked profiles, metadata and search preserve the original objects', () => {
  const a = p('a'),
    b = p('b'),
    c = p('c'),
    d = p('d', ''),
    e = p('e', '云')
  b.meta = {
    ...details(),
    env: '生产',
    pin: true,
    note: '对账',
    owner: '王',
    tags: 'DB',
    expires: '2020-01-01',
  }
  c.favorite = true
  const rows = [a, b, c, d, e],
    s = JSON.stringify(rows)
  const root = tree(rows)
  expect(root.map((g) => g.count)).toEqual([4, 1])
  expect(root[0].children[0].children[0].items.map((v) => v.id)).toEqual(['b', 'c', 'a'])
  expect(root[1].label).toBe('未分组')
  expect(compare(c, a)).toBeLessThan(0)
  expect(expired(b)).toBe(true)
  expect(findProfile(b, '生产 北京 对账 王 db 2020')).toBe(true)
  expect(findProfile(a, '生产')).toBe(false)
  expect(JSON.stringify(rows)).toBe(s)
})
import { dropped, moveGroup } from '../src/sessions/catalog'
it('T87 reorder does not edit endpoint or mutate tree, group moves preserve descendants', () => {
  const a = p('a'),
    b = p('b'),
    c = p('c', 'test')
  const rows = [a, b, c]
  expect(dropped(rows, b.id, a.group, a.id).map((x) => x.before.id)).toEqual(['b', 'a'])
  expect(dropped(rows, c.id, a.group, a.id, true).map((x) => x.before.id)).toEqual(['a', 'c', 'b'])
  expect(c.group).toBe('test')
  expect(moveGroup('云/北京/甲', '云', '备份')).toBe('备份/北京/甲')
  expect(moveGroup('云/北京/甲', '云', '')).toBe('北京/甲')
  c.favorite = true
  expect(() => dropped(rows, a.id, c.group, c.id)).toThrow()
})
import { duplicates, accounts, copyProfile } from '../src/sessions/catalog'
it('T88 duplicate host case, identity, clean copy and alternative users', () => {
  const a = { ...p('a'), keyPath: 'fixture', auth: 'key' as const }
  const b = copyProfile(a, 'b')
  expect(b.keyPath).toBe('')
  expect(b.remember).toBe(false)
  const c = copyProfile(a, 'c', true)
  expect(c.user).toBe('')
  c.user = 'alternate'
  const rows = [a, { ...b, host: 'NODE.INVALID' }, c, { ...c, id: 'd', jumpId: 'gateway' }]
  expect([...duplicates(rows)]).toEqual(['a', 'b'])
  expect(accounts(a, rows)).toEqual([c])
  expect(a.remember).toBe(true)
})
import { inherited, presetPatch } from '../src/sessions/catalog'
it('T90 nearest group default respects path boundaries and individual overrides', () => {
  const a = {
    id: 'a',
    name: '默认',
    group: '云',
    user: 'demo',
    port: 2201,
    env: '测试',
    owner: '负责',
    tags: 'DB',
  }
  const b = { ...a, id: 'b', group: '云/北京', env: '生产' }
  expect(inherited([a, b], '云/北京/db')).toBe(b)
  expect(inherited([a, b], '云/北京西')).toBe(a)
  expect(inherited([a, b], '云主机')).toBeUndefined()
  const current = p('a')
  current.meta = { ...details(), env: '开发' }
  expect(presetPatch(current, b, false).meta.env).toBe('开发')
  expect(presetPatch(current, b, true).meta.env).toBe('生产')
  expect(current.meta.env).toBe('开发')
})
import { candidates, closePlan } from '../src/sessions/tabs'
import type { Tab } from '../src/sessions/store'
it('T94 bulk close ignores protected, pinned and busy tabs and invalidates a stale generation', () => {
  const tabs = [
    {},
    {},
    { pinned: true },
    { protected: true },
    { transfer: 'up' },
    { forward: {} },
    { lastResult: '运行中' },
    { fileQueue: { rows: [{ status: 'paused' }] } },
    { phase: 'verifying' },
  ].map(
    (extra, i) => ({ tabId: String(i), connectionId: 'c' + i, phase: 'online', ...extra }) as Tab,
  )
  expect(candidates(tabs, '0')).toEqual([tabs[1]])
  const plan = closePlan(tabs, '0')
  tabs[1].connectionId = 'different'
  expect(closePlan(tabs, '0')).not.toEqual(plan)
})
