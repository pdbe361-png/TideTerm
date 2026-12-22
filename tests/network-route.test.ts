import { expect, it } from 'vitest'
import { profileBlocked, type Profile } from '../src/ipc'
import { identity } from '../src/sessions/catalog'
import { resolveHops, maxHops } from '../src/sessions/route'
import { mergeRestores } from '../src/terminal/tunnelModel'

function profile(id: string, jumpId = ''): Profile {
  return {
    id,
    jumpId,
    name: id,
    host: 'fixture.invalid',
    port: 22,
    user: 'test',
    auth: 'password',
    group: '',
    remember: false,
    blocked: false,
    favorite: false,
    keyPath: '',
  }
}
it('T271 resolves ordered upstream profiles and excludes cycles and oversized routes', () => {
  const rows = [profile('outer'), profile('middle', 'outer'), profile('target', 'middle')]
  expect(resolveHops(rows[2]!, rows)?.map((p) => p.id)).toEqual(['outer', 'middle'])
  expect(resolveHops({ ...rows[0]!, jumpId: 'target' }, rows)).toBeUndefined()
  expect(resolveHops(rows[2]!, rows.slice(1))).toBeUndefined()
  const long = Array.from({ length: maxHops + 2 }, (_, i) =>
    profile(String(i), i ? String(i - 1) : ''),
  )
  expect(resolveHops(long[maxHops]!, long)).toHaveLength(maxHops)
  expect(resolveHops(long[maxHops + 1]!, long)).toBeUndefined()
})
it('T272 legacy guard allows a configured proxy only in the current client and route identity changes', () => {
  const p = profile('target')
  const proxy = {
    ...p,
    blocked: true,
    proxy: {
      kind: 'socks5' as const,
      host: 'proxy.invalid',
      port: 1080,
      user: 'fixture',
      remember: false,
      blocked: false,
    },
  }
  expect(profileBlocked(proxy)).toBe(false)
  expect(identity(p)).not.toBe(identity(proxy))
  expect(identity(proxy)).toBe(identity({ ...proxy, proxy: { ...proxy.proxy, remember: true } }))
  expect(resolveHops(profile('next', 'target'), [proxy])).toEqual([proxy])
  expect(
    resolveHops(profile('next', 'target'), [
      { ...proxy, proxy: { ...proxy.proxy, blocked: true } },
    ]),
  ).toBeUndefined()
})
it('T274 merges unfinished recovery intents with the latest native connection snapshot', () => {
  const previous = { template: { id: 'fixture-a', rev: 1 }, route: 'stamp', port: 12 }
  const next = { ...previous, template: { ...previous.template, rev: 2 }, port: 13 }
  const other = { template: { id: 'fixture-b', rev: 1 }, route: 'other-stamp', port: 15 }
  expect(mergeRestores([previous, other], [next])).toEqual([next, other])
})
