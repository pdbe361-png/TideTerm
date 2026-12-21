import { maxLogicalLength } from './outputLines'

export type JsonTone =
  'key' | 'string' | 'number' | 'literal' | 'debug' | 'info' | 'warn' | 'error' | 'success'
export type DisplayPart = { text: string; tone?: JsonTone }
export type JsonToken = DisplayPart & { start: number; end: number }
export type StructuredLog = {
  timestamp: string
  level: string
  tone?: JsonTone
  message: string
  extra: string
}
export type JsonRange = { start: number; end: number; tokens: JsonToken[]; log?: StructuredLog }

const maxDepth = 64
const maxTokens = 4096
const numericLevels = new Map([
  ['10', 'trace'],
  ['20', 'debug'],
  ['30', 'info'],
  ['40', 'warn'],
  ['50', 'error'],
  ['60', 'fatal'],
])

export function severity(value: string): JsonTone | undefined {
  if (/^(trace|debug)$/i.test(value)) return 'debug'
  if (/^(info|notice)$/i.test(value)) return 'info'
  if (/^(warn|warning)$/i.test(value)) return 'warn'
  if (/^(err|error|fatal|critical|panic|emerg|alert)$/i.test(value)) return 'error'
  if (/^(success|ok|passed)$/i.test(value)) return 'success'
}

function scalar(token: JsonToken | undefined) {
  if (!token) return ''
  if (token.text.startsWith('"')) {
    const value: string = JSON.parse(token.text)
    // Keep control characters and bidi controls visible as escapes in the reading view.
    return value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, (char) => {
      const escaped = JSON.stringify(char).slice(1, -1)
      return escaped === char ? '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0') : escaped
    })
  }
  return token.text
}

// Locate a balanced container without interpreting braces in quoted strings.
function containerEnd(text: string, start: number) {
  const stack: string[] = []
  let quoted = false,
    escaped = false
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') quoted = true
    else if (char === '{' || char === '[') {
      stack.push(char === '{' ? '}' : ']')
      if (stack.length > maxDepth) return
    } else if (char === '}' || char === ']') {
      if (stack.pop() !== char) return
      if (!stack.length) return i + 1
    }
  }
}

const tokenPattern =
  /"(?:[^"\\]|\\[\s\S])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}\[\],:]/g
const levelKeys = new Set(['level', 'severity', 'log.level'])
function nextNonSpace(text: string, i: number) {
  while (i < text.length && /\s/.test(text[i])) i++
  return text[i]
}

function tokenize(text: string, start: number): JsonToken[] | undefined {
  const tokens: JsonToken[] = []
  for (const match of text.matchAll(tokenPattern)) {
    const value = match[0],
      pos = match.index!
    const end = pos + value.length
    const tone =
      value[0] === '"'
        ? nextNonSpace(text, end) === ':'
          ? 'key'
          : 'string'
        : /^[\d-]/.test(value)
          ? 'number'
          : /^(true|false|null)$/.test(value)
            ? 'literal'
            : undefined
    const token: JsonToken = { text: value, start: start + pos, end: start + end, tone }
    const key = tokens.at(-2)
    if (
      key?.tone === 'key' &&
      key.text.length < 80 &&
      tokens.at(-1)?.text === ':' &&
      levelKeys.has(scalar(key))
    ) {
      const level = scalar(token)
      token.tone = severity(numericLevels.get(level) ?? level) ?? tone
    }
    tokens.push(token)
    if (tokens.length > maxTokens) return
  }
  return tokens
}

