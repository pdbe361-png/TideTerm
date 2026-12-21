import { expect, it } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { jsonRanges, displayJson, structuredLog } from '../src/terminal/jsonOutput'
import { outputLine, cellSpans } from '../src/terminal/outputLines'
import {
  commandPrompt,
  copyFormatted,
  groupOutput,
  indexOutput,
  matchedOutput,
  filteredGroups,
} from '../src/terminal/outputViewModel'
import { LineTimeline, gutterColumns, lineNumberDigits } from '../src/terminal/lineTimeline'
import { parsePreferences } from '../src/terminal/preferences'
import { level } from '../src/ops/analysis'
import { changeWorkspace, readWorkspace } from '../src/workspace/model'

it('T204 compact JSON logs use the explicit level and retain extra fields and numeric IDs', () => {
  const text =
    '{"level":"info","message":"Generating types (no error)","timestamp":"2026-12-19 03:29:40","id":900719925474099312345,"success":false}'
  const ranges = jsonRanges(text)
  expect(ranges).toHaveLength(1)
  expect(ranges[0].tokens.find((token) => token.text === '"info"')?.tone).toBe('info')
  expect(structuredLog(text, ranges)).toEqual({
    timestamp: '2026-12-19 03:29:40',
    level: 'INFO',
    tone: 'info',
    message: 'Generating types (no error)',
    extra: '{"id":900719925474099312345, "success":false}',
  })
  expect(level(text)).toBe('其他')
  expect(level('{"level":"warn","message":"SUCCESS false"}')).toBe('警告')
  expect(level('{"level":50,"msg":"database"}')).toBe('错误')
  expect(structuredLog('{"level":"__proto__","message":"safe"}')?.level).toBe('__PROTO__')
  expect(structuredLog('{"level":"warn","level":"info","message":"duplicate"}')).toBeUndefined()
})

it('T204 validates complete JSON, colors embedded containers and formats exact JSON lexemes', () => {
  const text =
    'ready {"a":9007199254740999,"a":-0,"nested":[true,null,{},[]],"text":"中文\\\"{value}"} suffix'
  const ranges = jsonRanges(text)
  expect(ranges).toHaveLength(1)
  expect(
    ranges[0].tokens.filter((token) => token.tone === 'number').map((token) => token.text),
  ).toEqual(['9007199254740999', '-0'])
  expect(
    displayJson(text, ranges)
      .map((part) => part.text)
      .join(''),
  ).toBe(text)
  const formatted = displayJson(text, ranges, true)
    .map((part) => part.text)
    .join('')
  expect(formatted).toContain('"a": 9007199254740999,\n  "a": -0')
  expect(formatted).toContain('"nested": [\n    true,\n    null,\n    {},\n    []\n  ]')
  expect(formatted).toContain('"text": "中文\\\"{value}"')
  expect(formatted.startsWith('ready {\n') && formatted.endsWith('} suffix')).toBe(true)
  expect(jsonRanges('{"a": {"b":1}')).toEqual([])
  expect(jsonRanges('{"a": invalid, "b":{"x":1}}')).toEqual([])
  expect(jsonRanges('[INFO] hello {not-json}')).toEqual([])
  expect(jsonRanges('{"message":"' + 'x'.repeat(32768) + '"}')).toEqual([])
  expect(structuredLog('{"level":"info","message":"a\\u001b[31m\\n"}')?.message).toBe(
    'a\\u001b[31m\\n',
  )
})

