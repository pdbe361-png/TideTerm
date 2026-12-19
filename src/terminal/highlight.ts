import type { Terminal, IDisposable, IMarker, ITheme } from '@xterm/xterm'
import { cellSpans, logicalStart, outputLine, outputPart, type OutputPart } from './outputLines'
import { jsonRanges, type JsonTone } from './jsonOutput'
import { commandSyntax, type CommandContinuation, type CommandTone } from './commandSyntax'
import { commandPrompt } from './outputViewModel'

type Span = {
  from: number
  to: number
  foreground: string
  background?: string
  label: string
  json?: boolean
  command?: boolean
}
type Decoration = Span & { x: number; width: number }
type Painted = { marker: IMarker; signature: string; decorations: IDisposable[] }
const maxDecorations = 320

export function jsonColor(tone: JsonTone, theme: ITheme = {}) {
  const colors: Record<JsonTone, string> = {
    key: theme.cyan || '#75bbff',
    string: theme.green || '#67e2ba',
    number: theme.magenta || '#d899ff',
    literal: theme.yellow || '#eec484',
    debug: theme.brightBlack || '#93a3ba',
    info: theme.blue || '#88aaff',
    warn: theme.yellow || '#eec484',
    error: theme.red || '#ff8a91',
    success: theme.green || '#67e2ba',
  }
  return colors[tone]
}

function commandColor(tone: CommandTone, theme: ITheme = {}) {
  const colors: Record<CommandTone, string> = {
    command: theme.cyan || '#75bbff',
    option: theme.magenta || '#d899ff',
    quoted: theme.yellow || '#eec484',
    path: theme.blue || '#88aaff',
    variable: theme.magenta || '#d899ff',
    operator: theme.green || '#67e2ba',
    number: theme.magenta || '#d899ff',
    comment: theme.brightBlack || '#93a3ba',
    assignment: theme.cyan || '#75bbff',
  }
  return colors[tone]
}

