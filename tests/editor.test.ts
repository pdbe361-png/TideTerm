import { it, expect } from 'vitest'
import { tokens, foldEnds, difference } from '../src/files/editor'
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
