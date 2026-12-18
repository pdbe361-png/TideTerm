import type { Terminal, IDisposable } from '@xterm/xterm'

// Map regex offsets to terminal cells, including wide CJK and combined characters.
export function highlight(term: Terminal, keywords = '', accent = '#69dcff'): IDisposable {
  const literal = Array.from(
    new Set(
      keywords
        .split(/[,，]/)
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean),
    ),
  ).sort((a, b) => b.length - a.length)
  const escaped = literal.map((s) => s.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'))
  const pattern = new RegExp(
    [
      ...escaped,
      /\b(?:error|fatal|failure|failed|warn(?:ing)?|success|passed|ok)\b|错误|失败|警告|成功/
        .source,
    ].join('|'),
    'gi',
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  const active: IDisposable[] = []
  function clear() {
    for (const item of active.splice(0)) item.dispose()
  }
  function paint() {
    timer = undefined
    clear()
    const b = term.buffer.active
    if (b.type !== 'normal') return
    for (let y = b.viewportY; y < b.viewportY + term.rows && active.length < 320; y++) {
      const line = b.getLine(y)
      if (!line) continue
      const text = line.translateToString(true)
      const matches = text.matchAll(pattern)
      let x = 0,
        offset = 0
      for (const match of matches) {
        while (x < line.length && (offset < match.index! || line.getCell(x)?.getWidth() === 0)) {
          const cell = line.getCell(x++)
          if (cell?.getWidth()) offset += (cell.getChars() || ' ').length
        }
        if (x >= line.length) break
        const word = match[0]
        const custom = literal.includes(word.toLowerCase())
        const good = /^(ok|success|passed|成功)$/i.test(word)
        const warn = /^(warn|警告)/i.test(word)
        let end = x,
          length = 0
        while (end < line.length && length < word.length) {
          const c = line.getCell(end)
          if (!c?.getWidth()) {
            end++
            continue
          }
          end += c.getWidth()
          length += (c.getChars() || ' ').length
        }
        const width = Math.max(1, end - x)
        const marker = term.registerMarker(y - b.baseY - b.cursorY)
        if (!marker) continue
        active.push(marker)
        const deco = term.registerDecoration({
          marker,
          x,
          width,
          foregroundColor: custom ? accent : good ? '#9affd6' : warn ? '#ffdc85' : '#ffc1c6',
          backgroundColor: custom ? '#142232' : good ? '#154434' : warn ? '#4e3916' : '#632734',
        })
        if (deco) {
          deco.onRender((el) => {
            el.dataset.match = custom ? 'custom' : good ? 'good' : warn ? 'warn' : 'error'
          })
          active.push(deco)
        }
        if (active.length >= 320) break
      }
    }
  }
  const schedule = () => {
    if (!timer) timer = setTimeout(paint, 120)
  }
  const events = [term.onWriteParsed(schedule), term.onScroll(schedule), term.onResize(schedule)]
  schedule()
  return {
    dispose() {
      clearTimeout(timer)
      events.forEach((x) => x.dispose())
      clear()
    },
  }
}
