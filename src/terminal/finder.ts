import type { Terminal, IDisposable } from '@xterm/xterm'
import { SearchAddon } from '@xterm/addon-search'
export type FindOptions = { regex: boolean; wholeWord: boolean; caseSensitive: boolean }
export type Hit = { line: number; start: number; end: number }
export type SearchRequest = {
  query: string
  opts: FindOptions
  lines: { text: string; y: number }[]
  presenceOnly?: boolean
}
type Matches = { hits: Hit[]; more: boolean; error?: string }

// A regexp produces UTF-16 offsets. Convert them to terminal cells, including
// CJK double-width glyphs, combining characters and wrapped logical lines.
function selectMatch(term: Terminal, hit: Hit) {
  const buffer = term.buffer.active
  let offset = 0,
    first = -1
  for (let y = hit.line; y < buffer.length; y++) {
    const line = buffer.getLine(y)
    if (!line || (y !== hit.line && !line.isWrapped)) break
    for (let column = 0; column < term.cols; column++) {
      const cell = line.getCell(column)
      if (!cell || cell.getWidth() === 0) continue
      const next = offset + (cell.getChars().length || 1)
      if (first === -1 && hit.start < next) first = y * term.cols + column
      if (first >= 0 && hit.end <= next) {
        const row = Math.floor(first / term.cols)
        term.select(first % term.cols, row, y * term.cols + column + cell.getWidth() - first)
        if (row < buffer.viewportY || row >= buffer.viewportY + term.rows)
          term.scrollToLine(Math.max(0, row - Math.floor(term.rows / 2)))
        return
      }
      offset = next
    }
  }
}