it('T205 wraps keep spaces and wide characters, translating JSON offsets back to terminal cells', () => {
  const row = (cells: { chars: string; width: number }[], isWrapped = false) => ({
    length: cells.length,
    isWrapped,
    getCell: (i: number) =>
      cells[i] && { getChars: () => cells[i].chars, getWidth: () => cells[i].width },
    translateToString: (trim: boolean, start = 0, end = cells.length) => {
      const text = cells
        .slice(start, end)
        .filter((cell) => cell.width)
        .map((cell) => cell.chars || ' ')
        .join('')
      return trim ? text.trimEnd() : text
    },
  })
  const cell = (chars: string, width = 1) => ({ chars, width })
  const lines = [
    row([cell('a'), cell(' '), cell('')]),
    row([cell('中', 2), cell('', 0), cell('!')], true),
  ]
  const buffer = {
    length: lines.length,
    getLine: (i: number) => lines[i],
    getNullCell: () => ({}),
  } as unknown as Terminal['buffer']['active']
  const logical = outputLine(buffer, 0, 3)!
  expect(logical.text).toBe('a 中!')
  expect(logical.parts[1].offset).toBe(2)
  expect(cellSpans(buffer, logical.parts[1])(0, 1)).toEqual({ x: 0, width: 2 })
  expect(cellSpans(buffer, logical.parts[1])(1, 2)).toEqual({ x: 2, width: 1 })
})

it('T205 line timeline preserves wrapped-row identity and times when scrollback is trimmed', () => {
  type FakeRow = { text: string; isWrapped: boolean }
  const rows: FakeRow[] = [{ text: '', isWrapped: false }]
  let cursor = 0,
    clock = 1000
  const markers: { line: number; isDisposed: boolean; dispose(): void }[] = []
  const feeds: (() => void)[] = [],
    writes: (() => void)[] = []
  const buffer = {
    type: 'normal',
    get baseY() {
      return Math.max(0, cursor - 2)
    },
    get cursorY() {
      return cursor - this.baseY
    },
    get cursorX() {
      return rows[cursor]?.text.length || 0
    },
    get viewportY() {
      return this.baseY
    },
    getLine: (i: number) =>
      rows[i] && { isWrapped: rows[i].isWrapped, translateToString: () => rows[i].text },
  }
  const term = {
    buffer: { active: buffer },
    rows: 3,
    options: { scrollback: 100 },
    onLineFeed: (cb: () => void) => (feeds.push(cb), { dispose() {} }),
    onWriteParsed: (cb: () => void) => (writes.push(cb), { dispose() {} }),
    registerMarker: (offset: number) => {
      const marker = {
        line: cursor + offset,
        isDisposed: false,
        dispose() {
          this.isDisposed = true
        },
      }
      markers.push(marker)
      return marker
    },
  } as unknown as Terminal
  const timeline = new LineTimeline(term, () => clock)
  rows[0].text = 'first'
  writes.forEach((cb) => cb())
  clock = 2000
  rows.push({ text: 'continued', isWrapped: true })
  cursor++
  writes.forEach((cb) => cb())
  expect(timeline.metadata(1)).toEqual({ number: 1, time: 1000, continuation: true })
  rows.push({ text: '', isWrapped: false })
  cursor++
  feeds.forEach((cb) => cb())
  rows[cursor].text = 'second'
  writes.forEach((cb) => cb())
  expect(timeline.metadata(2)).toEqual({ number: 2, time: 2000, continuation: false })
  for (let n = 3; n <= 130; n++) {
    clock += 1000
    rows.push({ text: '', isWrapped: false })
    cursor++
    feeds.forEach((cb) => cb())
    rows[cursor].text = String(n)
    writes.forEach((cb) => cb())
  }
  const before = timeline.metadata(cursor)!
  expect(before.number).toBe(130)
  expect(markers.filter((marker) => !marker.isDisposed).length).toBeLessThanOrEqual(4)
  rows.splice(0, 70)
  cursor -= 70
  for (const marker of markers) {
    marker.line -= 70
    if (marker.line < 0) marker.dispose()
  }
  expect(timeline.metadata(cursor)).toEqual(before)
  timeline.dispose()
  expect(markers.every((marker) => marker.isDisposed)).toBe(true)
})

