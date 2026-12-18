import { expect, it } from 'vitest'
import {
  tabLatency,
  tabPreviewInfo,
  requiresCloseGuard,
  orderTab,
  adjacentTab,
} from '../src/sessions/tabs'
import type { Tab } from '../src/sessions/store'
it('T154 preview contains only presentation fields and stops showing stale offline latency', () => {
  const t = {
    tabId: 'a',
    connectionId: 'c',
    name: '测试',
    phase: 'online',
    ping: 417.56,
    rows: 25,
    cols: 100,
    history: ['secret-command'],
    target: {
      type: 'ssh',
      profile: {
        host: 'private.host',
        user: 'secret-user',
        keyPath: 'secret-key',
        meta: { env: '测试' },
      },
    },
  } as Tab
  const info = tabPreviewInfo(t)
  expect(info.latency).toBe('418 ms')
  expect(JSON.stringify(info)).not.toMatch(/private.host|secret-user|secret-key|secret-command/)
  expect(tabLatency({ ...t, phase: 'offline' })).toBe('')
  expect(tabLatency({ ...t, missed: 1 })).toBe('心跳超时')
  expect(tabLatency({ ...t, dormant: true })).toBe('')
  expect(requiresCloseGuard(t, 'a', false)).toBe(true)
  const echo = { ...t, target: { type: 'echo' } } as Tab
  expect(requiresCloseGuard(echo, 'a', false)).toBe(false)
  expect(requiresCloseGuard(echo, 'b', true)).toBe(true)
  expect(requiresCloseGuard({ ...echo, pinned: true }, 'a', false)).toBe(true)
})
it('T154 R2 skips ordinary single-tab confirmation only when explicitly disabled', () => {
  const ssh = { tabId: 'a', phase: 'online', target: { type: 'ssh' } } as Tab
  const echo = { ...ssh, tabId: 'b', target: { type: 'echo' } } as Tab
  expect(requiresCloseGuard(ssh, 'a', false, false)).toBe(false)
  expect(requiresCloseGuard(ssh, 'b', true, false)).toBe(false)
  expect(requiresCloseGuard(echo, 'a', true, false)).toBe(false)
  expect(requiresCloseGuard(ssh, 'b', true, true)).toBe(true)
  for (const risk of [
    { pinned: true },
    { protected: true },
    { transfer: 'upload' },
    { forward: { local: 2222 } },
    { lastResult: '运行中' },
    { fileQueue: { rows: [{ status: 'paused' }] } },
  ]) {
    expect(requiresCloseGuard({ ...ssh, ...risk } as Tab, 'a', false, false)).toBe(true)
  }
})
it('T154 R2 reorders exact tab identities within each pin group', () => {
  const tabs = [
    { tabId: 'pin1', pinned: true, connectionId: 'p1' },
    { tabId: 'pin2', pinned: true, connectionId: 'p2' },
    { tabId: 'a', connectionId: 'first', name: '同名' },
    { tabId: 'b', connectionId: 'second', name: '同名' },
  ] as Tab[]
  expect(orderTab(tabs, 'b', 'a')).toBe(true)
  expect(tabs.map((t) => t.connectionId)).toEqual(['p1', 'p2', 'second', 'first'])
  expect(orderTab(tabs, 'b', 'pin2')).toBe(false)
  expect(adjacentTab(tabs, 'b', -1)).toBeUndefined()
  expect(adjacentTab(tabs, 'b', 1)?.tabId).toBe('a')
  expect(orderTab(tabs, 'pin2', 'pin1')).toBe(true)
  expect(tabs.map((t) => t.connectionId)).toEqual(['p2', 'p1', 'second', 'first'])
})
