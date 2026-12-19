import type { Rule } from './store'
import type { Terminal } from '@xterm/xterm'
import type { InjectionKey } from 'vue'
import { jsonRanges } from '../terminal/jsonOutput'
import { outputPart } from '../terminal/outputLines'
export type Sample = { lines: string[]; scope: string; limited: boolean }
export const captureKey: InjectionKey<() => Sample | undefined> = Symbol('capture')
export function capture(term: Terminal): Sample {
  const selected = term.getSelection()
  const max = 512 * 1024
  if (selected) {
    const rows = selected.slice(-max).split(/\r?\n/)
    return {
      lines: rows.slice(-5000).filter((x) => x.trim()),
      limited: rows.length > 5000 || selected.length > max,
      scope: '终端选区',
    }
  }
  const buf = term.buffer.active
  const rows: string[] = []
  let current = '',
    n = 0,
    i = buf.length - 1
  for (; i >= 0 && rows.length < 5000 && n < max; i--) {
    const line = buf.getLine(i)
    if (!line) continue
    const part = outputPart(buf, i, term.cols).text
    n += part.length
    current = part + current
    if (!line.isWrapped) {
      if (current.trim()) rows.push(current)
      current = ''
    }
  }
  return { lines: rows.reverse(), scope: '当前终端', limited: i >= 0 || n >= max }
}
export const levels = ['全部', '错误', '警告', '成功', '其他'] as const
export function level(line: string) {
  const structured = jsonRanges(line).find((range) => range.log?.tone)?.log?.tone
  if (structured === 'error') return '错误'
  if (structured === 'warn') return '警告'
  if (structured === 'success') return '成功'
  if (structured === 'info' || structured === 'debug') return '其他'
  if (/\b(error|exception|fatal|panic|failed|failure|err)\b|错误|失败|异常/i.test(line))
    return '错误'
  if (/\b(warn|warning)\b|警告|告警/i.test(line)) return '警告'
  if (/\b(ok|success|passed)\b|成功|通过/i.test(line)) return '成功'
  return '其他'
}
export function analyze(lines: string[], rules: Rule[] = []) {
  const patterns = rules.slice(0, 128).map((r) => ({ ...r, contains: r.contains.toLowerCase() }))
  function classify(text: string) {
    const standard = level(text)
    if (standard !== '其他') return standard
    const normalized = text.toLowerCase()
    return patterns.find((r) => normalized.includes(r.contains))?.level ?? standard
  }
  const counts = new Map<string, number>()
  for (const text of lines) counts.set(text, (counts.get(text) ?? 0) + 1)
  return lines.map((text, index) => ({
    index: index + 1,
    text,
    level: classify(text),
    count: counts.get(text) ?? 1,
  }))
}
