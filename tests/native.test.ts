import { it, expect } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { isPrompt, nativeInput } from '../src/terminal/native'
it('T74 Linux prompt boundaries', () => {
  for (const prompt of [
    '[root@web-03 ~]# ',
    '[admin@host 项目]$ ',
    'dev@ubuntu:~/project$ ',
    'root@debian:/opt/test# ',
    '(venv) dev@server:~$ ',
    'bash-5.2$ ',
    'zsh% ',
    'dev@work projects % ',
    'root@work:~#',
    '[root@work ~]#',
    '$ ',
    '# ',
    '~ % ',
    '/usr/bin $ ',
  ])
    expect(isPrompt(prompt), prompt).toBe(true)
  for (const prompt of [
    'Password: ',
    '[sudo] password for root: ',
    'Enter passphrase: ',
    'mysql> ',
    '>>> ',
    '(gdb) ',
    '> ',
    'random output # ',
    'total: $ ',
    'someone@box:~$ docker ',
    '# heading',
    '\r$ ',
    '',
  ])
    expect(isPrompt(prompt), prompt).toBe(false)
})
it('T74 fragmented prompt padding is distinct from an intentional leading space', () => {
  for (const typed of [true, false]) {
    let value = 'root@node:~#'
    const b = {
      type: 'normal',
      baseY: 0,
      cursorY: 0,
      get cursorX() {
        return value.length
      },
      getLine: () => ({
        translateToString: (_trim: boolean, start: number, end?: number) => value.slice(start, end),
      }),
    }
    const term = {
      buffer: { active: b },
      registerMarker: () => ({ line: 0, isDisposed: false, dispose() {} }),
    } as unknown as Terminal
    const input = nativeInput(term, () => {})
    expect(input.observe()).toBe(true)
    if (typed) input.sent()
    value += ' '
    input.observe()
    value += 'ls'
    expect(input.read()).toBe(typed ? ' ls' : 'ls')
  }
})
it('T120 recognises coloured-theme text after parsing and requires context for two-line prompts', () => {
  for (const value of [
    '➜  ~ ',
    '➜  repo git:(main) ✗ ',
    '(prod) ➜  项目 git:(feat/one) ',
    'alice@dev ~/app (main) % ',
    '~/src git:(dev) ❯ ',
  ])
    expect(isPrompt(value), value).toBe(true)
  expect(isPrompt('╰─❯ ', '╭─ alice@dev ~/project  main')).toBe(true)
  expect(isPrompt('❯ ', '~/project on main')).toBe(true)
  for (const s of [
    '➜ ',
    '➜  repo git:(main) docker ',
    '❯ ',
    'Password: ❯ ',
    '➜  repo\n',
    '╰─❯ ',
    'node> ',
    '~/app (main) % docker ',
    '➜  repo git:(a) echo bad $ ',
  ])
    expect(isPrompt(s, 'sample output'), s).toBe(false)
})
it('T121 joins only linked rows, distinguishes wide-character padding and rejects midline cursors', () => {
  const rows = ['root@x:~# ', '中文 ab']
  const b = {
    type: 'normal',
    baseY: 0,
    cursorY: 0,
    cursorX: 10,
    getLine(i: number) {
      if (i < 0 || i >= rows.length) return
      return {
        isWrapped: i === 1 && wrap,
        translateToString: (trim: boolean, from = 0, end?: number) =>
          trim ? rows[i].slice(from, end).trimEnd() : rows[i].slice(from, end),
        getCell: (col: number) => ({
          getChars: () => (i === 0 && col === 15 ? '' : rows[i][col]),
          getWidth: () => (i === 1 && col === 0 ? 2 : 1),
        }),
      }
    },
  }
  let wrap = false
  const term = {
    cols: 16,
    buffer: { active: b },
    registerMarker: () => ({ line: 0, isDisposed: false, dispose() {} }),
  } as unknown as Terminal
  const reader = nativeInput(term, () => {})
  expect(reader.observe()).toBe(true)
  rows[0] += 'echo  '
  b.cursorY = 1
  b.cursorX = rows[1].length
  expect(reader.read()).toBeUndefined()
  wrap = true
  expect(reader.read()).toBe('echo 中文 ab')
  b.cursorX = 2
  expect(reader.read()).toBeUndefined()
  b.cursorY = 18
  expect(reader.read()).toBeUndefined()
})