// Decoration-only highlighting: terminal bytes, cursor positions and selection
// never pass through a formatter. Reuse unchanged physical rows on screen.
export function highlight(
  term: Terminal,
  keywords = '',
  accent = '#69dcff',
  options: {
    words?: boolean
    json?: boolean
    commands?: boolean
    theme?: ITheme
    inputAnchor?: () => { row: number; column: number } | undefined
  } = { words: true },
): IDisposable {
  const literal = new Set(
    keywords
      .split(/[,，]/)
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  )
  const escaped = [...literal]
    .sort((a, b) => b.length - a.length)
    .map((s) => s.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'))
  const pattern = new RegExp(
    [
      ...escaped,
      /\b(?:error|fatal|failure|failed|warn(?:ing)?|success|passed|ok)\b|错误|失败|警告|成功/
        .source,
    ].join('|'),
    'gi',
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  let due = 0,
    lastInput = -Infinity
  let painted: Painted[] = []
  const spanCache = new Map<string, Span[]>()

  function remove(item: Painted) {
    item.decorations.forEach((decoration) => decoration.dispose())
    item.marker.dispose()
  }
  function clear() {
    painted.forEach(remove)
    painted = []
  }
  function spans(text: string, allowJson: boolean, commandOffset?: number): Span[] {
    const key = (allowJson ? 'J' : 'R') + (commandOffset ?? '-') + ':' + text
    const cached = spanCache.get(key)
    if (cached) return cached
    const ranges = options.json && allowJson ? jsonRanges(text, false) : []
    const result: Span[] = []
    for (const range of ranges) {
      for (const token of range.tokens) {
        if (token.tone)
          result.push({
            from: token.start,
            to: token.end,
            foreground: jsonColor(token.tone, options.theme),
            label: token.tone,
            json: true,
          })
      }
    }
    if (options.words) {
      for (const match of text.matchAll(pattern)) {
        const word = match[0],
          from = match.index!,
          to = from + word.length
        const custom = literal.has(word.toLowerCase())
        // A JSON level field is authoritative. Custom keywords are still honored.
        if (
          !custom &&
          ((commandOffset !== undefined && from >= commandOffset) ||
            ranges.some((range) => from >= range.start && to <= range.end))
        )
          continue
        const good = /^(ok|success|passed|成功)$/i.test(word)
        const warn = /^(warn|警告)/i.test(word)
        const label = custom ? 'custom' : good ? 'good' : warn ? 'warn' : 'error'
        result.push({
          from,
          to,
          foreground: custom ? accent : good ? '#9affd6' : warn ? '#ffdc85' : '#ffc1c6',
          background: custom ? '#142232' : good ? '#154434' : warn ? '#4e3916' : '#632734',
          label,
        })
        if (result.length >= maxDecorations * 2) break
      }
    }
    if (text.length <= 2048) {
      if (spanCache.size >= 128) spanCache.delete(spanCache.keys().next().value!)
      spanCache.set(key, result)
    }
    return result
  }

  function paint() {
    timer = undefined
    const buffer = term.buffer.active
    if (buffer.type !== 'normal' || document.hidden) {
      clear()
      return
    }
    const previous = new Map<number, Painted>()
    for (const item of painted) {
      if (item.marker.isDisposed || previous.has(item.marker.line)) remove(item)
      else previous.set(item.marker.line, item)
    }
    painted = []
    const top = buffer.viewportY,
      bottom = Math.min(buffer.length, top + term.rows)
    const cursor = buffer.baseY + buffer.cursorY
    let remaining = maxDecorations

    function row(part: OutputPart, matches: Span[]) {
      if (part.row < top || part.row >= bottom || !remaining) return
      const local: Span[] = []
      const limit = Math.min(remaining, 64)
      for (const match of matches) {
        const from = Math.max(0, match.from - part.offset)
        const to = Math.min(part.text.length, match.to - part.offset)
        if (from >= to) continue
        local.push({ ...match, from, to })
        if (local.length === limit) break
      }
      if (!local.length) return
      remaining -= local.length
      const signature = JSON.stringify([part.columns, part.text, local])
      const old = previous.get(part.row)
      previous.delete(part.row)
      if (old?.signature === signature) {
        painted.push(old)
        return
      }
      if (old) remove(old)
      const map = cellSpans(buffer, part)
      const decorations: Decoration[] = []
      for (const match of local) {
        const cell = map(match.from, match.to)
        if (cell) decorations.push({ ...match, ...cell })
      }
      if (!decorations.length) return
      const marker = term.registerMarker(part.row - cursor)
      if (!marker) return
      const item: Painted = { marker, signature, decorations: [] }
      for (const decoration of decorations) {
        const registered = term.registerDecoration({
          marker,
          x: decoration.x,
          width: decoration.width,
          foregroundColor: decoration.foreground,
          backgroundColor: decoration.background,
        })
        if (!registered) continue
        registered.onRender((element) => {
          if (decoration.json) element.dataset.jsonToken = decoration.label
          else if (decoration.command) element.dataset.commandToken = decoration.label
          else element.dataset.match = decoration.label
        })
        item.decorations.push(registered)
      }
      painted.push(item)
    }

    let start = logicalStart(buffer, top) ?? top
    if (options.commands) {
      // Recover a short multiline command whose first hard line is just above
      // the viewport. This never scans the entire scrollback for a prompt.
      for (let n = 0; n < 8 && start > 0; n++) {
        const earlier = logicalStart(buffer, start - 1)
        if (earlier === undefined) break
        start = earlier
      }
    }
    const anchor = options.commands ? options.inputAnchor?.() : undefined
    let continuation: CommandContinuation | undefined,
      previousText = ''
    const priority: { part: OutputPart; matches: Span[] }[] = []
    const ordinary: { part: OutputPart; matches: Span[] }[] = []
    for (let first = start; first < bottom;) {
      const line = outputLine(buffer, first, term.cols)
      if (line) {
        let offset: number | undefined,
          commandMatches: Span[] = []
        if (options.commands) {
          const prompt = commandPrompt(line.text, previousText)
          const part = anchor && line.parts.find((item) => item.row === anchor.row)
          const input = part && buffer.getLine(part.row)
          if (part && input && anchor)
            offset = part.offset + input.translateToString(false, 0, anchor.column).length
          else if (prompt) offset = prompt.length
          else if (continuation) offset = /^> ?/.exec(line.text)?.[0].length ?? 0
          if (offset !== undefined && offset <= line.text.length) {
            const syntax = commandSyntax(
              line.text.slice(offset),
              part || prompt ? undefined : continuation,
            )
            commandMatches = syntax.tokens.map((token) => ({
              from: offset! + token.from,
              to: offset! + token.to,
              foreground: commandColor(token.tone, options.theme),
              label: token.tone,
              command: true,
            }))
            continuation = syntax.continuation
          } else continuation = undefined
          previousText = line.text
        }
        if (line.last >= top) {
          const matches = [...commandMatches, ...spans(line.text, offset === undefined, offset)]
          const target = commandMatches.length ? priority : ordinary
          for (const part of line.parts) {
            if (part.row >= top && part.row < bottom && matches.length)
              target.push({ part, matches })
          }
        }
        first = line.last + 1
      } else {
        // Oversized or heavily wrapped logs still get ordinary keyword highlighting.
        continuation = undefined
        previousText = ''
        do {
          if (first >= top && options.words) {
            const part = { row: first, offset: 0, ...outputPart(buffer, first, term.cols) }
            ordinary.push({ part, matches: spans(part.text, false) })
          }
          first++
        } while (first < bottom && buffer.getLine(first)?.isWrapped)
      }
    }
    // Current command rows receive the decoration budget before older log rows.
    for (const item of priority.reverse()) row(item.part, item.matches)
    for (const item of ordinary) row(item.part, item.matches)
    for (const item of previous.values()) remove(item)
  }

  const schedule = () => {
    const now = performance.now()
    const delay = options.commands && now - lastInput < 1200 ? 32 : 120
    if (timer && due <= now + delay) return
    clearTimeout(timer)
    due = now + delay
    timer = setTimeout(paint, delay)
  }
  const events = [
    term.onWriteParsed(schedule),
    term.onScroll(schedule),
    term.onResize(schedule),
    term.buffer.onBufferChange(schedule),
  ]
  if (options.commands)
    events.push(
      term.onData(() => {
        lastInput = performance.now()
      }),
    )
  document.addEventListener('visibilitychange', schedule)
  schedule()
  return {
    dispose() {
      clearTimeout(timer)
      events.forEach((event) => event.dispose())
      document.removeEventListener('visibilitychange', schedule)
      clear()
      spanCache.clear()
    },
  }
}
