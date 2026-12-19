import { expect, it } from 'vitest'
import { commandSyntax } from '../src/terminal/commandSyntax'
import { commandPrompt } from '../src/terminal/outputViewModel'
import { parsePreferences } from '../src/terminal/preferences'

function marked(text: string) {
  return commandSyntax(text).tokens.map(({ from, to, tone }) => [text.slice(from, to), tone])
}

it('T212 separates commands, paths, arguments, quotes, variables and shell operators', () => {
  const text = 'cd /root && echo "中文.txt" --check $HOME | sha256sum --strict -c -'
  expect(marked(text)).toEqual([
    ['cd', 'command'],
    ['/root', 'path'],
    ['&&', 'operator'],
    ['echo', 'command'],
    ['"中文.txt"', 'quoted'],
    ['--check', 'option'],
    ['$HOME', 'variable'],
    ['|', 'operator'],
    ['sha256sum', 'command'],
    ['--strict', 'option'],
    ['-c', 'option'],
  ])
  expect(marked('sudo python3 -IBS ./app.py --count 12 # note')).toEqual([
    ['sudo', 'command'],
    ['python3', 'command'],
    ['-IBS', 'option'],
    ['./app.py', 'path'],
    ['--count', 'option'],
    ['12', 'number'],
    ['# note', 'comment'],
  ])
  expect(marked('echo "a\\\"b" \'#literal\' ${PATH}')).toContainEqual(['"a\\\"b"', 'quoted'])
  expect(marked('echo "a\\\"b" \'#literal\' ${PATH}')).toContainEqual(["'#literal'", 'quoted'])
})

it('T212 continues incomplete commands across logical lines and discards ordinary output context', () => {
  const first = commandSyntax('cd /root &&')
  expect(first.continuation).toMatchObject({ expectCommand: true, pending: true })
  const next = commandSyntax("echo 'abcdef' | sha256sum -c", first.continuation)
  expect(next.tokens.map(({ tone }) => tone)).toContain('quoted')
  expect(next.tokens[0]).toEqual({ from: 0, to: 4, tone: 'command' })
  expect(next.continuation).toBeUndefined()
  const quote = commandSyntax("echo 'first")
  expect(quote.continuation?.quote).toBe("'")
  expect(commandSyntax("second' && ls", quote.continuation).tokens.at(-1)?.tone).toBe('command')
  expect(commandSyntax('echo ' + 'x'.repeat(17000)).tokens).toEqual([])
  expect(commandPrompt('root@debian:~# cd /root &&')).toBe('root@debian:~# ')
  expect(commandPrompt('➜  repo git:(main) ✗ ls')).toBe('➜  repo git:(main) ✗ ')
  expect(commandPrompt('╰─❯ echo ok', '╭─ alice@dev ~/project  main')).toBe('╰─❯ ')
  expect(commandPrompt('ERROR ordinary text # failure')).toBeUndefined()
  expect(commandPrompt('Password: ')).toBeUndefined()
  expect(parsePreferences(null).commandHighlight).toBe(true)
  expect(parsePreferences('{"commandHighlight":false}').commandHighlight).toBe(false)
})
