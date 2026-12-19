import type { IBuffer, Terminal } from '@xterm/xterm'

export const maxLogicalLength = 32 * 1024
const maxWrappedRows = 512

export type OutputPart = { row: number; offset: number; text: string; columns: number }
export type OutputLine = { first: number; last: number; text: string; parts: OutputPart[] }

export function logicalStart(buffer: IBuffer, row: number) {
  const minimum = Math.max(0, row - maxWrappedRows)
  while (row > minimum && buffer.getLine(row)?.isWrapped) row--
  return buffer.getLine(row)?.isWrapped && row > 0 ? undefined : row
}

// Preserve explicit spaces at a soft wrap and omit the null cell xterm leaves
// when a wide glyph has to move to the next screen row.
export function outputPart(buffer: IBuffer, row: number, cols: number) {
  const line = buffer.getLine(row)
  if (!line) return { text: '', columns: 0 }
  const next = buffer.getLine(row + 1)
  let columns = Math.min(cols, line.length)
  if (
    columns > 0 &&
    next?.isWrapped &&
    line.getCell(columns - 1)?.getChars() === '' &&
    next.getCell(0)?.getWidth() === 2
  )
    columns--
  return { text: line.translateToString(!next?.isWrapped, 0, columns), columns }
}

// A logical line is a hard-newline-delimited row and any soft-wrapped continuation rows.
export function outputLine(buffer: IBuffer, first: number, cols: number): OutputLine | undefined {
  const parts: OutputPart[] = []
  let text = '',
    row = first
  for (; row < buffer.length; row++) {
    if (row > first && !buffer.getLine(row)?.isWrapped) break
    const part = outputPart(buffer, row, cols)
    if (row - first >= maxWrappedRows || text.length + part.text.length > maxLogicalLength) return
    parts.push({ row, offset: text.length, ...part })
    text += part.text
  }
  return { first, last: row - 1, text, parts }
}

export type RecentOutput = { lines: OutputLine[]; limited: boolean }

// Read a bounded tail of the real terminal buffer. Oversized logical rows remain
// available as physical rows in the terminal; the reading view reports truncation.
export function recentOutput(term: Terminal, maxLines = 500, maxChars = 256 * 1024): RecentOutput {
  const buffer = term.buffer.active
  if (buffer.type !== 'normal') return { lines: [], limited: false }
  const lines: OutputLine[] = []
  let row = Math.min(buffer.length - 1, buffer.baseY + buffer.cursorY)
  let length = 0,
    limited = false
  while (row >= 0 && lines.length < maxLines && length < maxChars) {
    const first = logicalStart(buffer, row)
    if (first === undefined) {
      limited = true
      break
    }
    const line = outputLine(buffer, first, term.cols)
    if (!line || length + line.text.length > maxChars) {
      limited = true
      break
    }
    if (line.text || row < buffer.baseY + buffer.cursorY) {
      lines.push(line)
      length += line.text.length + 1
    }
    row = first - 1
  }
  return { lines: lines.reverse(), limited: limited || row >= 0 }
}

export function outputFrom(
  term: Terminal,
  row: number,
  maxLines = 500,
  maxChars = 256 * 1024,
): RecentOutput {
  const buffer = term.buffer.active
  const lines: OutputLine[] = []
  if (buffer.type !== 'normal') return { lines, limited: false }
  const cursor = buffer.baseY + buffer.cursorY
  let first = logicalStart(buffer, row) ?? row,
    length = 0
  while (first <= cursor && lines.length < maxLines && length < maxChars) {
    const line = outputLine(buffer, first, term.cols)
    if (!line || length + line.text.length > maxChars) break
    lines.push(line)
    length += line.text.length + 1
    first = line.last + 1
  }
  return { lines, limited: first <= cursor }
}

// Translate a UTF-16 token span to xterm columns, avoiding split wide characters
// and retaining combined Unicode glyphs as a single cell.
export function cellSpans(buffer: IBuffer, part: OutputPart) {
  const line = buffer.getLine(part.row)
  if (!line) return () => undefined
  const cell = buffer.getNullCell()
  const starts: number[] = [],
    ends: number[] = []
  for (let x = 0; x < part.columns && starts.length < part.text.length;) {
    const current = line.getCell(x, cell)
    const width = current?.getWidth() ?? 1
    if (!width) {
      x++
      continue
    }
    const count = (current?.getChars() || ' ').length
    for (let i = 0; i < count; i++) {
      starts.push(x)
      ends.push(Math.min(part.columns, x + width))
    }
    x += width
  }
  return (from: number, to: number) => {
    const start = starts[from],
      end = ends[to - 1]
    return start === undefined || end === undefined
      ? undefined
      : { x: start, width: Math.max(1, end - start) }
  }
}
