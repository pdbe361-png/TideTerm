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
