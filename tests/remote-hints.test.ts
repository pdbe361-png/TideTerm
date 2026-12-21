import { expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import type { Tab } from '../src/sessions/store'
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
import { requestFor, renderCandidates, createRemoteHints } from '../src/terminal/remoteHints'
import { promptPath } from '../src/terminal/native'
it('T123 resolves only unambiguous remote directories', () => {
  expect(promptPath('dev@node:~/app# ')).toBe('~/app')
  expect(promptPath('dev@node ~/work (branch) % ')).toBe('~/work')
  expect(promptPath('➜  repo git:(main) ✗ ')).toBeUndefined()
  expect(promptPath('[root@node ~]# ')).toBe('~')
  expect(promptPath('[root@node app]# ')).toBeUndefined()
  expect(requestFor('cd ./log', '/var')?.folder).toBe('/var/')
  expect(requestFor('ls ~/a\\ b/re')?.folder).toBe('~/a b/')
  expect(requestFor('cat /home/f')?.folder).toBe('/home/')
  for (const q of [
    'cat relative',
    'cat ../file',
    'ls /tmp/../x',
    'cd $(id)/',
    'ls //etc',
    'cat "file',
    'cat $HOME/',
    'cat /secret',
    'cd ~other/',
    'cat /foo*',
  ])
    expect(requestFor(q), q).toBeUndefined()
})
it('T123 filenames are inert shell text and cd suggests directories only', () => {
  const rows = [
    { name: "a b'c;$(x)", kind: 'file' },
    { name: 'a dir', kind: 'dir' },
    { name: 'a\nb', kind: 'file' },
    { name: 'a/b', kind: 'file' },
  ]
  const list = (q: string) => renderCandidates(requestFor(q)!, rows, q, 5).map((v) => v.text)
  expect(list('cat /a')).toEqual(["cat /a\\ b\\'c\\;\\$\\(x\\)", 'cat /a\\ dir/'])
  expect(list('cd /a')).toEqual(['cd /a\\ dir/'])
  expect(list('cd /a\\ d')).toEqual(['cd /a\\ dir/'])
})
it('T246 only queries remote chmod paths after a permission operand', () => {
  expect(requestFor('chmod ', '/tmp')).toBeUndefined()
  expect(requestFor('chmod -R 7', '/tmp')).toBeUndefined()
  expect(requestFor('sudo chmod -R 755 /var/lo')).toMatchObject({
    source: 'paths',
    folder: '/var/',
    fragment: 'lo',
  })
  expect(requestFor('chmod u+x script', '/tmp')).toMatchObject({
    folder: '/tmp/',
    fragment: 'script',
  })
})
it('T252 ownership requests only access paths with a settled identity or reference-file option', () => {
  const path = { source: 'paths', folder: '/var/', fragment: 'lo' }
  for (const cmd of [
    'sudo chown -R owner:group /var/lo',
    'chown --from old:group :newgroup /var/lo',
    'chgrp --recursive group /var/lo',
    'chgrp --reference /var/lo',
    'chgrp --reference /tmp/ref /var/lo',
    'chown -- root /var/lo',
  ])
    expect(requestFor(cmd), cmd).toMatchObject(path)
  for (const cmd of [
    'chown ',
    'chgrp -R /var/lo',
    'chown --from /var/lo',
    'chown : /var/lo',
    'chown --unknown root /var/lo',
    'chown user $HOME/',
    'rsync other:/var/lo',
  ])
    expect(requestFor(cmd, '/tmp'), cmd).toBeUndefined()
})
it('T124 suggests containers only in object positions and matches their state', () => {
  const rows = [
    { name: 'api-1', kind: 'running' },
    { name: 'api-2', kind: 'stopped' },
  ]
  for (const [cmd, count] of [
    ['docker logs --tail 50 ap', 2],
    ['sudo docker exec -it ap', 1],
    ['docker container start ap', 1],
    ['docker inspect ', 2],
  ] as const) {
    const req = requestFor(cmd)!
    expect(req.source).toBe('containers')
    expect(renderCandidates(req, rows, cmd, 5)).toHaveLength(count)
  }
  for (const q of [
    'docker exec ap ls',
    'docker login ap',
    'docker logs --tail ',
    'docker run ap',
    'docker logs -',
    'docker exec -e PASS=value ap',
  ])
    expect(requestFor(q)).toBeUndefined()
})
it('T125 completes only a system service argument', () => {
  for (const input of [
    'systemctl status ord',
    'sudo systemctl restart ord',
    'systemctl --no-pager status ',
    'journalctl -u ord',
    'journalctl -fu ord',
    'journalctl --unit ord',
  ]) {
    const req = requestFor(input)!
    expect(req.source, input).toBe('services')
    expect(
      renderCandidates(req, [{ name: 'orders.service', kind: 'active' }], input, 2)[0],
    ).toMatchObject({ text: input.replace(/ord$/, '') + 'orders.service', help: '已激活' })
  }
  for (const input of [
    'systemctl --user status ord',
    'systemctl -H x status ord',
    'systemctl status --',
    'journalctl -u ord tail',
    'journalctl --user -u ord',
    'journalctl --unit=ord',
    'systemctl status a b',
  ])
    expect(requestFor(input), input).toBeUndefined()
})
it('T126 debounces lookups, ignores stale callbacks and drops cached data on revoke', async () => {
  vi.useFakeTimers()
  try {
    const tab = { tabId: 'a', connectionId: 'b', phase: 'online', target: { type: 'ssh' } } as Tab
    const hints = createRemoteHints(tab)
    const show = vi.fn()
    const start = (cmd: string) => hints.complete(cmd, '~/app', 5, show)
    const api = vi.mocked(invoke)
    let reply!: (rows: { name: string; kind: string }[]) => void
    const result = [{ name: 'tide-test', kind: 'command' }]
    api.mockResolvedValueOnce('cap1').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve
        }),
    )
    await hints.configure(['commands'])
    for (const cmd of [
      'cd x',
      'docker logs a',
      'systemctl status a',
      'echo --token abc | tide',
      ' sudo tide',
    ]) {
      start(cmd)
      await vi.advanceTimersByTimeAsync(220)
    }
    expect(api).toHaveBeenCalledTimes(1)
    for (const text of ['ti', 'tid', 'tide']) {
      start(text)
      await vi.advanceTimersByTimeAsync(100)
    }
    expect(api).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(81)
    expect(api).toHaveBeenCalledTimes(2)
    expect(api).toHaveBeenLastCalledWith('read_hints', {
      id: { tabId: 'a', connectionId: 'b' },
      key: 'cap1',
      source: 'commands',
      folder: undefined,
    })
    start('tide-x')
    await vi.advanceTimersByTimeAsync(290)
    reply(result)
    await vi.advanceTimersByTimeAsync(20)
    expect(show.mock.calls.flat(2)).toHaveLength(0)
    expect(api).toHaveBeenCalledTimes(2)
    start('tid')
    expect(show).toHaveBeenLastCalledWith([expect.objectContaining({ text: 'tide-test' })])
    show.mockClear()
    api
      .mockResolvedValueOnce('cap2')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            reply = resolve
          }),
      )
      .mockResolvedValueOnce('')
    await hints.configure(['commands'])
    start('tide')
    await vi.advanceTimersByTimeAsync(220)
    await hints.configure([])
    reply(result)
    await vi.advanceTimersByTimeAsync(20)
    start('tide')
    await vi.advanceTimersByTimeAsync(200)
    expect(show).not.toHaveBeenCalled()
    expect(api).toHaveBeenCalledTimes(5)
    expect(tab.remoteHints).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})
