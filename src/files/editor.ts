// Vue renders token text as text nodes, even when editing HTML or script files.
export function tokens(line: string) {
  if (line.length > 5000) return [{ text: line, kind: '' }]
  const pattern =
    /(#.*|\/\/.*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:const|function|import|let|var|export|from|return|true|false|null|if|else|do|done|then|fi|for|in|class|def|async|await|fn|pub|server|location|listen|proxy_pass)\b|\b\d+(?:\.\d+)?\b)/g
  return line.split(pattern).map((text, i) => ({
    text,
    kind:
      i % 2 === 0
        ? ''
        : /^(#|\/\/)/.test(text)
          ? 'comment'
          : /^["']/.test(text)
            ? 'string'
            : /^\d/.test(text)
              ? 'numeric'
              : 'keyword',
  }))
}
export function foldEnds(lines: string[]) {
  const open: number[] = [],
    end = new Map<number, number>()
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim()
    if (/^[}\]]/.test(t) && open.length) {
      const at = open.pop()!
      if (i > at + 1) end.set(at, i)
    }
    if (/[{[]$/.test(t)) open.push(i)
  }
  return end
}
export function difference(before: string, after: string) {
  const a = before.split('\n'),
    b = after.split('\n')
  let first = 0,
    end = 0
  while (first < Math.min(a.length, b.length) && a[first] === b[first]) first++
  while (end < Math.min(a.length, b.length) - first && a.at(-end - 1) === b.at(-end - 1)) end++
  const removed = a.slice(first, a.length - end),
    added = b.slice(first, b.length - end)
  return { line: first + 1, removed, added }
}

export type ChangeHunk = {
  beforeLine: number
  afterLine: number
  removed: string[]
  added: string[]
}

// Match unique identical lines in order when lines have been inserted or
// deleted. Repeated text falls back to a larger, but still exact, change.
function anchors(a: string[], b: string[], start: number, aEnd: number, bEnd: number) {
  if (aEnd + bEnd - 2 * start > 50_000) return []
  function unique(lines: string[], end: number) {
    const result = new Map<string, number>()
    for (let i = start; i < end; i++) result.set(lines[i], result.has(lines[i]) ? -1 : i)
    return result
  }
  const left = unique(a, aEnd)
  const right = unique(b, bEnd)
  const pairs: [number, number][] = []
  for (let i = start; i < aEnd; i++) {
    const position = right.get(a[i])
    if (left.get(a[i]) === i && position !== undefined && position >= 0) pairs.push([i, position])
  }
  // Longest increasing subsequence of positions in the second document.
  const previous = new Int32Array(pairs.length).fill(-1)
  const tails: number[] = []
  for (let i = 0; i < pairs.length; i++) {
    let lo = 0,
      hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (pairs[tails[mid]][1] < pairs[i][1]) lo = mid + 1
      else hi = mid
    }
    if (lo) previous[i] = tails[lo - 1]
    tails[lo] = i
  }
  const result: [number, number][] = []
  for (let i = tails.at(-1) ?? -1; i >= 0; i = previous[i]) result.push(pairs[i])
  return result.reverse()
}

export function changeHunks(before: string, after: string): ChangeHunk[] {
  if (before === after) return []
  const a = before.split('\n'),
    b = after.split('\n')
  let start = 0,
    aEnd = a.length,
    bEnd = b.length
  while (start < aEnd && start < bEnd && a[start] === b[start]) start++
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) {
    aEnd--
    bEnd--
  }
  const result: ChangeHunk[] = []
  const maxHunks = 512
  function add(aFrom: number, aTo: number, bFrom: number, bTo: number) {
    while (aFrom < aTo && bFrom < bTo && a[aFrom] === b[bFrom]) {
      aFrom++
      bFrom++
    }
    while (aTo > aFrom && bTo > bFrom && a[aTo - 1] === b[bTo - 1]) {
      aTo--
      bTo--
    }
    if (aFrom !== aTo || bFrom !== bTo)
      result.push({
        beforeLine: aFrom + 1,
        afterLine: bFrom + 1,
        removed: a.slice(aFrom, aTo),
        added: b.slice(bFrom, bTo),
      })
  }
  if (aEnd === bEnd) {
    let cursor = start
    while (cursor < aEnd) {
      while (cursor < aEnd && a[cursor] === b[cursor]) cursor++
      if (cursor === aEnd) break
      if (result.length >= maxHunks - 1) {
        add(cursor, aEnd, cursor, bEnd)
        break
      }
      let end = cursor + 1
      while (end < aEnd && a[end] !== b[end]) end++
      add(cursor, end, cursor, end)
      cursor = end
    }
  } else {
    let left = start,
      right = start
    for (const [ai, bi] of anchors(a, b, start, aEnd, bEnd)) {
      if (result.length >= maxHunks - 1) break
      add(left, ai, right, bi)
      left = ai + 1
      right = bi + 1
    }
    add(left, aEnd, right, bEnd)
  }
  return result
}