it('T206 command folding recognizes a shell prompt, keeps output rows and supports copy in all modes', () => {
  const rows = [
    'root@debian:~# cd /root &&',
    'command continued',
    '{"level":"info","message":"ready"}',
    'root@debian:~# ',
    'root@debian:~# tail',
    'live log',
  ].map((text, i) => ({ key: String(i), text }))
  expect(commandPrompt(rows[0].text)).toBe('root@debian:~# ')
  expect(commandPrompt('some error # message')).toBeUndefined()
  expect(commandPrompt('[root@web ~]# ls')).toBe('[root@web ~]# ')
  expect(commandPrompt('PS C:\\Temp> dir')).toBe('PS C:\\Temp> ')
  const groups = groupOutput(rows)
  expect(groups.map(({ head, body }) => [head.key, body.map(({ key }) => key)])).toEqual([
    ['0', ['1', '2']],
    ['3', []],
    ['4', ['5']],
  ])
  expect(copyFormatted(rows, 'raw')).toBe(rows.map(({ text }) => text).join('\n'))
  expect(copyFormatted(rows, 'log')).toContain('INFO  ready')
  expect(copyFormatted(rows, 'json')).toContain('"message": "ready"')
})

it('T251 filters explicit levels and literal log text, preserving command context and raw numeric IDs', () => {
  const rows = [
    'root@demo:~# logs',
    '{"level":"info","message":"ready with no error"}',
    '{"level":40,"msg":"\\u4e2d\\u6587 warning","id":900719925474099312345}',
    '[2026-01-01 10:00:00] ERROR ordinary fixture',
    'status with error in description',
    'root@demo:~# ',
  ].map((text, i) => ({ key: String(i), text }))
  expect(indexOutput(rows[1].text).level).toBe('info')
  expect(indexOutput(rows[4].text).level).toBe('other')
  expect(matchedOutput(rows, 'error', 'error')).toEqual([rows[3]])
  expect(matchedOutput(rows, '中文 WARNING', 'warn')).toEqual([rows[2]])
  expect(matchedOutput(rows, 'warning.*', 'all')).toEqual([])
  const selected = matchedOutput(rows, '', 'warn')
  const groups = filteredGroups(groupOutput(rows), selected)
  expect(groups).toHaveLength(1)
  expect(groups[0]).toMatchObject({ head: rows[0], body: [rows[2]], context: true })
  expect(copyFormatted(selected, 'raw')).toBe(rows[2].text)
  expect(copyFormatted(selected, 'json')).toContain('900719925474099312345')
  expect(copyFormatted(selected, 'log')).toContain('中文 warning')
})

it('T205 preferences provide independently selectable automatic JSON, time and line numbering', () => {
  expect(parsePreferences('{"font":"Consolas"}')).toMatchObject({
    jsonHighlight: true,
    showLineTimestamps: true,
    showLineNumbers: true,
  })
  expect(
    parsePreferences('{"jsonHighlight":false,"showLineTimestamps":false,"showLineNumbers":true}'),
  ).toMatchObject({ jsonHighlight: false, showLineTimestamps: false, showLineNumbers: true })
})

it('T207 hidden-items preferences persist independently in workspace settings', () => {
  const legacy = readWorkspace({ filesDual: true })
  expect(legacy.filesRemoteHidden || legacy.filesLocalHidden).toBe(false)
  const remote = changeWorkspace(legacy, { op: 'fileHidden', local: false, shown: true })
  const both = changeWorkspace(remote, { op: 'fileHidden', local: true, shown: true })
  const local = changeWorkspace(both, { op: 'fileHidden', local: false, shown: false })
  expect(local).toMatchObject({ filesDual: true, filesRemoteHidden: false, filesLocalHidden: true })
  expect(readWorkspace(local).filesLocalHidden).toBe(true)
  expect(changeWorkspace(local, { op: 'resetLayout' }).filesLocalHidden).toBe(true)
})

it('T209 compact terminal gutter reserves only the necessary columns and grows by digit count', () => {
  expect(lineNumberDigits(1)).toBe(2)
  expect(lineNumberDigits(999)).toBe(3)
  expect(lineNumberDigits(1000)).toBe(4)
  expect(lineNumberDigits(16000)).toBe(5)
  expect(gutterColumns(true, true, 2)).toEqual({ time: 70, number: 16, fold: 14, width: 101 })
  expect(gutterColumns(true, true, 4).width).toBe(115)
  expect(gutterColumns(true, true, 5).width).toBe(122)
  expect(gutterColumns(true, false, 5).width).toBe(85)
  expect(gutterColumns(false, true, 3).width).toBe(38)
  expect(gutterColumns(false, false, 5).width).toBe(0)
})
