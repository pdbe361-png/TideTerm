import { it, expect } from 'vitest'
import { tokens, foldEnds, difference, changeHunks } from '../src/files/editor'
import { cwd, quoted } from '../src/files/paths'
it('T104 color and fold preserve source, minimal changed range', () => {
  const text = 'const x = "<p>中文</p>" // note'
  expect(
    tokens(text)
      .map((t) => t.text)
      .join(''),
  ).toBe(text)
  expect(tokens(text).some((t) => t.kind === 'keyword')).toBe(true)
  expect(foldEnds(['{', '[', '"a"', ']', '}']).get(0)).toBe(4)
  expect(difference('一\n二\n三', '一\nnew\n三')).toEqual({
    line: 2,
    removed: ['二'],
    added: ['new'],
  })
})
it('T101 rejects foreign authorities, traversal and decoded controls', () => {
  for (const v of [
    'file://x/a',
    'file:///etc/%2E%2e',
    'file:///a%0Dfoo',
    'file://a@host/dir',
    'file://host/%zz',
  ])
    expect(cwd(v, 'host')).toBeUndefined()
  expect(cwd('file://host/dir%20x', 'host')).toBe('/dir x')
  expect(quoted("/a'b")).toBe("'/a'\\''b'")
})
it('T250 separates sparse changes and reconstructs an insertion/deletion exactly', () => {
  const original = ['one', 'two', 'three', 'four', 'five', 'six']
  const edited = ['one', 'NEW', 'three', 'extra', 'four', 'five', 'LAST']
  const hunks = changeHunks(original.join('\n'), edited.join('\n'))
  expect(hunks).toEqual([
    { beforeLine: 2, afterLine: 2, removed: ['two'], added: ['NEW'] },
    { beforeLine: 4, afterLine: 4, removed: [], added: ['extra'] },
    { beforeLine: 6, afterLine: 7, removed: ['six'], added: ['LAST'] },
  ])
  const copy = original.slice()
  for (const change of [...hunks].reverse())
    copy.splice(change.beforeLine - 1, change.removed.length, ...change.added)
  expect(copy).toEqual(edited)
  expect(changeHunks('a\nb\nc\nd\ne', 'a\nB\nc\nD\ne')).toHaveLength(2)
  expect(changeHunks('same', 'same')).toEqual([])
})
it('T250 bounded diff preserves all changes with repeated and numerous lines', () => {
  const before = Array.from({ length: 2000 }, (_, i) => (i % 2 ? 'shared' : 'old')).join('\n')
  const after = Array.from({ length: 2000 }, (_, i) => (i % 2 ? 'shared' : 'new')).join('\n')
  const hunks = changeHunks(before, after)
  expect(hunks.length).toBeLessThanOrEqual(512)
  const lines = before.split('\n')
  for (const change of [...hunks].reverse())
    lines.splice(change.beforeLine - 1, change.removed.length, ...change.added)
  expect(lines.join('\n')).toBe(after)
  const repeated = changeHunks('same\nsame\nold\nsame', 'same\nsame\nnew\nnew\nsame')
  expect(repeated).toEqual([
    { beforeLine: 3, afterLine: 3, removed: ['old'], added: ['new', 'new'] },
  ])
})
