import { describe, expect, it } from 'vitest'
import { addTargets, filterTargets, eligibleConnections, type Filters } from '../src/ops/batchModel'
import type { Profile } from '../src/ipc'
import type { Tab } from '../src/sessions/store'
const a: Profile = {
  id: 'a',
  name: 'Fixture A',
  host: '127.0.0.1',
  port: 22,
  user: 'test',
  auth: 'password',
  group: 'region/node',
  keyPath: '',
  remember: false,
  favorite: false,
  blocked: false,
  meta: { env: '生产', tags: 'web, db', note: '', owner: '', expires: '', pin: false },
}
const b: Profile = {
  ...a,
  id: 'b',
  name: 'Fixture B',
  group: '',
  meta: { ...a.meta!, env: '测试', tags: 'cache' },
}
const filters: Filters = {
  project: '',
  group: 'region',
  environment: '生产',
  tag: 'web',
  query: 'fixture',
}
describe('T255 batch target filtering and matching', () => {
  it('combines project, group, environment and exact tag filters', () => {
    expect(filterTargets([a, b], filters, ['a', 'b'])).toEqual([a])
    expect(filterTargets([a, b], filters, ['b'])).toEqual([])
    expect(filterTargets([a, b], { ...filters, tag: 'we' })).toEqual([])
    expect(
      filterTargets([a, b], { ...filters, group: '@ungrouped', environment: '测试', tag: '' }),
    ).toEqual([b])
  })
  it('keeps selected identities without duplicates and rejects a selection over the cap', () => {
    expect(addTargets(['a'], ['a', 'b'])).toEqual(['a', 'b'])
    expect(
      addTargets(
        [],
        Array.from({ length: 100 }, (_, i) => String(i)),
      )?.length,
    ).toBe(100)
    expect(
      addTargets(
        [],
        Array.from({ length: 101 }, (_, i) => String(i)),
      ),
    ).toBeUndefined()
  })
  it('only chooses authenticated writable connections with the matching saved identity', () => {
    const tab = {
      tabId: 't',
      connectionId: 'c',
      name: 'Fixture',
      phase: 'online',
      target: { type: 'ssh', profile: a },
    } as Tab
    expect(eligibleConnections(a, [tab])).toEqual([tab])
    expect(
      eligibleConnections(a, [{ ...tab, target: { type: 'ssh', profile: a, readOnly: true } }]),
    ).toEqual([])
    expect(eligibleConnections({ ...a, host: 'changed.invalid' }, [tab])).toEqual([])
    expect(eligibleConnections(a, [{ ...tab, phase: 'offline' }])).toEqual([])
  })
})
