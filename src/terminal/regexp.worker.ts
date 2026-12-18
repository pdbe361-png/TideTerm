// Run user-provided expressions outside the UI thread. The owner terminates a
// stalled search and discards the snapshot on close or session change.
import type { Hit, SearchRequest } from './finder'
self.onmessage = ({ data }: MessageEvent<SearchRequest>) => {
  const { opts, lines } = data
  const query = opts.regex ? data.query : data.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hits: Hit[] = []
  let pattern: RegExp
  try {
    // Validate before adding boundaries. An unterminated character class in
    // the query could otherwise consume the closing bracket of our suffix.
    if (opts.wholeWord) new RegExp(query, 'u')
    const source = opts.wholeWord
      ? '(?<![\\p{L}\\p{N}_])(?:' + query + ')(?![\\p{L}\\p{N}_])'
      : query
    pattern = new RegExp(source, opts.caseSensitive ? 'gu' : 'giu')
  } catch {
    self.postMessage({ error: '正则表达式无效' })
    return
  }
  for (const line of lines) {
    for (const m of line.text.matchAll(pattern)) {
      if (!m[0].length) continue
      if (data.presenceOnly) {
        self.postMessage({
          hits: [{ line: line.y, start: m.index, end: m.index! + m[0].length }],
          more: false,
        })
        return
      }
      if (hits.length >= 1000) {
        self.postMessage({ hits, more: true })
        return
      }
      hits.push({ line: line.y, start: m.index!, end: m.index! + m[0].length })
    }
  }
  self.postMessage({ hits, more: false })
}
