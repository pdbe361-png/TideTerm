import { isPrompt } from './native'
import type { LineMetadata } from './lineTimeline'
import {
  displayJson,
  jsonRanges,
  structuredLog,
  type DisplayPart,
  type StructuredLog,
} from './jsonOutput'

export type ViewRow = { key: string; text: string; meta?: LineMetadata }
export type OutputMode = 'log' | 'json' | 'raw'
export type ViewGroup = { head: ViewRow; body: ViewRow[]; command: boolean }

// Conservative display-only boundaries from common prompts already recognized by
// TideTerm. A solitary dollar sign, comment or log prefix is not a command header.
export function commandPrompt(text: string, previous = '') {
  const local = text.match(/^(?:TideTerm>|PS [^>\r\n]{1,240}>|[A-Za-z]:\\[^>\r\n]{0,240}>) ?/)
  if (local) return local[0]
  const named = text.match(/^(?:[\w.-]{2,40})[#$%] /)
  if (named) return named[0]
  if (/^(?:\([\w.-]+\) +)?➜ /.test(text)) {
    const candidates = [...text.slice(0, 256).matchAll(/ +/g)]
    for (const match of candidates.reverse()) {
      const prefix = text.slice(0, match.index! + match[0].length)
      if (isPrompt(prefix, previous)) return prefix
    }
  }
  for (const match of text.slice(0, 256).matchAll(/[#$%❯](?: |$)/gu)) {
    const prefix = text.slice(0, match.index! + match[0].length)
    if (/^(?:╰[─━]{1,6} ?)?❯ /.test(prefix) && isPrompt(prefix, previous)) return prefix
    if (prefix.length < 4 || !/[@:/~]|^\[|^(?:ba|z|a|da)?sh(?:-|[#$%])/.test(prefix)) continue
    if (isPrompt(prefix, previous)) return prefix
  }
}

// Keep the original rows as data even when a group's output is visually folded.
// A new prompt closes the block. The current command's received output can also
// be folded manually and remains expanded by default.
export function groupOutput(rows: ViewRow[]): ViewGroup[] {
  const groups: ViewGroup[] = []
  const boundaries = rows.map((row, index) => commandPrompt(row.text, rows[index - 1]?.text))
  for (let index = 0; index < rows.length;) {
    const head = rows[index],
      prefix = boundaries[index]
    if (prefix && head.text.slice(prefix.length).trim()) {
      let end = index + 1
      while (end < rows.length && !boundaries[end]) end++
      if (end > index + 1) {
        groups.push({ head, body: rows.slice(index + 1, end), command: true })
        index = end
        continue
      }
    }
    groups.push({ head, body: [], command: false })
    index++
  }
  return groups
}

export function formatOutput(
  text: string,
  mode: OutputMode,
): { parts: DisplayPart[]; log?: StructuredLog } {
  if (mode === 'raw') return { parts: [{ text }], log: undefined }
  const ranges = jsonRanges(text)
  return {
    parts: displayJson(text, ranges, mode === 'json'),
    log: mode === 'log' ? structuredLog(text, ranges) : undefined,
  }
}

export function copyFormatted(rows: ViewRow[], mode: OutputMode) {
  return rows
    .map(({ text }) => {
      const { parts, log } = formatOutput(text, mode)
      if (!log) return parts.map((part) => part.text).join('')
      return [log.timestamp, log.level, log.message, log.extra].filter(Boolean).join('  ')
    })
    .join('\n')
}