function logFields(source: string, tokens: JsonToken[]): StructuredLog | undefined {
  if (tokens[0]?.text !== '{') return
  const fields = new Map<string, { value: JsonToken; raw: string }>()
  for (let i = 1; i < tokens.length - 1;) {
    const key = tokens[i],
      value = tokens[i + 2]
    const name = scalar(key)
    if (fields.has(name)) return // Ambiguous duplicate fields retain the JSON representation.
    let last = i + 2
    if (value.text === '{' || value.text === '[') {
      let depth = 1
      while (depth && ++last < tokens.length) {
        const current = tokens[last].text
        if (current === '{' || current === '[') depth++
        if (current === '}' || current === ']') depth--
      }
    }
    fields.set(name, { value, raw: source.slice(key.start, tokens[last].end) })
    i = last + 2
  }
  const select = (names: string[]) => names.find((name) => fields.has(name))
  const levelKey = select([...levelKeys]),
    messageKey = select(['message', 'msg'])
  const timeKey = select(['timestamp', '@timestamp', 'time', 'ts'])
  if (!levelKey || !messageKey) return
  const message = fields.get(messageKey)!.value,
    rawLevel = fields.get(levelKey)!.value
  if (!message.text.startsWith('"') || !/^["\d-]/.test(rawLevel.text)) return
  const level = scalar(rawLevel),
    name = numericLevels.get(level) ?? level
  if (!name || name.length > 32) return
  const timestamp = timeKey ? fields.get(timeKey)!.value : undefined
  const hasTime = timestamp && /^["\d-]/.test(timestamp.text)
  const extra = [...fields.entries()]
    .filter(([key]) => key !== levelKey && key !== messageKey && (!hasTime || key !== timeKey))
    .map(([, entry]) => entry.raw)
  return {
    timestamp: hasTime ? scalar(timestamp) : '',
    level: name.toUpperCase(),
    tone: severity(name),
    message: scalar(message),
    extra: extra.length ? '{' + extra.join(', ') + '}' : '',
  }
}

// Only color complete JSON containers. Limit work for arbitrary logs with many
// brackets, and recognize an object following a normal textual log prefix.
export function jsonRanges(source: string, includeLog = true): JsonRange[] {
  if (source.length > maxLogicalLength || !/[{\[]/.test(source)) return []
  const ranges: JsonRange[] = []
  let candidates = 0,
    after = 0
  for (const match of source.matchAll(/[\[{]/g)) {
    const start = match.index!
    if (start < after) continue
    const leading = nextNonSpace(source, start + 1)
    if (
      match[0] === '{'
        ? leading !== '"' && leading !== '}'
        : !leading || !/["\d\[\]{}\-tfn]/.test(leading)
    )
      continue
    if (++candidates > 12) break
    const end = containerEnd(source, start)
    if (end === undefined) break
    after = end
    const text = source.slice(start, end)
    try {
      JSON.parse(text)
    } catch {
      continue
    }
    const tokens = tokenize(text, start)
    if (!tokens) continue
    ranges.push({ start, end, tokens, log: includeLog ? logFields(source, tokens) : undefined })
  }
  return ranges
}

function indented(tokens: JsonToken[]): DisplayPart[] | undefined {
  const parts: DisplayPart[] = []
  let depth = 0,
    chars = 0
  function add(text: string, tone?: JsonTone) {
    chars += text.length
    if (text) parts.push({ text, tone })
  }
  const newline = () => add('\n' + '  '.repeat(depth))
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i],
      value = token.text,
      previous = tokens[i - 1]?.text
    if (value === '}' || value === ']') {
      depth--
      if (previous !== '{' && previous !== '[') newline()
    }
    add(value, token.tone)
    if (value === '{' || value === '[') {
      depth++
      const next = tokens[i + 1]?.text
      if (next !== '}' && next !== ']') newline()
    } else if (value === ',') newline()
    else if (value === ':') add(' ')
    if (chars > 128 * 1024) return
  }
  return parts
}

export function structuredLog(source: string, ranges = jsonRanges(source)) {
  const first = ranges[0]
  return ranges.length === 1 &&
    !source.slice(0, first.start).trim() &&
    !source.slice(first.end).trim()
    ? first.log
    : undefined
}

// Format lexemes, not JS values: preserve large integer IDs, duplicate keys,
// negative zero, escaped strings and original field order.
export function displayJson(
  source: string,
  ranges = jsonRanges(source),
  pretty = false,
): DisplayPart[] {
  const parts: DisplayPart[] = []
  let offset = 0
  for (const range of ranges) {
    if (pretty) {
      const output = indented(range.tokens)
      if (output) {
        if (offset < range.start) parts.push({ text: source.slice(offset, range.start) })
        parts.push(...output)
        offset = range.end
        continue
      }
    }
    for (const token of range.tokens) {
      if (offset < token.start) parts.push({ text: source.slice(offset, token.start) })
      parts.push({ text: token.text, tone: token.tone })
      offset = token.end
    }
  }
  if (offset < source.length) parts.push({ text: source.slice(offset) })
  return parts
}