export function createFinder(term: Terminal, report: (value: string) => void) {
  let addon: SearchAddon | undefined
  let stats: IDisposable | undefined
  let key = '',
    index = -1,
    revision = 0,
    lastVersion = -1,
    epoch = 0
  let worker: Worker | undefined, timer: ReturnType<typeof setTimeout> | undefined
  let result: Matches | undefined,
    selected = false
  const changes = term.onWriteParsed(() => revision++)
  const resize = term.onResize(() => revision++)
  function searchAddon() {
    if (addon) return addon
    addon = new SearchAddon({ highlightLimit: 1000 })
    term.loadAddon(addon)
    stats = addon.onDidChangeResults(({ resultIndex, resultCount }) => {
      if (key && !result && !worker)
        report(resultCount > 0 ? resultIndex + 1 + ' / ' + resultCount : '无匹配')
    })
    return addon
  }
  function stopWorker() {
    clearTimeout(timer)
    worker?.terminate()
    worker = undefined
  }
  function clear() {
    epoch++
    stopWorker()
    key = ''
    result = undefined
    index = -1
    addon?.clearDecorations()
    if (selected) term.clearSelection()
    selected = false
    report('')
  }
  function show(prev: boolean) {
    if (!result?.hits.length) {
      report('无匹配')
      return
    }
    const total = result.hits.length
    index = index < 0 ? (prev ? total - 1 : 0) : (index + (prev ? -1 : 1) + total) % total
    selectMatch(term, result.hits[index])
    selected = true
    report(index + 1 + ' / ' + total + (result.more ? '+' : ''))
  }
  async function regexp(query: string, opts: FindOptions, prev: boolean) {
    const turn = epoch
    const buffer = term.buffer.active
    const lines: SearchRequest['lines'] = []
    const limit = buffer.length
    lastVersion = revision
    report('查找中…')
    for (let y = 0; y < limit; y++) {
      if (y && y % 1000 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (turn !== epoch) return
      }
      const line = buffer.getLine(y)
      if (!line) continue
      const text = line.translateToString(!buffer.getLine(y + 1)?.isWrapped)
      if (line.isWrapped && lines.length) lines[lines.length - 1].text += text
      else lines.push({ text, y })
    }
    if (turn !== epoch) return
    const fail = (reason: string) => {
      if (turn !== epoch) return
      stopWorker()
      key = ''
      report(reason)
    }
    try {
      const task = new Worker(new URL('./regexp.worker.ts', import.meta.url), { type: 'module' })
      worker = task
      timer = setTimeout(() => fail('超时，请简化表达式'), 1500)
      task.onerror = () => fail('正则搜索不可用')
      task.onmessage = ({ data }: MessageEvent<Matches>) => {
        if (turn !== epoch || task !== worker) return
        if (data.error) {
          fail(data.error)
          return
        }
        stopWorker()
        if (
          lastVersion !== revision ||
          buffer !== term.buffer.active ||
          term.buffer.active.length !== limit
        ) {
          fail('内容变化，请重试')
          return
        }
        result = data
        show(prev)
      }
      task.postMessage({ query, opts: { ...opts }, lines })
    } catch {
      fail('正则搜索不可用')
    }
  }
  function find(query: string, opts: FindOptions, prev = false) {
    const id = JSON.stringify([query, opts.regex, opts.caseSensitive, opts.wholeWord])
    if (!query) {
      clear()
      return
    }
    if (key !== id || ((opts.regex || opts.wholeWord) && lastVersion !== revision)) clear()
    key = id
    if (opts.regex || opts.wholeWord) {
      if (result) show(prev)
      else if (!worker) {
        epoch++
        void regexp(query, opts, prev)
      }
      return
    }
    const options = {
      ...opts,
      decorations: {
        matchBackground: '#67481f',
        activeMatchBackground: '#184ca8',
        matchOverviewRuler: '#e49c57',
        activeMatchColorOverviewRuler: '#66dfbb',
      },
    }
    const active = searchAddon()
    selected = prev ? active.findPrevious(query, options) : active.findNext(query, options)
    if (!selected) report('无匹配')
  }
  function suspend() {
    clear()
    stats?.dispose()
    stats = undefined
    addon?.dispose()
    addon = undefined
  }
  function dispose() {
    suspend()
    changes.dispose()
    resize.dispose()
  }
  return { find, clear, suspend, dispose }
}
// Cross-tab search returns presence only. Keep output inside the owning terminal.
export async function containsText(
  term: Terminal,
  word: string,
  opts: FindOptions,
  cancelled: () => boolean,
) {
  const buf = term.buffer.active
  if (buf.type !== 'normal' || !word) return false
  if (opts.regex || opts.wholeWord) {
    const lines: SearchRequest['lines'] = []
    const limit = buf.length
    let size = 0
    for (let y = 0; y < limit; y++) {
      if (y && y % 600 === 0) await new Promise((resolve) => setTimeout(resolve, 0))
      if (cancelled() || buf !== term.buffer.active) return false
      const row = buf.getLine(y)
      if (!row) continue
      const text = row.translateToString(!buf.getLine(y + 1)?.isWrapped)
      size += text.length
      if (size > 4 * 1024 * 1024) throw new Error('单个标签内容过长，请缩小回滚行数')
      if (row.isWrapped && lines.length) lines[lines.length - 1].text += text
      else lines.push({ text, y })
    }
    return new Promise<boolean>((resolve, reject) => {
      const worker = new Worker(new URL('./regexp.worker.ts', import.meta.url), { type: 'module' })
      const polling = setInterval(() => {
        if (cancelled()) finish(false)
      }, 40)
      const deadline = setTimeout(() => finish(false, '超时，请简化表达式'), 1500)
      function finish(found: boolean, reason?: string) {
        clearTimeout(deadline)
        clearInterval(polling)
        worker.terminate()
        if (cancelled() || buf !== term.buffer.active) resolve(false)
        else if (reason) reject(new Error(reason))
        else resolve(found)
      }
      worker.onerror = () => finish(false, '正则搜索不可用')
      worker.onmessage = ({ data }: MessageEvent<Matches>) =>
        finish(!!data.hits?.length, data.error)
      try {
        worker.postMessage({ query: word, opts: { ...opts }, lines, presenceOnly: true })
      } catch {
        finish(false, '正则搜索不可用')
      }
    })
  }
  const sensitive = opts.caseSensitive
  const q = sensitive ? word : word.toLowerCase()
  const end = buf.length
  let suffix = ''
  for (let y = 0; y < end; y++) {
    if (y && y % 800 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (cancelled() || buf !== term.buffer.active) return false
    }
    const line = buf.getLine(y)
    if (!line) continue
    const text =
      (line.isWrapped ? suffix : '') + line.translateToString(!buf.getLine(y + 1)?.isWrapped)
    if ((sensitive ? text : text.toLowerCase()).includes(q)) return true
    suffix = text.slice(-word.length)
  }
  return false
}
